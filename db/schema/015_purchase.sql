-- =============================================================================
-- SUMAN STEELS ERP — Phase 3a: purchase requisition and purchase order
-- 31 Oct 2026 · rules R01, R02, R05–R07 and O01–O16 (docs/blueprint/Purchase.md),
-- V05, V06, V09 (vendors), P09, P10, P12, P13 (products), G05, G13 (tax)
--
-- Owner's decisions that override the blueprint text (role_permissions.md):
--   * requisitions need NO approval while the Owners do the buying — R03 and
--     R04 are not built now (a Purchase head role comes later);
--   * vendor types come from the editable list; only a type marked "material
--     purchase" may be used on a purchase order (V05, 25 Oct 2026).
--
-- What the database itself guarantees (the server checks first and says it in
-- plain words; these are the second line of defence, whenever someone acts):
--   * who may raise, change, confirm and approve (require_actor)        R01, O04
--   * requisitions and orders are never deleted: cancelled or closed    (CLAUDE.md)
--   * numbers PR/26-27/0001 and PO/26-27/0001 only at submit / confirm  R07, O09
--   * a draft is the only thing that can be edited; a confirmed order
--     changes only by a revision (Rev 1, Rev 2 …), whose earlier version
--     is kept, and never changes its vendor                              O13
--   * Confirm runs ONE set of checks: erp.po_confirm_problems()           O03
--   * an order above the Owner's limit cannot be sent until an Owner
--     approves exactly the version seen (013)                            O04
--   * receipt statuses and received quantities only by a GRN (3b)        O09
--   * a requisition line is never ordered beyond its quantity           R05, R06
--   * money and weights in numeric, worked out here, never in floats     (CLAUDE.md)
--
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Purchase settings, set by an Owner (O04, O14)
-- -----------------------------------------------------------------------------
-- po_approval_limit: an order whose total (with GST) is above it needs an Owner's approval before it can be sent.
-- over_receipt_staff_pct: receiving up to this much more than ordered may be accepted by Purchase or an Owner.
-- over_receipt_owner_pct: above the first limit and up to this one, only an Owner accepts; above it nobody does.
--   Empty: an Owner may accept any extra. Stored now; the GRN uses them in step 3b (O14, N05).
-- The seeded values are the blueprint's own examples (₹5 lakh, 5%) until the owner sets his. [PENDING Q-3a-1]
CREATE TABLE purchase_settings (
  company_id              smallint PRIMARY KEY REFERENCES company,
  po_approval_limit       numeric(14,2) NOT NULL CONSTRAINT purchase_settings_limit_check CHECK (po_approval_limit >= 0),
  over_receipt_staff_pct  numeric(5,2)  NOT NULL CONSTRAINT purchase_settings_staff_pct_check CHECK (over_receipt_staff_pct BETWEEN 0 AND 100),
  over_receipt_owner_pct  numeric(5,2)  CONSTRAINT purchase_settings_owner_pct_check CHECK (over_receipt_owner_pct BETWEEN 0 AND 100),
  updated_by              bigint REFERENCES app_user,
  updated_at              timestamptz,
  row_version             bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_settings_owner_above_staff CHECK (over_receipt_owner_pct IS NULL OR over_receipt_owner_pct >= over_receipt_staff_pct)
);
INSERT INTO purchase_settings (company_id, po_approval_limit, over_receipt_staff_pct, over_receipt_owner_pct)
SELECT id, 500000.00, 5.00, NULL FROM company;

CREATE FUNCTION purchase_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('company.settings', 'set the purchase limits');
  ELSIF NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION 'The purchase settings belong to their company' USING ERRCODE = 'restrict_violation';
  ELSE
    PERFORM erp.require_actor('company.settings', 'set the purchase limits');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_settings_guard BEFORE INSERT OR UPDATE ON purchase_settings FOR EACH ROW EXECUTE FUNCTION purchase_settings_guard();
