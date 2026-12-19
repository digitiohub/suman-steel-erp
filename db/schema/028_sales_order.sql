-- =============================================================================
-- 028 — The sales order and credit control (Phase 4b)
--
-- Rules: docs/blueprint/Sales.md S01–S15, H01–H05, E14; Masters.md C08, C09; Purchase.md N10.
--   * Draft → Confirmed (number, checks) → Held ↔ Confirmed → Closed or Cancelled. A draft may be incomplete (S02).
--   * one set of checks for every way in: typed, from a quotation, the customer's PO, the Excel template, a repeat (S01)
--   * a line is a quotation line: the same function works out every figure (erp.quotation_line_fill)
--   * a confirmed order changes only by an amendment with a reason; the earlier version is kept, the Owners hear (S12)
--   * credit (H01): open orders + challans not invoiced + unpaid invoices + this order, per plant (C06, data-model Q4).
--     Phases 4c and 4d replace site_exposure, sales_order_dispatched and sales_order_advance_received: nothing is
--     dispatched, invoiced or received yet.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Tables
-- -----------------------------------------------------------------------------
CREATE TABLE sales_order (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT sales_order_number_key UNIQUE,                  -- SO/26-27/0001, at confirmation (S04)
  document_number_id  bigint REFERENCES document_number,
  revision            smallint NOT NULL DEFAULT 0 CONSTRAINT sales_order_revision_check CHECK (revision >= 0),
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT sales_order_status_check CHECK (status IN ('draft', 'confirmed', 'held', 'closed', 'cancelled')),
  source              text NOT NULL DEFAULT 'direct' CONSTRAINT sales_order_source_check CHECK (source IN ('direct', 'quotation', 'document', 'repeat')),
  quotation_id        bigint REFERENCES quotation,
  repeat_of           bigint REFERENCES sales_order,
  customer_id         bigint NOT NULL REFERENCES customer,
  site_id             bigint REFERENCES customer_site,
  bill_address_id     bigint REFERENCES address,
  ship_address_id     bigint REFERENCES address,
  salesperson_id      bigint NOT NULL REFERENCES app_user,
  order_date          date NOT NULL DEFAULT today_ist(),
  delivery_date       date,                                                             -- S05: 3 working days after confirmation when left empty
  po_no               text CONSTRAINT sales_order_po_no_check CHECK (length(po_no) <= 100),
  po_date             date,
  verbal_by           text CONSTRAINT sales_order_verbal_check CHECK (length(verbal_by) <= 200),
  freight_terms       text CONSTRAINT sales_order_freight_check CHECK (freight_terms IN ('paid', 'to_pay', 'ex_works', 'door')),   -- S10
  payment_terms       text CONSTRAINT sales_order_payment_check CHECK (length(payment_terms) <= 300),
  other_terms         text CONSTRAINT sales_order_other_check CHECK (length(other_terms) <= 1000),
  advance_pct         numeric(5,2) NOT NULL DEFAULT 0 CONSTRAINT sales_order_advance_check CHECK (advance_pct BETWEEN 0 AND 100),  -- S09
  advance_released_by bigint REFERENCES app_user,
  advance_release_reason text CONSTRAINT sales_order_release_check CHECK (length(advance_release_reason) <= 500),
  inter_state         boolean,
  is_export           boolean NOT NULL DEFAULT false,                                   -- [PENDING CA-8] as on the quotation
  allow_width_mm      numeric(6,2) CONSTRAINT sales_order_allow_w_check CHECK (allow_width_mm BETWEEN 0 AND 100),
  allow_length_mm     numeric(6,2) CONSTRAINT sales_order_allow_l_check CHECK (allow_length_mm BETWEEN 0 AND 100),
  allow_thick_mm      numeric(6,2) CONSTRAINT sales_order_allow_t_check CHECK (allow_thick_mm BETWEEN 0 AND 100),
  internal_note       text CONSTRAINT sales_order_note_check CHECK (length(internal_note) <= 1000),        -- never printed (S11)
  -- H01: over the limit, an Owner or the Accounts head lets this order through, up to the exposure they saw.
  credit_asked_by     bigint REFERENCES app_user,
  credit_asked_at     timestamptz,
  credit_approved_by  bigint REFERENCES app_user,
  credit_approved_upto numeric(16,2) CONSTRAINT sales_order_upto_check CHECK (credit_approved_upto > 0),
  credit_reason       text CONSTRAINT sales_order_credit_reason_check CHECK (length(credit_reason) <= 500),
  confirmed_at        timestamptz,
  confirmed_by        bigint REFERENCES app_user,
  status_reason       text CONSTRAINT sales_order_status_reason_check CHECK (length(status_reason) <= 500),
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT sales_order_numbered CHECK ((number IS NULL) = (document_number_id IS NULL) AND (status NOT IN ('confirmed', 'held', 'closed') OR number IS NOT NULL) AND (status <> 'draft' OR number IS NULL)),
  CONSTRAINT sales_order_confirmed CHECK ((number IS NULL) = (confirmed_at IS NULL) AND (confirmed_at IS NULL) = (confirmed_by IS NULL)),
  CONSTRAINT sales_order_reasoned CHECK (status NOT IN ('held', 'closed', 'cancelled') OR btrim(coalesce(status_reason, '')) <> ''),
  CONSTRAINT sales_order_advance_release CHECK ((advance_released_by IS NULL) = (btrim(coalesce(advance_release_reason, '')) = '')),
  CONSTRAINT sales_order_credit CHECK ((credit_approved_by IS NULL) = (credit_approved_upto IS NULL) AND (credit_approved_by IS NULL OR btrim(coalesce(credit_reason, '')) <> ''))
);
-- E14: one quotation becomes one order. A cancelled order frees it.
CREATE UNIQUE INDEX sales_order_quotation_uq ON sales_order (quotation_id) WHERE quotation_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX sales_order_customer_ix ON sales_order (customer_id, id DESC);
CREATE INDEX sales_order_site_ix ON sales_order (site_id) WHERE status IN ('confirmed', 'held');
CREATE INDEX sales_order_status_ix ON sales_order (status, id DESC);