CREATE TRIGGER purchase_settings_no_delete BEFORE DELETE ON purchase_settings FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_purchase_settings_row_version BEFORE UPDATE ON purchase_settings FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 2. Small rules used by the forms, the checks and the demo data
-- -----------------------------------------------------------------------------
-- O06: the next working day; a Sunday moves to the Monday (owner's note).
CREATE FUNCTION next_working_day(p_from date) RETURNS date LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN extract(isodow FROM p_from + 1) = 7 THEN p_from + 2 ELSE p_from + 1 END
$$;

-- G05: the usable GST rate line of a verified code on a date (its id). Documents keep the line they used, so
-- a line in use can never be withdrawn (rate_line_in_use, 012).
CREATE FUNCTION gst_rate_line_on(p_hsn bigint, p_date date) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT r.id FROM erp.hsn_rate r JOIN erp.hsn_code h ON h.id = r.hsn_id
   WHERE r.hsn_id = p_hsn AND r.effective @> p_date AND h.status = 'verified'
     AND r.approved_at IS NOT NULL AND r.withdrawn_at IS NULL
$$;

-- "Why can this vendor not be used on a new purchase order?" NULL when it can (V05, V06, V09, O03).
CREATE FUNCTION vendor_po_problem(p_vendor bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v record; types text;
BEGIN
  SELECT x.*, (SELECT r.code || ' ' || r.legal_name FROM erp.vendor r WHERE r.id = x.replaced_by_id) AS replaced_by
    INTO v FROM erp.vendor x WHERE x.id = p_vendor;
  IF v.id IS NULL THEN RETURN 'Choose a vendor.'; END IF;
  IF v.replaced_by IS NOT NULL THEN
    RETURN format('Vendor %s %s is replaced by %s: use that vendor (V06).', v.code, v.legal_name, v.replaced_by);
  END IF;
  IF v.status <> 'active' THEN
    RETURN format('Vendor %s %s is %s: it cannot be used on a new purchase order (V06).', v.code, v.legal_name, v.status);
  END IF;
  IF v.purchase_hold THEN
    RETURN format('Vendor %s %s is on purchase hold (%s): no new purchase order until the hold is released (V09).', v.code, v.legal_name, v.purchase_hold_reason);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM unnest(v.type_ids) t JOIN erp.list_entry e ON e.id = t WHERE 'material_purchase' = ANY (e.uses)) THEN
    SELECT string_agg(e.name, ', ' ORDER BY e.name) INTO types FROM unnest(v.type_ids) t JOIN erp.list_entry e ON e.id = t;
    RETURN format('Vendor %s %s is a %s: only a vendor type marked “material purchase” may be used on a purchase order (V05).', v.code, v.legal_name, types);
  END IF;
  -- [PENDING Q-3a-3] imports (customs, currency) wait for the owner's answers Q-2a2-10 and Q-2a2-11; an
  -- unregistered supplier has no GSTIN to check (O03 says "GSTIN valid").
  IF v.is_overseas THEN
    RETURN format('Vendor %s %s is overseas: purchase orders for imports wait for the owner''s answers on customs and currency (Q-2a2-10, Q-2a2-11).', v.code, v.legal_name);
  END IF;
  IF v.gstin IS NULL OR NOT erp.gstin_is_valid(v.gstin) THEN
    RETURN format('Vendor %s %s has no valid GSTIN: a purchase order needs a registered vendor (O03).', v.code, v.legal_name);
  END IF;
  RETURN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Weight, amount and GST of a line — exact numeric only (P06, P08, O02, O05)
-- -----------------------------------------------------------------------------
-- Units on a line (P10): kg, pcs, bar, m. Rate bases (O02): per kg (approximate weight × rate), per piece,
-- per bar, per metre (quantity × length × rate), per lot, per service.
--
-- The approximate kg of a line, 3 decimals, from the product's own weight functions (014). NULL when it cannot
-- be worked out: a plate needs each piece's width × length (typed on the line), a bar without its length.
CREATE FUNCTION line_weight_kg(p_product bigint, p_unit text, p_qty numeric, p_length_mm numeric) RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE s erp.shape;
BEGIN
  IF p_product IS NULL OR p_qty IS NULL OR p_qty <= 0 THEN RETURN NULL; END IF;
  IF p_unit = 'kg' THEN RETURN round(p_qty, 3); END IF;
  SELECT sh.* INTO s FROM erp.product p JOIN erp.shape sh ON sh.code = p.shape_code WHERE p.id = p_product;
  IF p_unit IN ('pcs', 'bar') THEN
    IF p_qty <> trunc(p_qty) OR p_qty > 1000000 THEN RETURN NULL; END IF;
    IF s.per = 'length' THEN
      IF p_length_mm IS NULL THEN RETURN NULL; END IF;
      RETURN erp.calc_weight_kg(p_product, p_length_mm, p_qty::int);
    ELSIF s.code IN ('RING', 'CIRCLE') THEN
      RETURN erp.calc_weight_kg(p_product, NULL, p_qty::int);
    END IF;
    RETURN NULL;   -- a plate: weighed per piece from its own width × length
  ELSIF p_unit = 'm' AND s.per = 'length' THEN
    RETURN erp.calc_weight_kg(p_product, p_qty / 0.001, 1);   -- metres to mm (dividing by 0.001 stays exact)
  END IF;
  RETURN NULL;
END $$;

-- Does the rate basis fit the unit? (O02, O03)
CREATE FUNCTION rate_basis_fits(p_basis text, p_unit text, p_length_mm numeric) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_basis
    WHEN 'per_kg' THEN true
    WHEN 'per_piece' THEN p_unit IN ('pcs', 'bar')
    WHEN 'per_bar' THEN p_unit IN ('pcs', 'bar')
    WHEN 'per_metre' THEN p_unit = 'm' OR (p_unit IN ('pcs', 'bar') AND p_length_mm IS NOT NULL)
    WHEN 'per_lot' THEN true
    WHEN 'per_service' THEN true
    ELSE false END
$$;

-- The line's value before GST in rupees, rounded to the paisa (half up). NULL while something is missing.
CREATE FUNCTION po_line_amount(p_basis text, p_unit text, p_qty numeric, p_weight numeric, p_length_mm numeric, p_rate numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_rate IS NULL OR p_qty IS NULL OR NOT erp.rate_basis_fits(p_basis, p_unit, p_length_mm) THEN NULL
    ELSE round(CASE p_basis
      WHEN 'per_kg' THEN p_weight * p_rate
      WHEN 'per_piece' THEN p_qty * p_rate
      WHEN 'per_bar' THEN p_qty * p_rate
      WHEN 'per_metre' THEN CASE WHEN p_unit = 'm' THEN p_qty * p_rate ELSE p_qty * p_length_mm * p_rate / 1000 END
      WHEN 'per_lot' THEN p_rate
      WHEN 'per_service' THEN p_qty * p_rate
    END, 2) END
$$;

-- GST of a line (O05): CGST + SGST within Maharashtra, IGST across states; each rounded to the paisa.
CREATE FUNCTION gst_split(p_amount numeric, p_rate numeric, p_inter boolean, OUT cgst numeric, OUT sgst numeric, OUT igst numeric)
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_amount IS NULL OR p_rate IS NULL THEN NULL WHEN p_inter THEN 0.00 ELSE round(p_amount * p_rate / 200, 2) END,
         CASE WHEN p_amount IS NULL OR p_rate IS NULL THEN NULL WHEN p_inter THEN 0.00 ELSE round(p_amount * p_rate / 200, 2) END,
         CASE WHEN p_amount IS NULL OR p_rate IS NULL THEN NULL WHEN p_inter THEN round(p_amount * p_rate / 100, 2) ELSE 0.00 END
$$;

-- -----------------------------------------------------------------------------
-- 4. Purchase requisition (R01, R02, R05–R07)
-- -----------------------------------------------------------------------------
-- Draft → Submitted (no approval: owner, 12 Oct 2026) → partly ordered / ordered (worked out from the orders)
-- → Closed (the balance closed, with a reason). A draft that is not wanted is cancelled, with a reason.
CREATE TABLE purchase_requisition (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT purchase_requisition_number_key UNIQUE,      -- PR/26-27/0001, at submit (R07)
  document_number_id  bigint REFERENCES document_number,
  requisition_date    date,                                                        -- the day it was submitted
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT purchase_requisition_status_check CHECK (status IN ('draft', 'submitted', 'closed', 'cancelled')),
  source              text NOT NULL DEFAULT 'manual' CONSTRAINT purchase_requisition_source_check CHECK (source IN ('manual', 'reorder')),   -- P13
  note                text CONSTRAINT purchase_requisition_note_check CHECK (length(note) <= 500),
  status_reason       text,
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  submitted_by        bigint REFERENCES app_user,
  submitted_at        timestamptz,
  closed_by           bigint REFERENCES app_user,
  closed_at           timestamptz,
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_requisition_numbered CHECK ((status IN ('draft', 'cancelled')) = (number IS NULL)
                                                  AND (number IS NULL) = (document_number_id IS NULL) AND (number IS NULL) = (submitted_at IS NULL)
                                                  AND (number IS NULL) = (requisition_date IS NULL)),
  CONSTRAINT purchase_requisition_reason CHECK (status IN ('draft', 'submitted') OR btrim(coalesce(status_reason, '')) <> '')
);
CREATE INDEX purchase_requisition_status_ix ON purchase_requisition (status, id DESC);

CREATE TABLE purchase_requisition_line (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requisition_id  bigint NOT NULL REFERENCES purchase_requisition,
  line_no         smallint NOT NULL CONSTRAINT purchase_requisition_line_no_check CHECK (line_no BETWEEN 1 AND 200),
  product_id      bigint NOT NULL REFERENCES product,
  quantity        numeric(14,3) NOT NULL CONSTRAINT purchase_requisition_line_quantity_check CHECK (quantity > 0),
  unit            text NOT NULL CONSTRAINT purchase_requisition_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm')),
  required_by     date NOT NULL,
  purpose         text NOT NULL DEFAULT 'stock' CONSTRAINT purchase_requisition_line_purpose_check CHECK (purpose IN ('stock', 'sales_order')),
  sales_order_id  bigint,                          -- Phase 4 makes this a reference to the sales order
  note            text CONSTRAINT purchase_requisition_line_note_check CHECK (length(note) <= 300),
  closed_qty      numeric(14,3) NOT NULL DEFAULT 0 CONSTRAINT purchase_requisition_line_closed_check CHECK (closed_qty >= 0 AND closed_qty <= quantity),
  row_version     bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_requisition_line_no_uq UNIQUE (requisition_id, line_no),
  CONSTRAINT purchase_requisition_line_whole CHECK (unit NOT IN ('pcs', 'bar') OR quantity = trunc(quantity)),
  CONSTRAINT purchase_requisition_line_sales_order CHECK ((purpose = 'stock') = (sales_order_id IS NULL))
);
CREATE INDEX purchase_requisition_line_req_ix ON purchase_requisition_line (requisition_id);
CREATE INDEX purchase_requisition_line_product_ix ON purchase_requisition_line (product_id);

-- -----------------------------------------------------------------------------
-- 5. Purchase order (O01–O16)
-- -----------------------------------------------------------------------------
-- Statuses (O09): Draft → Confirmed → Sent → Partially received → Received → Closed; Short-closed from Partially
-- received (O12); Cancelled (O11). Receipt statuses only ever by a GRN (step 3b).
-- approval (O04): not_needed, or pending → approved by an Owner on the version seen.
CREATE TABLE purchase_order (
  id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id            smallint NOT NULL REFERENCES company,
  number                text CONSTRAINT purchase_order_number_key UNIQUE,         -- PO/26-27/0001, at confirm
  document_number_id    bigint REFERENCES document_number,
  vendor_id             bigint NOT NULL REFERENCES vendor,
  po_date               date NOT NULL,                                            -- the day it was confirmed (a draft: the day it was made)
  status                text NOT NULL DEFAULT 'draft' CONSTRAINT purchase_order_status_check
                        CHECK (status IN ('draft', 'confirmed', 'sent', 'partially_received', 'received', 'closed', 'short_closed', 'cancelled')),
  inter_state           boolean NOT NULL,                                         -- O05: from the vendor's state and ours (set by the guard)
  delivery_date         date NOT NULL,                                            -- O06
  delivery_late_reason  text CONSTRAINT purchase_order_late_reason_check CHECK (length(delivery_late_reason) <= 300),
  payment_days          smallint NOT NULL CONSTRAINT purchase_order_payment_days_check CHECK (payment_days BETWEEN 0 AND 365),   -- O07
  freight_terms         text NOT NULL CONSTRAINT purchase_order_freight_check CHECK (freight_terms IN ('paid', 'to_pay', 'ex_works')),
  mtc_required          boolean NOT NULL DEFAULT false,                           -- O08
  note                  text CONSTRAINT purchase_order_note_check CHECK (length(note) <= 1000),   -- terms printed for the vendor
  revision              smallint NOT NULL DEFAULT 0 CONSTRAINT purchase_order_revision_check CHECK (revision >= 0),
  revision_reason       text,
  approval              text NOT NULL DEFAULT 'not_needed' CONSTRAINT purchase_order_approval_check CHECK (approval IN ('not_needed', 'pending', 'approved')),
  approved_by           bigint REFERENCES app_user,
  approved_at           timestamptz,
  approval_note         text CONSTRAINT purchase_order_approval_note_check CHECK (length(approval_note) <= 300),
  confirmed_by          bigint REFERENCES app_user,
  confirmed_at          timestamptz,
  sent_at               timestamptz,
  sent_by               bigint REFERENCES app_user,
  sent_via              text CONSTRAINT purchase_order_sent_via_check CHECK (sent_via IN ('email', 'whatsapp', 'hand', 'other')),
  status_reason         text,
  short_close_choice    text CONSTRAINT purchase_order_short_close_choice_check CHECK (short_close_choice IN ('return', 'close')),
  repeat_of             bigint REFERENCES purchase_order,                         -- O01: a repeat order copies the rates
  created_by            bigint NOT NULL REFERENCES app_user,
  created_at            timestamptz NOT NULL DEFAULT now(),
  row_version           bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_order_numbered CHECK ((number IS NULL) = (confirmed_at IS NULL) AND (number IS NULL) = (document_number_id IS NULL)
                                            AND (status <> 'draft' OR number IS NULL) AND (status IN ('draft', 'cancelled') OR number IS NOT NULL)),
  CONSTRAINT purchase_order_reason CHECK (status NOT IN ('cancelled', 'short_closed') OR btrim(coalesce(status_reason, '')) <> ''),
  CONSTRAINT purchase_order_short_close CHECK ((status = 'short_closed') = (short_close_choice IS NOT NULL)),
  CONSTRAINT purchase_order_approved CHECK ((approval = 'approved') = (approved_by IS NOT NULL) AND (approved_by IS NULL) = (approved_at IS NULL)),
  CONSTRAINT purchase_order_sent CHECK ((sent_at IS NULL) = (sent_by IS NULL) AND (sent_at IS NULL) = (sent_via IS NULL)),
  CONSTRAINT purchase_order_revised CHECK ((revision = 0) = (revision_reason IS NULL))
);
CREATE INDEX purchase_order_vendor_ix ON purchase_order (vendor_id, id DESC);
CREATE INDEX purchase_order_status_ix ON purchase_order (status, id DESC);

CREATE TABLE purchase_order_line (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  po_id                bigint NOT NULL REFERENCES purchase_order,
  line_no              smallint NOT NULL CONSTRAINT purchase_order_line_no_check CHECK (line_no BETWEEN 1 AND 200),
  product_id           bigint NOT NULL REFERENCES product,
  requisition_line_id  bigint REFERENCES purchase_requisition_line,               -- R05: from a requisition, or added directly
  quantity             numeric(14,3) NOT NULL CONSTRAINT purchase_order_line_quantity_check CHECK (quantity > 0),
  unit                 text NOT NULL CONSTRAINT purchase_order_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm')),
  length_mm            numeric(8,2) CONSTRAINT purchase_order_line_length_check CHECK (length_mm > 0),   -- P09: the mill length (bars), or a piece's length
  weight_kg            numeric(14,3) CONSTRAINT purchase_order_line_weight_check CHECK (weight_kg > 0),   -- approximate kg, 3 decimals (P08)
  weight_typed         boolean NOT NULL DEFAULT false,                           -- typed by the person, not worked out from the product
  rate                 numeric(14,2) CONSTRAINT purchase_order_line_rate_check CHECK (rate > 0),          -- O01: starts blank
  rate_basis           text CONSTRAINT purchase_order_line_basis_check
                       CHECK (rate_basis IN ('per_kg', 'per_piece', 'per_bar', 'per_metre', 'per_lot', 'per_service')),   -- O02
  hsn_id               bigint NOT NULL REFERENCES hsn_code,                       -- G05: the product's HSN
  hsn_rate_id          bigint REFERENCES hsn_rate,                                -- the GST rate line used (on the order date)
  gst_rate             numeric(5,2),
  received_qty         numeric(14,3) NOT NULL DEFAULT 0 CONSTRAINT purchase_order_line_received_check CHECK (received_qty >= 0),   -- only by a GRN (3b)
  returned_qty         numeric(14,3) NOT NULL DEFAULT 0 CONSTRAINT purchase_order_line_returned_check CHECK (returned_qty >= 0),   -- O12: back to the requisition
  note                 text CONSTRAINT purchase_order_line_note_check CHECK (length(note) <= 300),
  row_version          bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_order_line_no_uq UNIQUE (po_id, line_no) DEFERRABLE INITIALLY DEFERRED,   -- lines are renumbered when one is removed
  CONSTRAINT purchase_order_line_whole CHECK (unit NOT IN ('pcs', 'bar') OR quantity = trunc(quantity)),
  CONSTRAINT purchase_order_line_gst CHECK ((hsn_rate_id IS NULL) = (gst_rate IS NULL)),
  CONSTRAINT purchase_order_line_returned_le CHECK (returned_qty <= quantity)
);
CREATE INDEX purchase_order_line_po_ix ON purchase_order_line (po_id);
CREATE INDEX purchase_order_line_req_ix ON purchase_order_line (requisition_line_id) WHERE requisition_line_id IS NOT NULL;
CREATE INDEX purchase_order_line_product_ix ON purchase_order_line (product_id, po_id DESC);

-- O13: each earlier version of a revised order, exactly as it was (header, lines, totals), with the reason for
-- the revision that replaced it. Never changed or deleted.
CREATE TABLE purchase_order_revision (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  po_id       bigint NOT NULL REFERENCES purchase_order,
  revision    smallint NOT NULL,
  snapshot    jsonb NOT NULL,
  reason      text NOT NULL CONSTRAINT purchase_order_revision_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  created_by  bigint REFERENCES app_user,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_order_revision_uq UNIQUE (po_id, revision)
);

-- O10: every time the order went to the vendor — who, how and when.
CREATE TABLE purchase_order_send (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  po_id        bigint NOT NULL REFERENCES purchase_order,
  revision     smallint NOT NULL,
  via          text NOT NULL CONSTRAINT purchase_order_send_via_check CHECK (via IN ('email', 'whatsapp', 'hand', 'other')),
  sent_at      timestamptz NOT NULL,
  note         text CONSTRAINT purchase_order_send_note_check CHECK (length(note) <= 300),
  recorded_by  bigint REFERENCES app_user,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX purchase_order_send_po_ix ON purchase_order_send (po_id);

-- Each line with its value and GST, worked out here every time it is read (never stored, so never stale).
CREATE VIEW purchase_order_line_calc AS
SELECT l.*, a.amount, t.cgst, t.sgst, t.igst
  FROM erp.purchase_order_line l
  JOIN erp.purchase_order o ON o.id = l.po_id
 CROSS JOIN LATERAL (SELECT erp.po_line_amount(l.rate_basis, l.unit, l.quantity, l.weight_kg, l.length_mm, l.rate) AS amount) a
 CROSS JOIN LATERAL erp.gst_split(a.amount, l.gst_rate, o.inter_state) t;

-- The order's totals (O05, G13): round-off to the nearest rupee, 50 paise and above up, at most ₹1.
-- complete = every line has its value and GST rate.
CREATE FUNCTION po_totals(p_po bigint, OUT taxable numeric, OUT cgst numeric, OUT sgst numeric, OUT igst numeric,
                          OUT before_round numeric, OUT round_off numeric, OUT grand_total numeric, OUT complete boolean)
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(c.amount), 0.00), coalesce(sum(c.cgst), 0.00), coalesce(sum(c.sgst), 0.00), coalesce(sum(c.igst), 0.00),
         coalesce(sum(c.amount + c.cgst + c.sgst + c.igst), 0.00),
         round(coalesce(sum(c.amount + c.cgst + c.sgst + c.igst), 0.00), 0) - coalesce(sum(c.amount + c.cgst + c.sgst + c.igst), 0.00),
         round(coalesce(sum(c.amount + c.cgst + c.sgst + c.igst), 0.00), 0),
         count(*) > 0 AND bool_and(c.amount IS NOT NULL AND c.gst_rate IS NOT NULL)
    FROM erp.purchase_order_line_calc c WHERE c.po_id = p_po
$$;

-- -----------------------------------------------------------------------------
-- 6. How much of a requisition line is ordered (R05, R06)
-- -----------------------------------------------------------------------------
-- ordered: on Confirmed (and later) orders, less what a short-close sent back; being_ordered: on draft orders;
-- received: by GRNs (3b); balance: still to be ordered = quantity − ordered − closed (never below 0).
CREATE FUNCTION requisition_line_progress(p_line bigint, OUT ordered numeric, OUT being_ordered numeric, OUT received numeric,
                                          OUT closed numeric, OUT balance numeric, OUT free numeric)
LANGUAGE sql STABLE AS $$
  SELECT x.ordered, x.being, x.received, r.closed_qty,
         greatest(r.quantity - x.ordered - r.closed_qty, 0.000),
         greatest(r.quantity - x.ordered - x.being - r.closed_qty, 0.000)
    FROM erp.purchase_requisition_line r
   CROSS JOIN LATERAL (
     SELECT coalesce(sum(l.quantity - l.returned_qty) FILTER (WHERE o.status NOT IN ('draft', 'cancelled')), 0.000) AS ordered,
            coalesce(sum(l.quantity) FILTER (WHERE o.status = 'draft'), 0.000) AS being,
            coalesce(sum(l.received_qty) FILTER (WHERE o.status <> 'cancelled'), 0.000) AS received
       FROM erp.purchase_order_line l JOIN erp.purchase_order o ON o.id = l.po_id
      WHERE l.requisition_line_id = r.id) x
   WHERE r.id = p_line
$$;

-- A submitted requisition's progress, for the screens: submitted, partly_ordered or ordered.
CREATE FUNCTION requisition_progress(p_req bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN q.status <> 'submitted' THEN q.status
              WHEN bool_and(p.balance = 0) THEN 'ordered'
              WHEN bool_or(p.ordered > 0) THEN 'partly_ordered'
              ELSE 'submitted' END
    FROM erp.purchase_requisition q
    LEFT JOIN erp.purchase_requisition_line l ON l.requisition_id = q.id
    LEFT JOIN LATERAL erp.requisition_line_progress(l.id) p ON true
   WHERE q.id = p_req
   GROUP BY q.status
$$;

-- -----------------------------------------------------------------------------
-- 7. Confirm: ONE set of checks wherever an order is confirmed (O03, O05, O06, G05, P12, V05, V06, V09)
-- -----------------------------------------------------------------------------
-- The server asks for this list before confirming and shows every problem; the guard below asks again and
-- refuses the confirmation while it is not empty. Lines are named "Line 2 (EN31 Round Ø50)".
-- p_confirm = false: the checks a revision must pass too (Codex review): every line complete and its GST in force;
-- the vendor and the requisitions' status are checked when the order is confirmed (O13 keeps the vendor).
CREATE FUNCTION po_problems(p_po bigint, p_confirm boolean) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE
  o erp.purchase_order;
  l record;
  out text[] := '{}';
  v text;
  late boolean := false;
BEGIN
  SELECT * INTO o FROM erp.purchase_order WHERE id = p_po;
  IF o.id IS NULL THEN RETURN ARRAY['No such purchase order.']; END IF;
  IF p_confirm THEN
    v := erp.vendor_po_problem(o.vendor_id);
    IF v IS NOT NULL THEN out := out || v; END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = p_po) THEN
    out := out || 'Add at least one line.'::text;
  END IF;
  FOR l IN
    SELECT c.*, erp.product_label(c.product_id) AS label, p.is_active AS product_active, h.code AS hsn_code,
           erp.gst_rate_line_on(c.hsn_id, o.po_date) AS rate_line_now, rl.required_by,
           q.status AS requisition_status
      FROM erp.purchase_order_line_calc c
      JOIN erp.product p ON p.id = c.product_id
      JOIN erp.hsn_code h ON h.id = c.hsn_id
      LEFT JOIN erp.purchase_requisition_line rl ON rl.id = c.requisition_line_id
      LEFT JOIN erp.purchase_requisition q ON q.id = rl.requisition_id
     WHERE c.po_id = p_po ORDER BY c.line_no
  LOOP
    IF NOT l.product_active THEN out := out || format('Line %s (%s): the product is deactivated (P12).', l.line_no, l.label); END IF;
    IF l.rate IS NULL THEN out := out || format('Line %s (%s): enter the rate.', l.line_no, l.label); END IF;
    IF l.rate_basis IS NULL THEN out := out || format('Line %s (%s): choose the rate basis.', l.line_no, l.label); END IF;
    IF l.rate_basis = 'per_kg' AND l.weight_kg IS NULL THEN
      out := out || format('Line %s (%s): a kg line needs its weight in kg.', l.line_no, l.label);
    ELSIF l.rate_basis IS NOT NULL AND NOT erp.rate_basis_fits(l.rate_basis, l.unit, l.length_mm) THEN
      out := out || format('Line %s (%s): the rate basis “%s” does not fit the unit %s.', l.line_no, l.label, replace(l.rate_basis, '_', ' '), l.unit);
    END IF;
    IF l.rate_line_now IS NULL THEN
      out := out || format('Line %s (%s): HSN %s has no usable GST rate on %s (G05).', l.line_no, l.label, l.hsn_code, to_char(o.po_date, 'DD Mon YYYY'));
    ELSIF l.hsn_rate_id IS DISTINCT FROM l.rate_line_now THEN
      out := out || format('Line %s (%s): its GST rate is not the one in force on %s — open the order again.', l.line_no, l.label, to_char(o.po_date, 'DD Mon YYYY'));
    END IF;
    IF p_confirm AND l.requisition_line_id IS NOT NULL AND l.requisition_status <> 'submitted' THEN
      out := out || format('Line %s (%s): its requisition is %s, so nothing more is ordered from it.', l.line_no, l.label, l.requisition_status);
    END IF;
    IF l.required_by IS NOT NULL AND o.delivery_date > l.required_by THEN late := true; END IF;
  END LOOP;
  IF late AND btrim(coalesce(o.delivery_late_reason, '')) = '' THEN
    out := out || 'The delivery date is later than a requisition’s required-by date: give the reason (O06).'::text;
  END IF;
  RETURN out;
END $$;

CREATE FUNCTION po_confirm_problems(p_po bigint) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT erp.po_problems(p_po, true)
$$;

-- O13: does the revision raise a rate or a quantity (or add a line) compared with the version it replaces?
CREATE FUNCTION po_revision_raises(p_po bigint, p_before jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM erp.purchase_order_line l
      JOIN erp.purchase_order_line_calc c ON c.id = l.id
      LEFT JOIN jsonb_to_recordset(p_before->'lines') AS b(id bigint, quantity numeric, rate numeric, "rateBasis" text, amount numeric) ON b.id = l.id
     -- A new line, a higher quantity or rate, another rate basis, or a higher line value (a weight, length or unit
     -- that raises it) all count as raising the order (Codex review: a basis change can multiply the value).
     WHERE l.po_id = p_po AND (b.id IS NULL OR l.quantity > b.quantity OR l.rate > coalesce(b.rate, 0)
                               OR l.rate_basis IS DISTINCT FROM b."rateBasis" OR coalesce(c.amount, 0) > coalesce(b.amount, 0)))
$$;

-- The version as it was, for the revision history (header, lines with their values, totals).
CREATE FUNCTION po_snapshot(p_po bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'revision', o.revision, 'revisionReason', o.revision_reason, 'number', o.number, 'poDate', o.po_date, 'status', o.status,
    'vendorId', o.vendor_id, 'deliveryDate', o.delivery_date, 'deliveryLateReason', o.delivery_late_reason,
    'paymentDays', o.payment_days, 'freightTerms', o.freight_terms, 'mtcRequired', o.mtc_required, 'note', o.note,
    'approval', o.approval, 'approvedBy', o.approved_by, 'approvedAt', o.approved_at,
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
               'id', c.id, 'lineNo', c.line_no, 'productId', c.product_id, 'product', erp.product_label(c.product_id),
               'requisitionLineId', c.requisition_line_id, 'quantity', c.quantity::text, 'unit', c.unit, 'lengthMm', c.length_mm::text,
               'weightKg', c.weight_kg::text, 'rate', c.rate::text, 'rateBasis', c.rate_basis, 'gstRate', c.gst_rate::text,
               'amount', c.amount::text, 'cgst', c.cgst::text, 'sgst', c.sgst::text, 'igst', c.igst::text, 'receivedQty', c.received_qty::text)
               ORDER BY c.line_no) FROM erp.purchase_order_line_calc c WHERE c.po_id = o.id), '[]'::jsonb),
    'totals', (SELECT jsonb_build_object('taxable', t.taxable::text, 'cgst', t.cgst::text, 'sgst', t.sgst::text, 'igst', t.igst::text,
                                         'roundOff', t.round_off::text, 'grandTotal', t.grand_total::text) FROM erp.po_totals(o.id) t))
    FROM erp.purchase_order o WHERE o.id = p_po
$$;

-- -----------------------------------------------------------------------------
-- 8. Guards (second line of defence)
-- -----------------------------------------------------------------------------
CREATE FUNCTION forbid_document_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A % is never deleted — cancel or close it with a reason instead', replace(TG_TABLE_NAME, '_', ' ') USING ERRCODE = 'restrict_violation';
END $$;

-- The server marks the one transaction that revises order N, short-closes it, or posts a GRN for it (3b).
CREATE FUNCTION po_marked(p_setting text, p_po bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('erp.' || p_setting, true), '') = p_po::text
$$;
CREATE FUNCTION grn_posting() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('erp.grn_posting', true), '') = 'on'
$$;

-- ---------- requisition ----------
CREATE FUNCTION purchase_requisition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('purchase.requisition.create', 'raise or change a purchase requisition');
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL THEN
      RAISE EXCEPTION 'A requisition starts as a draft; it gets its number when it is submitted (R01, R07)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.company_id, NEW.created_by, NEW.created_at, NEW.source) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at, OLD.source)
     OR (OLD.number IS NOT NULL AND (NEW.number, NEW.document_number_id, NEW.requisition_date, NEW.submitted_at) IS DISTINCT FROM (OLD.number, OLD.document_number_id, OLD.requisition_date, OLD.submitted_at)) THEN
    RAISE EXCEPTION 'A requisition''s number, date and maker never change (R07)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'draft' AND NEW.note IS DISTINCT FROM OLD.note THEN
    RAISE EXCEPTION 'Only a draft requisition can be changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('submitted', 'cancelled')) OR (OLD.status = 'submitted' AND NEW.status = 'closed')) THEN
      RAISE EXCEPTION 'A % requisition cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'submitted' AND NOT EXISTS (SELECT 1 FROM erp.purchase_requisition_line WHERE requisition_id = NEW.id) THEN
      RAISE EXCEPTION 'Add at least one line before submitting (R02)' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF OLD.status IN ('closed', 'cancelled') AND (to_jsonb(NEW) - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version') THEN
    RAISE EXCEPTION 'A % requisition never changes', OLD.status USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_requisition_guard BEFORE INSERT OR UPDATE ON purchase_requisition FOR EACH ROW EXECUTE FUNCTION purchase_requisition_guard();
CREATE TRIGGER purchase_requisition_no_delete BEFORE DELETE ON purchase_requisition FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();

-- A requisition line changes only while its requisition is a draft. Its closed balance changes when the
-- requisition is closed, or when an order short-closes and the Purchase person chooses "close it" (O12).
CREATE FUNCTION purchase_requisition_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r erp.purchase_requisition; row_ erp.purchase_requisition_line := coalesce(NEW, OLD);
BEGIN
  SELECT * INTO r FROM erp.purchase_requisition WHERE id = row_.requisition_id;
  IF TG_OP = 'UPDATE' AND NEW.requisition_id IS DISTINCT FROM OLD.requisition_id THEN
    RAISE EXCEPTION 'A requisition line stays on its requisition' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'closed_qty' - 'row_version') = (to_jsonb(OLD) - 'closed_qty' - 'row_version') THEN
    -- Only the closed balance: closing the requisition, or a short-close that closes the balance (O12).
    IF erp.actor_id() IS NOT NULL AND NOT (erp.user_may(erp.actor_id(), 'purchase.requisition.create') OR erp.user_may(erp.actor_id(), 'purchase.order.create')) THEN
      RAISE EXCEPTION 'You do not have permission to close a requisition''s balance' USING ERRCODE = 'restrict_violation';
    END IF;
    IF r.status <> 'submitted' AND NOT (r.status = 'closed' AND NEW.closed_qty >= OLD.closed_qty) THEN
      RAISE EXCEPTION 'Only a submitted requisition''s balance is closed' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  PERFORM erp.require_actor('purchase.requisition.create', 'change a purchase requisition');
  IF r.status <> 'draft' THEN
    RAISE EXCEPTION 'Only a draft requisition can be changed: this one is %', r.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.closed_qty <> 0 THEN
    RAISE EXCEPTION 'A draft requisition has nothing closed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    IF NOT EXISTS (SELECT 1 FROM erp.product WHERE id = NEW.product_id AND is_active) THEN
      RAISE EXCEPTION 'Product % is deactivated: pick an active product (P12)', erp.product_label(NEW.product_id) USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- [PENDING Phase 4] sales orders come in Phase 4; the field is ready, only "stock" is usable now.
  IF NEW.purpose = 'sales_order' THEN
    RAISE EXCEPTION 'Sales orders come in Phase 4: for now a requisition line is for stock (R02)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_requisition_line_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_requisition_line FOR EACH ROW EXECUTE FUNCTION purchase_requisition_line_guard();