-- The columns of a quotation line (with its checks), so that one function works out both. One make only: the chosen one.
CREATE TABLE sales_order_line (LIKE quotation_line INCLUDING DEFAULTS INCLUDING IDENTITY INCLUDING CONSTRAINTS);
ALTER TABLE sales_order_line DROP COLUMN options;
ALTER TABLE sales_order_line RENAME COLUMN quotation_id TO order_id;
ALTER TABLE sales_order_line
  ADD COLUMN picked_product_id bigint REFERENCES product,       -- S02: "cut from", when the exact size is not in Products
  ADD COLUMN delivery_date date,                                -- a line may have its own (S05)
  ADD PRIMARY KEY (id),
  ADD CONSTRAINT sales_order_line_uq UNIQUE (order_id, line_no) DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT sales_order_line_order_fk FOREIGN KEY (order_id) REFERENCES sales_order,
  ADD CONSTRAINT sales_order_line_grade_fk FOREIGN KEY (grade_id) REFERENCES grade,
  ADD CONSTRAINT sales_order_line_shape_fk FOREIGN KEY (shape_code) REFERENCES shape,
  ADD CONSTRAINT sales_order_line_product_fk FOREIGN KEY (product_id) REFERENCES product,
  ADD CONSTRAINT sales_order_line_process_fk FOREIGN KEY (mg_process_id) REFERENCES mg_process,
  ADD CONSTRAINT sales_order_line_rfq_fk FOREIGN KEY (rfq_line_id) REFERENCES rfq_line;

-- S12: each earlier version as it was, with the reason. Never changed, never removed.
CREATE TABLE sales_order_revision (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    bigint NOT NULL REFERENCES sales_order,
  revision    smallint NOT NULL,
  snapshot    jsonb NOT NULL,
  reason      text NOT NULL CONSTRAINT sales_order_revision_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  created_by  bigint REFERENCES app_user,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_order_revision_uq UNIQUE (order_id, revision)
);

-- N10: a bar or piece kept for an order line. Released with a reason; nobody else can pick it meanwhile.
CREATE TABLE stock_reservation (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  piece_id       bigint NOT NULL REFERENCES stock_piece,
  order_line_id  bigint NOT NULL REFERENCES sales_order_line,
  kept_by        bigint REFERENCES app_user,
  kept_at        timestamptz NOT NULL DEFAULT now(),
  released_by    bigint REFERENCES app_user,
  released_at    timestamptz,
  release_reason text CONSTRAINT stock_reservation_reason_check CHECK (length(release_reason) <= 500),
  CONSTRAINT stock_reservation_released CHECK ((released_at IS NULL) = (btrim(coalesce(release_reason, '')) = ''))
);
CREATE UNIQUE INDEX stock_reservation_piece_uq ON stock_reservation (piece_id) WHERE released_at IS NULL;
CREATE INDEX stock_reservation_line_ix ON stock_reservation (order_line_id);

-- 4a2: the draft purchase order made for a sales order from its Vendor RFQ.
CREATE TABLE sales_order_purchase (
  order_id    bigint NOT NULL REFERENCES sales_order,
  po_id       bigint NOT NULL REFERENCES purchase_order,
  vendor_id   bigint NOT NULL REFERENCES vendor,
  created_by  bigint REFERENCES app_user,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, po_id),
  CONSTRAINT sales_order_purchase_uq UNIQUE (order_id, vendor_id)
);