-- ---------- purchase order ----------
CREATE FUNCTION purchase_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prob text;
  problems text[];
  t record;
  lim numeric;
  ours char(2);
  theirs char(2);
  approving boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.order.create', 'make a purchase order');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL OR NEW.approval <> 'not_needed' OR NEW.revision <> 0 THEN
      RAISE EXCEPTION 'A purchase order starts as a draft; it gets its number when it is confirmed (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    approving := OLD.approval = 'pending' AND NEW.approval = 'approved';
    IF approving THEN
      PERFORM erp.require_actor('purchase.order.approve', 'approve a purchase order above the value limit');
      IF (to_jsonb(NEW) - 'approval' - 'approved_by' - 'approved_at' - 'approval_note' - 'row_version')
         IS DISTINCT FROM (to_jsonb(OLD) - 'approval' - 'approved_by' - 'approved_at' - 'approval_note' - 'row_version') THEN
        RAISE EXCEPTION 'An approval changes nothing else on the order' USING ERRCODE = 'restrict_violation';
      END IF;
    ELSE
      PERFORM erp.require_actor('purchase.order.create', 'change a purchase order');
      IF NEW.approval = 'approved' AND OLD.approval <> 'approved' THEN
        RAISE EXCEPTION 'Only an Owner''s approval of a pending order makes it approved (O04)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    IF OLD.status IN ('cancelled', 'short_closed', 'closed') AND (to_jsonb(NEW) - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version') THEN
      RAISE EXCEPTION 'A % order never changes', replace(OLD.status, '_', '-') USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = OLD.id AND received_qty > 0) THEN
      RAISE EXCEPTION 'Something has already been received against this order: it cannot be cancelled (O11)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.company_id, NEW.created_by, NEW.created_at, NEW.repeat_of) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at, OLD.repeat_of)
       OR (OLD.number IS NOT NULL AND (NEW.number, NEW.document_number_id, NEW.po_date, NEW.confirmed_by, NEW.confirmed_at)
                                      IS DISTINCT FROM (OLD.number, OLD.document_number_id, OLD.po_date, OLD.confirmed_by, OLD.confirmed_at)) THEN
      RAISE EXCEPTION 'A purchase order''s number, date and maker never change (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id AND OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'The vendor cannot be changed once the order is confirmed — cancel it and raise a new order (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- What the order says (delivery, terms, revision) changes only in a draft or in its revision (O13).
    IF (NEW.delivery_date, NEW.delivery_late_reason, NEW.payment_days, NEW.freight_terms, NEW.mtc_required, NEW.note, NEW.revision, NEW.revision_reason)
       IS DISTINCT FROM (OLD.delivery_date, OLD.delivery_late_reason, OLD.payment_days, OLD.freight_terms, OLD.mtc_required, OLD.note, OLD.revision, OLD.revision_reason)
       AND OLD.status <> 'draft' AND NOT erp.po_marked('po_revision', OLD.id) THEN
      RAISE EXCEPTION 'A confirmed order changes only by a revision, with a reason (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.revision <> OLD.revision THEN
      IF NEW.revision <> OLD.revision + 1 OR OLD.status NOT IN ('confirmed', 'sent', 'partially_received') THEN
        RAISE EXCEPTION 'Only a confirmed, sent or partly received order is revised, one revision at a time (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM erp.purchase_order_revision WHERE po_id = OLD.id AND revision = OLD.revision) THEN
        RAISE EXCEPTION 'A revision keeps the earlier version first (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    -- Status steps (O09, O11, O12). Receipt statuses only ever by a GRN.
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NEW.status IN ('partially_received', 'received') AND NOT erp.grn_posting() THEN
        RAISE EXCEPTION 'Receipt statuses are set only by a GRN, never by hand (O09)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NOT ((OLD.status = 'draft' AND NEW.status IN ('confirmed', 'cancelled'))
           OR (OLD.status = 'confirmed' AND NEW.status IN ('sent', 'cancelled', 'partially_received', 'received'))
           OR (OLD.status = 'sent' AND NEW.status IN ('confirmed', 'cancelled', 'partially_received', 'received'))
           OR (OLD.status = 'partially_received' AND NEW.status IN ('received', 'short_closed'))) THEN
        RAISE EXCEPTION 'A % purchase order cannot become %', replace(OLD.status, '_', ' '), replace(NEW.status, '_', ' ') USING ERRCODE = 'restrict_violation';
      END IF;
      IF OLD.status = 'sent' AND NEW.status = 'confirmed' AND NEW.revision = OLD.revision THEN
        RAISE EXCEPTION 'A sent order goes back to Confirmed only when it is revised (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'sent' AND NEW.approval = 'pending' THEN
        RAISE EXCEPTION 'This order waits for an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'cancelled' AND EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = OLD.id AND received_qty > 0) THEN
        RAISE EXCEPTION 'Something has already been received against this order: it cannot be cancelled (O11)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'confirmed' AND OLD.status = 'draft' THEN
        IF NEW.number IS NULL THEN
          RAISE EXCEPTION 'A confirmed order has its number' USING ERRCODE = 'restrict_violation';
        END IF;
        problems := erp.po_confirm_problems(NEW.id);
        -- The vendor and dates of NEW (this row) are what the checks must see.
        IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id OR NEW.po_date IS DISTINCT FROM OLD.po_date OR NEW.delivery_date IS DISTINCT FROM OLD.delivery_date
           OR NEW.delivery_late_reason IS DISTINCT FROM OLD.delivery_late_reason THEN
          RAISE EXCEPTION 'Save the order before confirming it' USING ERRCODE = 'restrict_violation';
        END IF;
        IF cardinality(problems) > 0 THEN
          RAISE EXCEPTION 'The order cannot be confirmed yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation';
        END IF;
        SELECT * INTO t FROM erp.po_totals(NEW.id);
        SELECT po_approval_limit INTO lim FROM erp.purchase_settings WHERE company_id = NEW.company_id;
        IF t.grand_total > lim AND NEW.approval <> 'pending' THEN
          RAISE EXCEPTION 'This order is above the Owner''s limit: it needs an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
        END IF;
        IF t.grand_total <= lim AND NEW.approval <> 'not_needed' THEN
          RAISE EXCEPTION 'This order is within the limit and needs no approval (O04)' USING ERRCODE = 'restrict_violation';
        END IF;
      END IF;
    END IF;
    IF NEW.approval = 'pending' AND OLD.approval <> 'pending' AND NOT (OLD.status = 'draft' AND NEW.status = 'confirmed') AND NEW.revision = OLD.revision THEN
      RAISE EXCEPTION 'An order waits for approval only when it is confirmed or revised (O04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.sent_at, NEW.sent_by, NEW.sent_via) IS DISTINCT FROM (OLD.sent_at, OLD.sent_by, OLD.sent_via) AND NEW.sent_at IS NOT NULL AND NEW.approval = 'pending' THEN
      RAISE EXCEPTION 'This order waits for an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.short_close_choice IS DISTINCT FROM OLD.short_close_choice AND NEW.status <> 'short_closed' THEN
      RAISE EXCEPTION 'The short-close choice is made when the order is short-closed (O12)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- The vendor: usable for a new order (V05, V06, V09, O03) whenever it is chosen; the GST split from its state (O05).
  IF TG_OP = 'INSERT' OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
    prob := erp.vendor_po_problem(NEW.vendor_id);
    IF prob IS NOT NULL THEN RAISE EXCEPTION '%', prob USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  SELECT state_code INTO ours FROM erp.company WHERE id = NEW.company_id;
  SELECT state_code INTO theirs FROM erp.vendor WHERE id = NEW.vendor_id;
  NEW.inter_state := ours IS DISTINCT FROM theirs;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_guard BEFORE INSERT OR UPDATE ON purchase_order FOR EACH ROW EXECUTE FUNCTION purchase_order_guard();