-- -----------------------------------------------------------------------------
-- 2. The figures: an order is worked out as a quotation is
-- -----------------------------------------------------------------------------
CREATE FUNCTION sales_order_as_quotation(o erp.sales_order) RETURNS erp.quotation LANGUAGE sql STABLE AS $$
  SELECT jsonb_populate_record(NULL::erp.quotation, jsonb_build_object('company_id', o.company_id, 'enquiry_id', (SELECT enquiry_id FROM erp.quotation WHERE id = o.quotation_id), 'customer_id', o.customer_id, 'quote_date', o.order_date, 'inter_state', o.inter_state,
           'is_export', o.is_export, 'allow_width_mm', o.allow_width_mm, 'allow_length_mm', o.allow_length_mm, 'allow_thick_mm', o.allow_thick_mm))
$$;
-- A worked-out line: the exact size in Products, else the product it is cut from (its HSN decides the GST, S07).
CREATE FUNCTION sales_order_line_fill(l erp.quotation_line, q erp.quotation, p_picked bigint) RETURNS erp.quotation_line LANGUAGE plpgsql STABLE AS $$
DECLARE p erp.product;
BEGIN
  l.options := '[]';
  l := erp.quotation_line_fill(l, q);
  IF l.product_id IS NULL AND p_picked IS NOT NULL THEN
    SELECT * INTO p FROM erp.product WHERE id = p_picked AND grade_id = l.grade_id AND is_active;
    l.product_id := p.id;
    IF p.id IS NOT NULL AND NOT q.is_export THEN l.gst_rate := coalesce(erp.gst_rate_on(p.hsn_id, q.quote_date), l.gst_rate); END IF;
  END IF;
  RETURN l;
END $$;
-- S02, S03: what stops the line from being confirmed.
CREATE FUNCTION sales_order_line_problem(l erp.quotation_line, q erp.quotation) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(erp.quotation_line_problem(l, q), CASE WHEN l.product_id IS NULL THEN
    jsonb_build_object('field', 'pickedProductId', 'message', 'This size is not in Products: choose the product it is cut from, or add the size to Products.') END)