CREATE TRIGGER purchase_order_no_delete BEFORE DELETE ON purchase_order FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();

-- At the end of a revision: a higher rate or quantity (or a new line) on an order above the limit waits for an
-- Owner's approval again (O13, O04). Checked when the transaction ends, so every line change is seen.
CREATE FUNCTION purchase_order_revision_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before jsonb; lim numeric; total numeric;
BEGIN
  IF NEW.revision = OLD.revision THEN RETURN NULL; END IF;
  IF cardinality(erp.po_problems(NEW.id, false)) > 0 THEN
    RAISE EXCEPTION 'The revised order is not complete: %', array_to_string(erp.po_problems(NEW.id, false), ' ') USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT snapshot INTO before FROM erp.purchase_order_revision WHERE po_id = NEW.id AND revision = OLD.revision;
  SELECT po_approval_limit INTO lim FROM erp.purchase_settings WHERE company_id = NEW.company_id;
  SELECT grand_total INTO total FROM erp.po_totals(NEW.id);
  IF erp.po_revision_raises(NEW.id, before) AND total > lim
     AND (SELECT approval FROM erp.purchase_order WHERE id = NEW.id) = 'approved'
     AND (SELECT approved_at FROM erp.purchase_order WHERE id = NEW.id) IS NOT DISTINCT FROM OLD.approved_at THEN
    RAISE EXCEPTION 'A higher rate or quantity on an order above the limit needs the Owner''s approval again (O13, O04)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF erp.po_revision_raises(NEW.id, before) AND total > lim AND (SELECT approval FROM erp.purchase_order WHERE id = NEW.id) = 'not_needed' THEN
    RAISE EXCEPTION 'A higher rate or quantity on an order above the limit needs the Owner''s approval (O13, O04)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_order_revision_approval AFTER UPDATE OF revision ON purchase_order
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION purchase_order_revision_check();