$$;
CREATE FUNCTION sales_order_lines_of(p_order bigint) RETURNS erp.quotation_line[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(jsonb_populate_record(NULL::erp.quotation_line, to_jsonb(l) || '{"options": []}') ORDER BY l.line_no), '{}') FROM erp.sales_order_line l WHERE l.order_id = p_order
$$;
CREATE FUNCTION sales_order_total(p_order bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT (erp.quotation_totals(erp.sales_order_lines_of(o.id), o.inter_state)).grand_total FROM erp.sales_order o WHERE o.id = p_order
$$;

-- -----------------------------------------------------------------------------
-- 3. Credit (H01–H03, C08, C09), advance (S09) and dispatch (S14): replaced as the later steps arrive
-- -----------------------------------------------------------------------------
-- Pieces, kg or metres of a line that have gone out. 4c counts the challans here.
CREATE FUNCTION sales_order_dispatched(p_line bigint) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0::numeric WHERE p_line IS NOT NULL $$;
-- What the customer has paid in advance against the order. 4d counts the receipts here.
CREATE FUNCTION sales_order_advance_received(p_order bigint) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0.00 WHERE p_order IS NOT NULL $$;
-- The order's value that is still to go out.
CREATE FUNCTION sales_order_open_value(p_order bigint) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT erp.sales_order_total(p_order) $$;
-- H01: what the plant owes or will owe. One row per part, so the screen can show how the figure is made.
CREATE FUNCTION site_exposure(p_site bigint, p_except_order bigint DEFAULT NULL, OUT invoices numeric, OUT challans numeric, OUT orders numeric, OUT total numeric) LANGUAGE sql STABLE AS $$
  SELECT 0.00, 0.00, o.v, o.v FROM (SELECT coalesce(sum(erp.sales_order_open_value(x.id)), 0.00) AS v FROM erp.sales_order x
   WHERE x.site_id = p_site AND x.status IN ('confirmed', 'held') AND x.id IS DISTINCT FROM p_except_order) o
$$;
-- What credit says about an order: NULL means it may go on.
CREATE FUNCTION sales_order_credit(p_order bigint, OUT exposure numeric, OUT credit_limit numeric, OUT over boolean, OUT problem text) LANGUAGE plpgsql STABLE AS $$
DECLARE o erp.sales_order; c erp.customer; s erp.customer_site;
BEGIN
  SELECT * INTO o FROM erp.sales_order WHERE id = p_order;
  SELECT * INTO c FROM erp.customer WHERE id = o.customer_id;
  SELECT * INTO s FROM erp.customer_site WHERE id = o.site_id;
  exposure := (erp.site_exposure(o.site_id, o.id)).total + coalesce(erp.sales_order_open_value(o.id), 0);
  credit_limit := s.credit_limit;
  over := NOT coalesce(s.no_limit, false) AND exposure > coalesce(s.credit_limit, CASE WHEN s.credit_basis = 'advance' THEN exposure ELSE 0 END);
  IF c.credit_hold THEN
    problem := format('%s is on credit hold (%s): an Owner or the Accounts head releases it (C08).', c.legal_name, c.credit_hold_reason);
  ELSIF s.id IS NOT NULL AND s.credit_basis = 'credit' AND s.credit_limit IS NULL AND NOT s.no_limit THEN
    problem := format('Plant %s has no credit limit yet: set one on the customer before the first order (C09).', s.plant_name);
  ELSIF over AND coalesce(o.credit_approved_upto, 0) < exposure THEN
    problem := format('Over the credit limit: this order brings plant %s to ₹%s, the limit is ₹%s. Ask an Owner or the Accounts head to allow it (H01).', s.plant_name, exposure, credit_limit);
  END IF;
END $$;
CREATE FUNCTION sales_order_advance(p_order bigint, OUT due numeric, OUT received numeric, OUT waiting boolean) LANGUAGE sql STABLE AS $$
  SELECT d.due, r.r, d.due > r.r AND o.advance_released_by IS NULL FROM erp.sales_order o
   CROSS JOIN LATERAL (SELECT round(erp.sales_order_total(o.id) * o.advance_pct / 100, 2) AS due) d CROSS JOIN LATERAL (SELECT erp.sales_order_advance_received(o.id) AS r) r WHERE o.id = p_order
$$;

-- Everything that stops a confirmation, in plain words (S02, S03, S10). Credit is checked beside it.
CREATE FUNCTION sales_order_problems(p_order bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE o erp.sales_order; c erp.customer; s erp.customer_site; q erp.quotation; out_ text[] := '{}';
BEGIN
  SELECT * INTO o FROM erp.sales_order WHERE id = p_order;
  SELECT * INTO c FROM erp.customer WHERE id = o.customer_id;
  SELECT * INTO s FROM erp.customer_site WHERE id = o.site_id;
  IF c.status <> 'active' THEN out_ := out_ || format('Customer %s is %s.', c.legal_name, c.status); END IF;
  IF s.id IS NULL THEN out_ := out_ || 'Choose the customer''s plant (S02).'::text;
  ELSIF NOT s.is_active THEN out_ := out_ || format('Plant %s is not active.', s.plant_name); END IF;
  IF o.bill_address_id IS NULL THEN out_ := out_ || 'Choose the billing address (C12).'::text; END IF;
  IF o.ship_address_id IS NULL THEN out_ := out_ || 'Choose the delivery address (C12).'::text; END IF;
  IF NOT (btrim(coalesce(o.po_no, '')) <> '' AND o.po_date IS NOT NULL) AND btrim(coalesce(o.verbal_by, '')) = '' THEN
    out_ := out_ || 'Enter the customer''s PO number and date, or who gave the order by word (S02).'::text;
  END IF;
  IF o.freight_terms IS NULL THEN out_ := out_ || 'Choose the freight terms (S10).'::text; END IF;
  IF s.credit_basis = 'advance' AND o.advance_pct = 0 THEN out_ := out_ || format('Plant %s buys against advance: enter the advance in %% (S09).', s.plant_name); END IF;
  IF o.delivery_date < o.order_date THEN out_ := out_ || 'The delivery date is before the order date (S05).'::text; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.sales_order_line WHERE order_id = o.id) THEN out_ := out_ || 'Add at least one line (S02).'::text; END IF;
  q := erp.sales_order_as_quotation(o);
  RETURN out_ || coalesce((SELECT array_agg(format('Line %s: %s', l.line_no, p.j->>'message') ORDER BY l.line_no)
                             FROM unnest(erp.sales_order_lines_of(o.id)) l CROSS JOIN LATERAL (SELECT erp.sales_order_line_problem(l, q) AS j) p WHERE p.j IS NOT NULL), '{}');
END $$;

-- The order as the screens, the print and a kept version read it. No cost, no margin, no internal note.
CREATE FUNCTION address_text(p bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT a.line1 || coalesce(', ' || a.line2, '') || ', ' || a.city || coalesce(' ' || a.pincode, '') || coalesce(', ' || s.name, '') FROM erp.address a LEFT JOIN erp.gst_state s ON s.code = a.state_code WHERE a.id = p
$$;
CREATE FUNCTION sales_order_document(p_order bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'number', o.number, 'revision', o.revision, 'status', o.status, 'orderDate', to_char(o.order_date, 'YYYY-MM-DD'), 'deliveryDate', to_char(o.delivery_date, 'YYYY-MM-DD'),
       'poNo', o.po_no, 'poDate', to_char(o.po_date, 'YYYY-MM-DD'), 'verbalBy', o.verbal_by, 'freightTerms', o.freight_terms, 'paymentTerms', o.payment_terms, 'otherTerms', o.other_terms,
       'advancePct', trim_scale(o.advance_pct)::text, 'interState', o.inter_state, 'isExport', o.is_export, 'salesperson', u.full_name),
    'company', (SELECT jsonb_build_object('name', c.name, 'gstin', c.gstin, 'state', s.name) FROM erp.company c JOIN erp.gst_state s ON s.code = c.state_code WHERE c.id = o.company_id),
    'party', jsonb_build_object('name', c.legal_name, 'code', c.code, 'gstin', c.gstin, 'state', gs.name, 'plant', cs.plant_name, 'address', erp.address_text(o.bill_address_id), 'shipTo', erp.address_text(o.ship_address_id)),
    'lines', (SELECT coalesce(jsonb_agg(erp.quotation_line_json(jsonb_populate_record(NULL::erp.quotation_line, to_jsonb(l) || '{"options": []}')) || jsonb_build_object('pickedProductId', l.picked_product_id, 'deliveryDate', to_char(l.delivery_date, 'YYYY-MM-DD'),
                 'product', p.code, 'dispatched', trim_scale(erp.sales_order_dispatched(l.id))::text) ORDER BY l.line_no), '[]') FROM erp.sales_order_line l LEFT JOIN erp.product p ON p.id = l.product_id WHERE l.order_id = o.id),
    'totals', erp.quotation_totals_json(erp.sales_order_lines_of(o.id), o.inter_state))
    FROM erp.sales_order o JOIN erp.app_user u ON u.id = o.salesperson_id JOIN erp.customer c ON c.id = o.customer_id JOIN erp.gst_state gs ON gs.code = c.state_code LEFT JOIN erp.customer_site cs ON cs.id = o.site_id WHERE o.id = p_order
$$;

-- E13, S11: the confidential words in what the customer would read. They are taken out; nobody prints them.
CREATE FUNCTION sales_order_confidential(p_order bigint) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(w ORDER BY w), '{}') FROM erp.sales_order o JOIN erp.sales_settings st ON st.company_id = o.company_id CROSS JOIN LATERAL unnest(st.confidential_words) w
   CROSS JOIN LATERAL (SELECT concat_ws(' | ', o.payment_terms, o.other_terms, (SELECT string_agg(concat_ws(' | ', l.make, l.note), ' | ') FROM erp.sales_order_line l WHERE l.order_id = o.id)) AS t) x
   WHERE o.id = p_order AND btrim(w) <> '' AND x.t ~* ('(^|[^[:alnum:]])' || regexp_replace(btrim(w), '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || '([^[:alnum:]]|$)')
$$;

-- -----------------------------------------------------------------------------
-- 4. Guards
-- -----------------------------------------------------------------------------
CREATE FUNCTION actor_is_owner() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT erp.actor_id() IS NULL OR EXISTS (SELECT 1 FROM erp.user_role ur JOIN erp.role r ON r.id = ur.role_id WHERE ur.user_id = erp.actor_id() AND r.is_owner)
$$;
-- S12: an amendment keeps the earlier version first, in the same step (the same transaction).
CREATE FUNCTION sales_order_amending(p_order bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM erp.sales_order_revision WHERE order_id = p_order AND created_at = now())
$$;
CREATE FUNCTION sales_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a bigint := erp.actor_id(); probs text[]; cr text; st char(2); home char(2); q erp.quotation;
  steps text[] := ARRAY['status', 'number', 'document_number_id', 'confirmed_at', 'confirmed_by', 'delivery_date', 'status_reason', 'revision', 'row_version', 'credit_asked_by', 'credit_asked_at',
                        'credit_approved_by', 'credit_approved_upto', 'credit_reason', 'advance_released_by', 'advance_release_reason'];
BEGIN
  IF NOT (a IS NULL OR erp.user_may(a, 'sales.order.create') OR (TG_OP = 'UPDATE' AND erp.user_may(a, 'customer.credit.override') AND (to_jsonb(NEW) - steps) = (to_jsonb(OLD) - steps) AND NEW.status = OLD.status)) THEN
    PERFORM erp.require_actor('sales.order.create', 'make or change a sales order');
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 0 THEN RAISE EXCEPTION 'An order starts as a draft (S02)' USING ERRCODE = 'restrict_violation'; END IF;
    IF a IS NOT NULL AND NEW.created_by <> a THEN RAISE EXCEPTION 'An order is made under your own name' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.credit_approved_by IS NOT NULL OR NEW.advance_released_by IS NOT NULL THEN RAISE EXCEPTION 'An order is allowed after it is made, not before (H01)' USING ERRCODE = 'restrict_violation'; END IF;
  ELSE
    IF (NEW.company_id, NEW.created_by, NEW.created_at, NEW.source, NEW.quotation_id, NEW.repeat_of) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at, OLD.source, OLD.quotation_id, OLD.repeat_of) THEN
      RAISE EXCEPTION 'Where an order came from never changes' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.number IS NOT NULL AND (NEW.number, NEW.document_number_id, NEW.confirmed_at, NEW.confirmed_by) IS DISTINCT FROM (OLD.number, OLD.document_number_id, OLD.confirmed_at, OLD.confirmed_by) THEN
      RAISE EXCEPTION 'An order keeps its number (S04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status IN ('closed', 'cancelled') THEN RAISE EXCEPTION 'This order is %: it is not reopened; repeat it as a new order (S15)', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
    IF OLD.status <> 'draft' AND (to_jsonb(NEW) - (array_remove(steps, 'delivery_date'))) IS DISTINCT FROM (to_jsonb(OLD) - (array_remove(steps, 'delivery_date'))) AND NOT erp.sales_order_amending(OLD.id) THEN
      RAISE EXCEPTION 'A confirmed order changes only by an amendment, with a reason (S12)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.revision IS DISTINCT FROM OLD.revision AND NOT (OLD.status = 'confirmed' AND NEW.status = 'confirmed' AND NEW.revision = OLD.revision + 1 AND erp.sales_order_amending(OLD.id)) THEN
      RAISE EXCEPTION 'An amendment keeps the earlier version first (S12)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status <> OLD.status AND (to_jsonb(NEW) - steps) IS DISTINCT FROM (to_jsonb(OLD) - steps) THEN
      RAISE EXCEPTION 'An order is saved first, then confirmed: never both at once (S02)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT ((OLD.status = 'draft' AND NEW.status IN ('confirmed', 'cancelled')) OR (OLD.status = 'confirmed' AND NEW.status IN ('held', 'closed', 'cancelled')) OR (OLD.status = 'held' AND NEW.status IN ('confirmed', 'cancelled'))) THEN
        RAISE EXCEPTION 'A % order cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'cancelled' AND OLD.status <> 'draft' AND NOT erp.actor_is_owner() THEN RAISE EXCEPTION 'Only an Owner cancels a confirmed order (S13)' USING ERRCODE = 'insufficient_privilege'; END IF;
      IF NEW.status = 'cancelled' AND EXISTS (SELECT 1 FROM erp.sales_order_line WHERE order_id = OLD.id AND erp.sales_order_dispatched(id) > 0) THEN
        RAISE EXCEPTION 'Something of this order has gone out: short-close it instead (S14)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'closed' AND NOT EXISTS (SELECT 1 FROM erp.sales_order_line WHERE order_id = OLD.id AND erp.sales_order_dispatched(id) > 0) THEN
        RAISE EXCEPTION 'Nothing has gone out yet: this is a cancellation, which only an Owner does (S14)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'confirmed' AND OLD.status = 'draft' THEN
        probs := erp.sales_order_problems(NEW.id);
        IF cardinality(probs) > 0 THEN RAISE EXCEPTION '%', array_to_string(probs, ' ') USING ERRCODE = 'restrict_violation'; END IF;
      END IF;
      IF NEW.status = 'confirmed' THEN                                     -- confirming, and releasing a hold: the credit of today (H03)
        -- One confirmation per plant at a time, so two orders together never pass a limit that only one fits under.
        PERFORM pg_advisory_xact_lock(hashtextextended('erp.credit.' || NEW.site_id, 0));
        cr := (erp.sales_order_credit(NEW.id)).problem;
        IF cr IS NOT NULL THEN RAISE EXCEPTION '%', cr USING ERRCODE = 'restrict_violation'; END IF;
        IF OLD.status = 'draft' THEN NEW.delivery_date := coalesce(NEW.delivery_date, erp.add_working_days(erp.today_ist(), 3)); END IF;   -- S05
      END IF;
    END IF;
    IF NEW.credit_approved_by IS NOT NULL AND (NEW.credit_approved_by, NEW.credit_approved_upto) IS DISTINCT FROM (OLD.credit_approved_by, OLD.credit_approved_upto) THEN
      PERFORM erp.require_actor('customer.credit.override', 'let an order go over the credit limit');
      IF a IS NOT NULL AND NEW.credit_approved_by <> a THEN RAISE EXCEPTION 'Credit is allowed under your own name (H05)' USING ERRCODE = 'restrict_violation'; END IF;
    END IF;
    IF NEW.advance_released_by IS DISTINCT FROM OLD.advance_released_by AND NOT erp.actor_is_owner() THEN
      RAISE EXCEPTION 'Only an Owner lets an order go without its advance (S09)' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF NEW.site_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.customer_site WHERE id = NEW.site_id AND customer_id = NEW.customer_id) THEN
    RAISE EXCEPTION 'The plant belongs to another customer (S02)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM erp.address x WHERE x.id IN (NEW.bill_address_id, NEW.ship_address_id) AND x.customer_site_id IS DISTINCT FROM NEW.site_id) THEN
    RAISE EXCEPTION 'The address belongs to another plant (C12)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.quotation_id IS NOT NULL THEN                -- E14: accepted, even when expired
    SELECT * INTO q FROM erp.quotation WHERE id = NEW.quotation_id;
    IF q.status <> 'accepted' THEN RAISE EXCEPTION 'Only an accepted quotation becomes an order (E14)' USING ERRCODE = 'restrict_violation'; END IF;
    IF coalesce(q.customer_id, (SELECT customer_id FROM erp.prospect WHERE id = q.prospect_id)) IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'The quotation is for another customer. A prospect is first made a customer (C04, E02)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  SELECT coalesce((SELECT ad.state_code FROM erp.address ad WHERE ad.id = NEW.ship_address_id), c.state_code), c.is_overseas INTO st, NEW.is_export FROM erp.customer c WHERE c.id = NEW.customer_id;
  SELECT state_code INTO home FROM erp.company WHERE id = NEW.company_id;
  NEW.inter_state := st <> home;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_order_guard BEFORE INSERT OR UPDATE ON sales_order FOR EACH ROW EXECUTE FUNCTION sales_order_guard();