-- A line changes only while its order is a draft, or inside the order's revision (O13); received quantities only
-- by a GRN (O09); the quantity sent back to the requisition only when the order is short-closed (O12).
CREATE FUNCTION purchase_order_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o erp.purchase_order;
  row_ erp.purchase_order_line := coalesce(NEW, OLD);
  rl record;
  others jsonb;
BEGIN
  SELECT * INTO o FROM erp.purchase_order WHERE id = row_.po_id;
  IF TG_OP = 'UPDATE' AND NEW.po_id IS DISTINCT FROM OLD.po_id THEN
    RAISE EXCEPTION 'A line stays on its order' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    others := to_jsonb(NEW) - 'received_qty' - 'returned_qty' - 'row_version';
    IF NEW.received_qty IS DISTINCT FROM OLD.received_qty AND NOT erp.grn_posting() THEN
      RAISE EXCEPTION 'Received quantities are set only by a GRN (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.returned_qty IS DISTINCT FROM OLD.returned_qty AND NOT erp.po_marked('po_short_close', o.id) THEN
      RAISE EXCEPTION 'A balance goes back to the requisition only when the order is short-closed (O12)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF others = to_jsonb(OLD) - 'received_qty' - 'returned_qty' - 'row_version' THEN
      IF NEW.returned_qty IS DISTINCT FROM OLD.returned_qty THEN PERFORM erp.require_actor('purchase.order.create', 'short-close a purchase order'); END IF;
      RETURN NEW;
    END IF;
  END IF;
  PERFORM erp.require_actor('purchase.order.create', 'change a purchase order');
  IF NOT (o.status = 'draft' OR (erp.po_marked('po_revision', o.id) AND o.status IN ('confirmed', 'sent', 'partially_received'))) THEN
    RAISE EXCEPTION 'A confirmed order changes only by a revision, with a reason (O13)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.received_qty > 0 THEN
      RAISE EXCEPTION 'Line % has goods received against it: it stays on the order (O13)', OLD.line_no USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.received_qty > 0 AND (NEW.product_id, NEW.unit, NEW.requisition_line_id) IS DISTINCT FROM (OLD.product_id, OLD.unit, OLD.requisition_line_id) THEN
    RAISE EXCEPTION 'Line % has goods received against it: its product and unit stay (O13)', OLD.line_no USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.quantity < NEW.received_qty AND (TG_OP = 'INSERT' OR NEW.quantity IS DISTINCT FROM OLD.quantity) THEN
    RAISE EXCEPTION 'Line %: the quantity cannot be less than what has already been received (%)', NEW.line_no, trim_scale(NEW.received_qty) USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.received_qty <> 0 OR NEW.returned_qty <> 0 THEN
      RAISE EXCEPTION 'A new line has nothing received' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    IF NOT EXISTS (SELECT 1 FROM erp.product WHERE id = NEW.product_id AND is_active) THEN
      RAISE EXCEPTION 'Product % is deactivated: pick an active product (P12)', erp.product_label(NEW.product_id) USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.hsn_id IS DISTINCT FROM (SELECT hsn_id FROM erp.product WHERE id = NEW.product_id) AND (TG_OP = 'INSERT' OR NEW.hsn_id IS DISTINCT FROM OLD.hsn_id OR NEW.product_id IS DISTINCT FROM OLD.product_id) THEN
    RAISE EXCEPTION 'A line''s HSN is its product''s HSN (G05)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.hsn_rate_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.hsn_rate WHERE id = NEW.hsn_rate_id AND hsn_id = NEW.hsn_id AND gst_rate = NEW.gst_rate) THEN
    RAISE EXCEPTION 'A line''s GST rate is a rate line of its own HSN (G05)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.requisition_line_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.requisition_line_id IS DISTINCT FROM OLD.requisition_line_id
                                              OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.unit IS DISTINCT FROM OLD.unit) THEN
    SELECT l.product_id, l.unit, q.status, q.number INTO rl
      FROM erp.purchase_requisition_line l JOIN erp.purchase_requisition q ON q.id = l.requisition_id WHERE l.id = NEW.requisition_line_id;
    IF rl.status IS DISTINCT FROM 'submitted' THEN
      RAISE EXCEPTION 'Only a submitted requisition''s lines are ordered (R05)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF rl.product_id <> NEW.product_id OR rl.unit <> NEW.unit THEN
      RAISE EXCEPTION 'A line from requisition % keeps its product and unit (R05)', rl.number USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_line_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_order_line FOR EACH ROW EXECUTE FUNCTION purchase_order_line_guard();

-- R05, R06: a requisition line is never ordered beyond its quantity (orders not cancelled, drafts included —
-- what a draft holds is "being ordered" — plus its closed balance). Checked when the transaction ends.
CREATE FUNCTION requisition_line_not_overordered(p_line bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r record; taken numeric;
BEGIN
  -- Lock the requisition line first (Codex review): two orders taking from it at the same moment queue here, and
  -- the second then counts the first's committed lines, so together they never order more than it asks.
  PERFORM 1 FROM erp.purchase_requisition_line WHERE id = p_line FOR NO KEY UPDATE;   -- not FOR UPDATE: the lines' own foreign-key locks must not block it
  SELECT l.quantity, l.closed_qty, l.unit, l.line_no, q.number INTO r
    FROM erp.purchase_requisition_line l JOIN erp.purchase_requisition q ON q.id = l.requisition_id WHERE l.id = p_line;
  SELECT coalesce(sum(ol.quantity - ol.returned_qty), 0) INTO taken
    FROM erp.purchase_order_line ol JOIN erp.purchase_order o ON o.id = ol.po_id
   WHERE ol.requisition_line_id = p_line AND o.status <> 'cancelled';
  IF taken + r.closed_qty > r.quantity THEN
    RAISE EXCEPTION 'Requisition % line % asks for % %, but its orders would come to % % (R05): order only what is left, or add the extra as a line of its own',
      r.number, r.line_no, trim_scale(r.quantity), r.unit, trim_scale(taken + r.closed_qty), r.unit USING ERRCODE = 'restrict_violation';
  END IF;
END $$;

CREATE FUNCTION check_requisition_lines_taken() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'purchase_order_line' THEN
    IF NEW.requisition_line_id IS NOT NULL THEN PERFORM erp.requisition_line_not_overordered(NEW.requisition_line_id); END IF;
  ELSIF TG_TABLE_NAME = 'purchase_requisition_line' THEN
    PERFORM erp.requisition_line_not_overordered(NEW.id);
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER purchase_order_line_taken AFTER INSERT OR UPDATE OF quantity, returned_qty, requisition_line_id ON purchase_order_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_requisition_lines_taken();
CREATE CONSTRAINT TRIGGER purchase_requisition_line_taken AFTER UPDATE OF closed_qty, quantity ON purchase_requisition_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_requisition_lines_taken();

-- A revision and a send record are never changed or deleted.
CREATE FUNCTION purchase_order_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o erp.purchase_order;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A % is kept as it was: it is never changed or deleted', replace(TG_TABLE_NAME, '_', ' ') USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('purchase.order.create', 'record this on a purchase order');
  SELECT * INTO o FROM erp.purchase_order WHERE id = NEW.po_id;
  IF TG_TABLE_NAME = 'purchase_order_send' THEN
    IF o.status NOT IN ('confirmed', 'sent', 'partially_received', 'received') THEN
      RAISE EXCEPTION 'Only a confirmed order is sent to the vendor (O10)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF o.approval = 'pending' THEN
      RAISE EXCEPTION 'This order waits for an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.revision <> o.revision THEN
      RAISE EXCEPTION 'The order sent is its latest revision' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    IF NEW.revision <> o.revision OR NOT erp.po_marked('po_revision', o.id) THEN
      RAISE EXCEPTION 'An earlier version is kept only when the order is revised (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_send_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_order_send FOR EACH ROW EXECUTE FUNCTION purchase_order_record_guard();
CREATE TRIGGER purchase_order_revision_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_order_revision FOR EACH ROW EXECUTE FUNCTION purchase_order_record_guard();

-- -----------------------------------------------------------------------------
-- 9. Reviewed versions (013): Confirm and the Owner's approval say which version was reviewed
-- -----------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_requisition', 'purchase_requisition_line', 'purchase_order', 'purchase_order_line'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.bump_row_version()', 'zz_' || t || '_row_version', t);
  END LOOP;
END $$;
CREATE TRIGGER zz_purchase_order_review_guard BEFORE UPDATE ON purchase_order FOR EACH ROW EXECUTE FUNCTION review_guard();

CREATE OR REPLACE FUNCTION review_version(p_kind text, p_id bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v text;
BEGIN
  CASE p_kind
  WHEN 'gst_ledger' THEN
    SELECT m.ledger_id || '.' || m.row_version INTO v FROM erp.tax_ledger_map m WHERE m.id = p_id;
  WHEN 'bank_account' THEN
    SELECT b.row_version || '.' || coalesce((SELECT string_agg(d.id::text, ',' ORDER BY d.id) FROM erp.vendor_bank_document d WHERE d.bank_account_id = b.id), '')
      INTO v FROM erp.vendor_bank_account b WHERE b.id = p_id;
  WHEN 'change_request' THEN
    SELECT cr.row_version || '.' || coalesce(CASE cr.entity
             WHEN 'customer' THEN (SELECT c.row_version FROM erp.customer c WHERE c.id = cr.entity_id)
             WHEN 'customer_site' THEN (SELECT s.row_version FROM erp.customer_site s WHERE s.id = cr.entity_id)
             WHEN 'vendor' THEN (SELECT x.row_version FROM erp.vendor x WHERE x.id = cr.entity_id)
             WHEN 'freight_contract' THEN (SELECT f.row_version FROM erp.freight_contract f WHERE f.id = cr.entity_id)
           END::text, '-')
      INTO v FROM erp.change_request cr WHERE cr.id = p_id;
  WHEN 'charge' THEN
    SELECT c.row_version::text INTO v FROM erp.charge c WHERE c.id = p_id;
  WHEN 'hsn_code' THEN
    SELECT md5(h.row_version || ':' || coalesce(
             (SELECT string_agg(r.id || '.' || r.row_version, ',' ORDER BY r.id) FROM erp.hsn_rate r WHERE r.hsn_id = h.id), ''))
      INTO v FROM erp.hsn_code h WHERE h.id = p_id;
  WHEN 'freight_contract' THEN
    SELECT f.row_version::text INTO v FROM erp.freight_contract f WHERE f.id = p_id;
  WHEN 'grade_equivalent' THEN
    SELECT e.row_version || '.' || ga.row_version || '.' || gb.row_version INTO v
      FROM erp.grade_equivalent e JOIN erp.grade ga ON ga.id = e.grade_a JOIN erp.grade gb ON gb.id = e.grade_b WHERE e.id = p_id;
  WHEN 'purchase_order' THEN
    -- Phase 3a (O03, O04): the order and every one of its lines, exactly as the screen showed them.
    SELECT md5(o.row_version || ':' || coalesce((SELECT string_agg(l.id || '.' || l.row_version, ',' ORDER BY l.id)
                                                   FROM erp.purchase_order_line l WHERE l.po_id = o.id), ''))
      INTO v FROM erp.purchase_order o WHERE o.id = p_id;
  WHEN 'import_batch' THEN
    SELECT md5(b.row_version || ':' || coalesce((
             SELECT string_agg(x.t || '.' || x.id || '.' || x.v, ',' ORDER BY x.t, x.id) FROM (
               SELECT 'customer' AS t, c.id, c.row_version AS v FROM erp.customer c WHERE c.import_batch_id = b.id
               UNION ALL SELECT 'site', s.id, s.row_version FROM erp.customer_site s WHERE s.import_batch_id = b.id
               UNION ALL SELECT 'vendor', x.id, x.row_version FROM erp.vendor x WHERE x.import_batch_id = b.id
               UNION ALL SELECT 'address', a.id, a.row_version FROM erp.address a
                          WHERE a.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = b.id)
                             OR a.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'contact', k.id, k.row_version FROM erp.contact k
                          WHERE k.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = b.id)
                             OR k.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'customer_ledger', cl.id, cl.row_version FROM erp.customer_ledger cl
                          WHERE cl.customer_id IN (SELECT id FROM erp.customer WHERE import_batch_id = b.id)
               UNION ALL SELECT 'vendor_ledger', vl.ledger_id, vl.vendor_id FROM erp.vendor_ledger vl
                          WHERE vl.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'ledger', l.id, l.row_version FROM erp.tally_ledger l WHERE l.import_batch_id = b.id
               UNION ALL SELECT 'hsn', h.id, h.row_version FROM erp.hsn_code h WHERE h.import_batch_id = b.id
               UNION ALL SELECT 'rate', r.id, r.row_version FROM erp.hsn_rate r
                          WHERE r.import_batch_id = b.id OR r.hsn_id IN (SELECT id FROM erp.hsn_code WHERE import_batch_id = b.id)
               UNION ALL SELECT 'charge', ch.id, ch.row_version FROM erp.charge ch WHERE ch.import_batch_id = b.id
               UNION ALL SELECT 'item', i.id, i.row_version FROM erp.tally_stock_item i WHERE i.import_batch_id = b.id
               UNION ALL SELECT 'grade', g.id, g.row_version FROM erp.grade g WHERE g.import_batch_id = b.id
               UNION ALL SELECT 'spelling:' || ga.alias_key, ga.grade_id, 0 FROM erp.grade_alias ga
                          WHERE ga.grade_id IN (SELECT id FROM erp.grade WHERE import_batch_id = b.id)
               UNION ALL SELECT 'product', p.id, p.row_version FROM erp.product p WHERE p.import_batch_id = b.id
               UNION ALL SELECT 'mill:' || ml.seq || ':' || ml.length_mm, ml.product_id, 0 FROM erp.product_mill_length ml
                          WHERE ml.product_id IN (SELECT id FROM erp.product WHERE import_batch_id = b.id)
               UNION ALL SELECT 'tally:' || pt.company_id || ':' || pt.stock_item_id, pt.product_id, 0 FROM erp.product_tally_item pt
                          WHERE pt.product_id IN (SELECT id FROM erp.product WHERE import_batch_id = b.id)
             ) x), ''))
      INTO v FROM erp.import_batch b WHERE b.id = p_id;
  ELSE
    RAISE EXCEPTION 'review_version: unknown kind %', p_kind;
  END CASE;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  k text;
  rid bigint := (n->>'id')::bigint;