CREATE TRIGGER sales_order_no_delete BEFORE DELETE ON sales_order FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_sales_order_row_version BEFORE UPDATE ON sales_order FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION sales_order_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o erp.sales_order; l erp.quotation_line;
BEGIN
  PERFORM erp.require_actor('sales.order.create', 'change a sales order');
  SELECT * INTO o FROM erp.sales_order WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END;
  IF NOT (o.status = 'draft' OR (o.status = 'confirmed' AND erp.sales_order_amending(o.id))) THEN
    RAISE EXCEPTION 'The lines of a % order change only by an amendment, with a reason (S12)', o.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF erp.sales_order_dispatched(OLD.id) > 0 THEN RAISE EXCEPTION 'Line % has gone out in part: it stays on the order (S12)', OLD.line_no USING ERRCODE = 'restrict_violation'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.order_id <> OLD.order_id THEN RAISE EXCEPTION 'A line stays on its order' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.quantity < erp.sales_order_dispatched(OLD.id) OR (erp.sales_order_dispatched(OLD.id) > 0 AND (NEW.grade_id, NEW.shape_code, NEW.unit) IS DISTINCT FROM (OLD.grade_id, OLD.shape_code, OLD.unit)) THEN
      RAISE EXCEPTION 'Line %: % has already gone out; the quantity cannot be less, and the grade, shape and unit stay (S12)', OLD.line_no, trim_scale(erp.sales_order_dispatched(OLD.id)) USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  l := erp.sales_order_line_fill(jsonb_populate_record(NULL::erp.quotation_line, to_jsonb(NEW) || '{"options": []}'), erp.sales_order_as_quotation(o), NEW.picked_product_id);
  RETURN jsonb_populate_record(NEW, to_jsonb(l) - 'id' - 'options' - 'quotation_id');
END $$;
CREATE TRIGGER sales_order_line_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_order_line FOR EACH ROW EXECUTE FUNCTION sales_order_line_guard();

CREATE FUNCTION sales_order_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'An earlier version of an order is never changed or removed (S12)' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('sales.order.create', 'amend an order');
  IF NOT EXISTS (SELECT 1 FROM erp.sales_order WHERE id = NEW.order_id AND status = 'confirmed' AND revision = NEW.revision) THEN
    RAISE EXCEPTION 'Only a confirmed order is amended (S12)' USING ERRCODE = 'restrict_violation';
  END IF;
  NEW.snapshot := erp.sales_order_document(NEW.order_id);
  NEW.created_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER sales_order_revision_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_order_revision FOR EACH ROW EXECUTE FUNCTION sales_order_revision_guard();

-- At the end of an amendment: the same checks as a new order, and the Owners' alert with what changed (S12).
CREATE FUNCTION sales_order_amended() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE probs text[]; cr text; was jsonb; is_ jsonb; r erp.sales_order_revision;
BEGIN
  SELECT * INTO r FROM erp.sales_order_revision WHERE order_id = NEW.id AND revision = OLD.revision;
  IF r.id IS NULL THEN RAISE EXCEPTION 'An amendment keeps the earlier version first (S12)' USING ERRCODE = 'restrict_violation'; END IF;
  probs := erp.sales_order_problems(NEW.id);
  IF cardinality(probs) > 0 THEN RAISE EXCEPTION '%', array_to_string(probs, ' ') USING ERRCODE = 'restrict_violation'; END IF;
  was := r.snapshot; is_ := erp.sales_order_document(NEW.id);
  IF (is_->'totals'->>'grandTotal')::numeric > (was->'totals'->>'grandTotal')::numeric THEN          -- a smaller order never waits for credit
    PERFORM pg_advisory_xact_lock(hashtextextended('erp.credit.' || NEW.site_id, 0));
    cr := (erp.sales_order_credit(NEW.id)).problem;
    IF cr IS NOT NULL THEN RAISE EXCEPTION '%', cr USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message) VALUES ('order_amended', 'sales_order', NEW.id,
    format('Order %s of %s was amended (%s): total ₹%s → ₹%s, %s → %s lines, delivery %s → %s.', NEW.number, is_->'party'->>'name', r.reason, was->'totals'->>'grandTotal', is_->'totals'->>'grandTotal',
           jsonb_array_length(was->'lines'), jsonb_array_length(is_->'lines'), was->'order'->>'deliveryDate', is_->'order'->>'deliveryDate'));
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sales_order_amended AFTER UPDATE OF revision ON sales_order DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.revision IS DISTINCT FROM OLD.revision) EXECUTE FUNCTION sales_order_amended();