BEGIN
  IF erp.actor_id() IS NULL THEN RETURN NEW; END IF;
  CASE TG_TABLE_NAME
  WHEN 'tax_ledger_map' THEN
    IF o->>'confirmed_at' IS NULL AND n->>'confirmed_at' IS NOT NULL THEN k := 'gst_ledger'; END IF;
  WHEN 'vendor_bank_account' THEN
    IF o->>'status' = 'pending' AND n->>'status' IN ('approved', 'rejected') THEN k := 'bank_account'; END IF;
  WHEN 'change_request' THEN
    IF o->>'status' = 'pending' AND n->>'status' IN ('approved', 'rejected') THEN k := 'change_request'; END IF;
  WHEN 'charge' THEN
    IF (o->>'confirmed_at' IS NULL) <> (n->>'confirmed_at' IS NULL) THEN k := 'charge'; END IF;
  WHEN 'hsn_code' THEN
    IF o->>'status' = 'provisional' AND n->>'status' = 'verified' THEN k := 'hsn_code'; END IF;
  WHEN 'hsn_rate' THEN
    IF (o->>'approved_at' IS NULL AND n->>'approved_at' IS NOT NULL) OR (o->>'withdrawn_at' IS NULL AND n->>'withdrawn_at' IS NOT NULL) THEN
      k := 'hsn_code'; rid := (n->>'hsn_id')::bigint;
    END IF;
  WHEN 'freight_contract' THEN
    IF o->>'status' IS DISTINCT FROM n->>'status' THEN k := 'freight_contract'; END IF;
  WHEN 'import_batch' THEN
    IF o->>'undone_at' IS NULL AND n->>'undone_at' IS NOT NULL THEN k := 'import_batch'; END IF;
  WHEN 'grade_equivalent' THEN
    IF o->>'status' IS DISTINCT FROM n->>'status' THEN k := 'grade_equivalent'; END IF;
  WHEN 'purchase_order' THEN
    -- Confirm (O03) and the Owner's approval of an order above the limit (O04).
    IF (o->>'status' = 'draft' AND n->>'status' = 'confirmed') OR (o->>'approval' = 'pending' AND n->>'approval' = 'approved') THEN
      k := 'purchase_order';
    END IF;
  END CASE;
  IF k IS NOT NULL AND NOT erp.was_reviewed(k, rid) THEN
    RAISE EXCEPTION 'An approval must say which version was reviewed: open it again, review it, then approve.' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 10. P13: the requisition a product's reorder level proposes (stock comes in step 3b)
-- -----------------------------------------------------------------------------
-- Given the stock on hand in the reorder level's own unit (mm for bars, pipes and blocks; pieces for rings and
-- circles; kg for plates), the quantity to bring it back up to the level, in the product's buying unit. NULL when
-- the product has no reorder level or is not below it. The stock figure is the caller's: step 3a calls it from
-- tests only (a stock stub); step 3b passes the real stock and switches the proposal on.
CREATE FUNCTION reorder_proposal(p_product bigint, p_stock numeric, OUT quantity numeric, OUT unit text, OUT shortfall numeric, OUT shortfall_unit text)
LANGUAGE plpgsql STABLE AS $$
DECLARE p erp.product; s erp.shape; mill numeric; short numeric;
BEGIN
  SELECT * INTO p FROM erp.product WHERE id = p_product AND is_active;
  IF p.id IS NULL OR p.reorder_level IS NULL OR p_stock IS NULL OR p_stock >= p.reorder_level THEN RETURN; END IF;
  SELECT * INTO s FROM erp.shape WHERE code = p.shape_code;
  short := p.reorder_level - greatest(p_stock, 0);
  shortfall := short; shortfall_unit := p.reorder_basis;
  SELECT length_mm INTO mill FROM erp.product_mill_length WHERE product_id = p.id ORDER BY seq LIMIT 1;
  unit := p.buy_unit;
  IF p.reorder_basis = 'mm' THEN
    quantity := CASE p.buy_unit
      WHEN 'kg' THEN erp.calc_weight_kg(p.id, short, 1)
      WHEN 'm' THEN round(short / 1000, 3)
      ELSE CASE WHEN mill IS NULL THEN NULL ELSE ceil(short / mill) END END;   -- whole bars of the default mill length
  ELSIF p.reorder_basis = 'pcs' THEN
    quantity := CASE p.buy_unit WHEN 'kg' THEN erp.calc_weight_kg(p.id, NULL, short::int) WHEN 'm' THEN NULL ELSE short END;
  ELSE   -- kg (plates)
    quantity := CASE p.buy_unit WHEN 'kg' THEN short ELSE NULL END;
  END IF;
  IF quantity IS NULL THEN   -- no way to turn it into the buying unit: propose it in the level's own unit, in kg when that is kg
    quantity := CASE WHEN p.reorder_basis = 'kg' THEN short ELSE NULL END;
    unit := CASE WHEN p.reorder_basis = 'kg' THEN 'kg' ELSE NULL END;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 11. Activity log and privileges
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('purchase_settings');
SELECT erp.enable_audit('purchase_requisition');
SELECT erp.enable_audit('purchase_requisition_line');
SELECT erp.enable_audit('purchase_order');
SELECT erp.enable_audit('purchase_order_line');
SELECT erp.enable_audit('purchase_order_send');
SELECT erp.enable_audit('purchase_order_revision', ARRAY['snapshot']);   -- the earlier version is on the order's Revisions tab

GRANT SELECT, INSERT, UPDATE ON purchase_settings, purchase_requisition, purchase_requisition_line, purchase_order, purchase_order_line,
  purchase_order_revision, purchase_order_send TO erp_app;
GRANT SELECT ON purchase_order_line_calc TO erp_app;
GRANT DELETE ON purchase_requisition_line, purchase_order_line TO erp_app;   -- lines of a draft (or inside a revision) only; logged
GRANT USAGE, SELECT ON SEQUENCE purchase_requisition_id_seq, purchase_requisition_line_id_seq, purchase_order_id_seq, purchase_order_line_id_seq,
  purchase_order_revision_id_seq, purchase_order_send_id_seq TO erp_app;