-- H04: below the margin limit nobody waits; the Owners hear. A finished order frees the bars kept for it (N10).
CREATE FUNCTION sales_order_after_step() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE low text;
BEGIN
  IF NEW.status = OLD.status THEN RETURN NULL; END IF;
  IF NEW.status = 'confirmed' AND OLD.status = 'draft' THEN
    SELECT string_agg(format('line %s: %s', m.line_no, CASE WHEN m.margin_pct IS NULL THEN 'no cost' ELSE m.margin_pct || ' % (cost from ' || erp.cost_source_words(m.cost_source) || ')' END), '; ' ORDER BY m.line_no)
      INTO low FROM erp.quotation_margins(erp.sales_order_lines_of(NEW.id), NEW.company_id) m WHERE m.low;
    IF low IS NOT NULL THEN
      INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
      VALUES ('low_margin', 'sales_order', NEW.id, format('Order %s of %s was confirmed with a low margin — %s.', NEW.number, (SELECT legal_name FROM erp.customer WHERE id = NEW.customer_id), left(low, 1500)));
    END IF;
  ELSIF NEW.status IN ('closed', 'cancelled') THEN
    UPDATE erp.stock_reservation r SET released_at = now(), released_by = erp.actor_id(), release_reason = format('Order %s', NEW.status)
      FROM erp.sales_order_line l WHERE l.id = r.order_line_id AND l.order_id = NEW.id AND r.released_at IS NULL;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER sales_order_after_step AFTER UPDATE OF status ON sales_order FOR EACH ROW EXECUTE FUNCTION sales_order_after_step();

-- N10: who may keep a bar, and for what.
CREATE FUNCTION stock_reservation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id(); o erp.sales_order; l erp.sales_order_line; sp erp.stock_piece;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A kept bar is released with a reason, never removed (N10)' USING ERRCODE = 'restrict_violation'; END IF;
  IF a IS NOT NULL AND NOT erp.user_may(a, 'stock.cut') THEN PERFORM erp.require_actor('sales.order.create', 'keep or release a bar'); END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.released_at IS NOT NULL OR (to_jsonb(NEW) - ARRAY['released_at', 'released_by', 'release_reason']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['released_at', 'released_by', 'release_reason']) THEN
      RAISE EXCEPTION 'A kept bar is only released, once (N10)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO l FROM erp.sales_order_line WHERE id = NEW.order_line_id;
  SELECT * INTO o FROM erp.sales_order WHERE id = l.order_id;
  SELECT * INTO sp FROM erp.stock_piece WHERE id = NEW.piece_id;
  IF o.status <> 'confirmed' THEN RAISE EXCEPTION 'Bars are kept for a confirmed order (N10)' USING ERRCODE = 'restrict_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.stock_balance b WHERE b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0) THEN
    RAISE EXCEPTION 'Only a bar in Main stock is kept for an order (N10)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.product p WHERE p.id = sp.product_id AND (p.grade_id = l.grade_id
        OR EXISTS (SELECT 1 FROM erp.grade_equivalent e WHERE e.status = 'approved' AND e.grade_a = least(p.grade_id, l.grade_id) AND e.grade_b = greatest(p.grade_id, l.grade_id)))) THEN
    RAISE EXCEPTION 'This bar is of another grade than the line, and not an approved equivalent (N10)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_reservation_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_reservation FOR EACH ROW EXECUTE FUNCTION stock_reservation_guard();

CREATE FUNCTION sales_order_purchase_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'The purchase order of a sales order stays linked to it' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('purchase.order.create', 'make a purchase order for a sales order');
  RETURN NEW;
END $$;
CREATE TRIGGER sales_order_purchase_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_order_purchase FOR EACH ROW EXECUTE FUNCTION sales_order_purchase_guard();

-- -----------------------------------------------------------------------------
-- 5. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('sales_order');
SELECT erp.enable_audit('sales_order_line');
SELECT erp.enable_audit('sales_order_revision', ARRAY['snapshot']);
SELECT erp.enable_audit('stock_reservation');

GRANT SELECT, INSERT, UPDATE ON sales_order, stock_reservation TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sales_order_line TO erp_app;
GRANT SELECT, INSERT ON sales_order_revision, sales_order_purchase TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE sales_order_id_seq, sales_order_line_id_seq, sales_order_revision_id_seq, stock_reservation_id_seq TO erp_app;
