-- =============================================================================
-- 030 — Delivery challan, sales invoice and credit notes (Phase 4b)
--
-- Rules: docs/blueprint/Sales.md L01–L19, I01–I24, K01–K05, K07, H01, H03, S09, S13, S14; Masters C10, G02, G13.
-- Links: a challan line is a real stock piece (a cut piece or a whole bar, 029) sent against a confirmed order line
-- (028); posting the challan takes the shared number (L05), takes the pieces out of stock and makes the draft invoice
-- with the same number (I01, I05); the posted invoice is what is owed (I19) and what credit notes reduce (K03).
-- Changes to merged functions (028): site_exposure (H01) and sales_order_dispatched (S14) now count challans and invoices.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 0. What this step and the later ones share
-- -----------------------------------------------------------------------------
-- A step that only its own function may take marks the document first.
CREATE FUNCTION sales_marked(p_setting text, p_id bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('erp.' || p_setting, true), '') = p_id::text
$$;
-- I14: the GST follows the state the goods are delivered in.
CREATE FUNCTION sales_inter_state(p_site bigint, p_delivery bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT a.state_code FROM erp.address a WHERE a.id = p_delivery), c.state_code) IS DISTINCT FROM co.state_code
    FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id CROSS JOIN LATERAL (SELECT state_code FROM erp.company ORDER BY id LIMIT 1) co
   WHERE s.id = p_site
$$;
-- L03: "one challan per PO" is set once per customer; U03: so are its own grace days, if it has any.
CREATE TABLE customer_dispatch_rule (
  customer_id         bigint PRIMARY KEY REFERENCES customer,
  one_challan_per_po  boolean NOT NULL DEFAULT false,
  grace_days          smallint CONSTRAINT customer_dispatch_rule_grace_check CHECK (grace_days BETWEEN 0 AND 60),   -- U03: empty = the default of the money settings
  updated_by          bigint REFERENCES app_user,
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION customer_dispatch_rule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.grace_days IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.grace_days END) THEN
    PERFORM erp.require_actor('customer.credit.override', 'change a customer''s grace days');
  ELSE
    PERFORM erp.require_actor('customer.edit', 'change how a customer''s challans are made');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_dispatch_rule_guard BEFORE INSERT OR UPDATE ON customer_dispatch_rule FOR EACH ROW EXECUTE FUNCTION customer_dispatch_rule_guard();
CREATE TRIGGER customer_dispatch_rule_no_delete BEFORE DELETE ON customer_dispatch_rule FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- -----------------------------------------------------------------------------
-- 1. Delivery challan (L01–L19)
-- -----------------------------------------------------------------------------
CREATE TABLE delivery_challan (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id           smallint NOT NULL REFERENCES company,
  number               text CONSTRAINT delivery_challan_number_key UNIQUE,         -- L05: the shared continuing number, at posting
  document_number_id   bigint REFERENCES document_number,
  kind                 text NOT NULL DEFAULT 'sale' CONSTRAINT delivery_challan_kind_check CHECK (kind IN ('sale', 'replacement', 'scrap', 'labour')),   -- L01, L16; labour: the customer's own material going back (CT13)
  customer_site_id     bigint NOT NULL REFERENCES customer_site,
  delivery_address_id  bigint REFERENCES address,                                 -- L03, L06
  challan_date         date NOT NULL,
  status               text NOT NULL DEFAULT 'draft' CONSTRAINT delivery_challan_status_check CHECK (status IN ('draft', 'ready', 'dispatched', 'delivered', 'invoiced', 'cancelled')),   -- L17
  freight_terms        text CONSTRAINT delivery_challan_freight_check CHECK (freight_terms IN ('paid', 'to_pay', 'ex_works', 'door')),   -- L08
  transporter_id       bigint REFERENCES vendor,                                  -- L07
  vehicle_no           text CONSTRAINT delivery_challan_vehicle_check CHECK (length(vehicle_no) <= 20),
  lr_no                text CONSTRAINT delivery_challan_lr_check CHECK (length(lr_no) <= 40),
  lr_date              date,
  eway_bill_no         text CONSTRAINT delivery_challan_eway_check CHECK (eway_bill_no ~ '^[0-9]{12}$'),   -- L19
  eway_consolidated_no text CONSTRAINT delivery_challan_eway_cons_check CHECK (eway_consolidated_no ~ '^[0-9]{10}$'),   -- L19: one consolidated e-way bill for the truck, when Accounts chose it
  credit_approved_by   bigint REFERENCES app_user,                                -- H01, L15
  over_send_approved_by bigint REFERENCES app_user,                               -- L04
  owner_approved_by    bigint REFERENCES app_user,                                -- L16: replacement and scrap challans
  received_note        text CONSTRAINT delivery_challan_received_check CHECK (length(received_note) <= 300),   -- L20
  status_reason        text CONSTRAINT delivery_challan_reason_check CHECK (length(status_reason) <= 300),
  created_by           bigint NOT NULL REFERENCES app_user,
  created_at           timestamptz NOT NULL DEFAULT now(),
  posted_by            bigint REFERENCES app_user,
  posted_at            timestamptz,
  row_version          bigint NOT NULL DEFAULT 1,
  CONSTRAINT delivery_challan_posted CHECK (status IN ('draft', 'cancelled') OR (number IS NOT NULL AND posted_at IS NOT NULL))
);
CREATE INDEX delivery_challan_site_ix ON delivery_challan (customer_site_id);

CREATE TABLE delivery_challan_line (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  challan_id     bigint NOT NULL REFERENCES delivery_challan,
  line_no        smallint NOT NULL CONSTRAINT delivery_challan_line_no_check CHECK (line_no > 0),
  order_line_id  bigint REFERENCES sales_order_line,                               -- L01: a sale is against an order
  piece_id       bigint NOT NULL REFERENCES stock_piece,                          -- L12: a real piece, never typed
  print_grade    text CONSTRAINT delivery_challan_line_grade_check CHECK (length(print_grade) <= 60),   -- L10, L11
  pieces         integer NOT NULL CONSTRAINT delivery_challan_line_pieces_check CHECK (pieces >= 1),
  weight_kg      numeric(14,3) NOT NULL CONSTRAINT delivery_challan_line_weight_check CHECK (weight_kg > 0),   -- L13: the scale weight
  length_mm      numeric(10,2),
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT delivery_challan_line_uq UNIQUE (challan_id, line_no) DEFERRABLE,
  CONSTRAINT delivery_challan_line_piece_uq UNIQUE (challan_id, piece_id)
);
CREATE INDEX delivery_challan_line_order_ix ON delivery_challan_line (order_line_id);
CREATE INDEX delivery_challan_line_piece_ix ON delivery_challan_line (piece_id);

-- A line's value at its order's rate, with GST: what the challan adds to the customer's credit use (H01) and the
-- e-way bill value (L19).
CREATE VIEW delivery_challan_line_calc AS
SELECT d.*, c.customer_site_id, c.status AS challan_status, c.kind AS challan_kind, ol.rate, ol.rate_basis, p.hsn_id,
       erp.po_line_amount(ol.rate_basis, CASE WHEN ol.unit IN ('pcs', 'bar') THEN 'pcs' ELSE ol.unit END,
                          CASE WHEN ol.unit IN ('pcs', 'bar') THEN d.pieces WHEN ol.unit = 'm' THEN d.pieces * coalesce(d.length_mm, 0) / 1000 ELSE d.weight_kg END,
                          d.weight_kg, d.length_mm, ol.rate) AS amount,
       erp.gst_rate_on(p.hsn_id, c.challan_date) AS gst_rate
  FROM erp.delivery_challan_line d JOIN erp.delivery_challan c ON c.id = d.challan_id JOIN erp.stock_piece sp ON sp.id = d.piece_id
  JOIN erp.product p ON p.id = sp.product_id LEFT JOIN erp.sales_order_line ol ON ol.id = d.order_line_id;

-- Scrap sold by the kg (RM06) and the customer's own material (CT13) are lines of their own kind. They are built in 042,
-- which fills in these five functions; until then a challan has none.
CREATE FUNCTION challan_extra_lines(p_challan bigint) RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 0 $$;
CREATE FUNCTION challan_extra_value(p_challan bigint) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT 0.00 $$;
CREATE FUNCTION challan_extra_problems(p_challan bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$ BEGIN RETURN '{}'; END $$;
CREATE FUNCTION challan_extra_post(p_challan bigint, p_invoice bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
CREATE FUNCTION challan_extra_cancel(p_challan bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;

CREATE FUNCTION challan_value(p_challan bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT erp.challan_extra_value(p_challan) + coalesce(sum(round(coalesce(amount, 0) * (100 + coalesce(gst_rate, 0)) / 100, 2)), 0.00) FROM erp.delivery_challan_line_calc WHERE challan_id = p_challan
$$;

-- L04: what has been sent of an order line, in kg, on challans that are not cancelled.
CREATE FUNCTION order_line_sent_kg(p_line bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(d.weight_kg), 0.000) FROM erp.delivery_challan_line d JOIN erp.delivery_challan c ON c.id = d.challan_id
   WHERE d.order_line_id = p_line AND c.kind = 'sale' AND c.status NOT IN ('draft', 'cancelled')
$$;

-- -----------------------------------------------------------------------------
-- 2. Sales invoice (I01–I24)
-- -----------------------------------------------------------------------------
CREATE TABLE sales_invoice (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id           smallint NOT NULL REFERENCES company,
  challan_id           bigint NOT NULL CONSTRAINT sales_invoice_challan_key UNIQUE REFERENCES delivery_challan,   -- I01, I03: one challan, one invoice
  number               text NOT NULL CONSTRAINT sales_invoice_number_key UNIQUE,  -- I05: the challan's number
  document_number_id   bigint REFERENCES document_number,
  invoice_date         date NOT NULL,                                             -- I06
  due_date             date,                                                      -- I17: frozen at posting
  status               text NOT NULL DEFAULT 'draft' CONSTRAINT sales_invoice_status_check CHECK (status IN ('draft', 'submitted', 'posted', 'cancelled')),   -- I20
  customer_site_id     bigint NOT NULL REFERENCES customer_site,
  billing_address_id   bigint REFERENCES address,
  delivery_address_id  bigint REFERENCES address,
  inter_state          boolean NOT NULL,                                          -- I14: from where the goods are delivered
  note                 text CONSTRAINT sales_invoice_note_check CHECK (length(note) <= 300),
  return_note          text CONSTRAINT sales_invoice_return_check CHECK (length(return_note) <= 300),
  status_reason        text CONSTRAINT sales_invoice_reason_check CHECK (length(status_reason) <= 300),
  created_by           bigint REFERENCES app_user,
  submitted_by         bigint REFERENCES app_user,
  posted_by            bigint REFERENCES app_user,
  posted_at            timestamptz,
  row_version          bigint NOT NULL DEFAULT 1,
  CONSTRAINT sales_invoice_posted CHECK ((status IN ('posted', 'cancelled')) OR posted_at IS NULL)
);
CREATE INDEX sales_invoice_site_ix ON sales_invoice (customer_site_id);

CREATE TABLE sales_invoice_line (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id       bigint NOT NULL REFERENCES sales_invoice,
  line_no          smallint NOT NULL,
  challan_line_id  bigint REFERENCES delivery_challan_line,
  description      text NOT NULL CONSTRAINT sales_invoice_line_desc_check CHECK (btrim(description) <> '' AND length(description) <= 200),
  hsn_id           bigint NOT NULL REFERENCES hsn_code,                           -- I13: the product's
  unit             text NOT NULL CONSTRAINT sales_invoice_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm', 'nos')),
  quantity         numeric(14,3) NOT NULL CONSTRAINT sales_invoice_line_qty_check CHECK (quantity > 0),
  length_mm        numeric(10,2),
  challan_kg       numeric(14,3),                                                 -- I08: where the billed weight starts
  weight_kg        numeric(14,3) CONSTRAINT sales_invoice_line_weight_check CHECK (weight_kg > 0),
  weight_reason    text CONSTRAINT sales_invoice_line_wreason_check CHECK (length(weight_reason) <= 200),
  rate_basis       text NOT NULL CONSTRAINT sales_invoice_line_basis_check CHECK (rate_basis IN ('per_kg', 'per_piece', 'per_bar', 'per_metre', 'per_service')),
  order_rate       numeric(14,2),                                                 -- I07
  rate             numeric(14,2) NOT NULL CONSTRAINT sales_invoice_line_rate_check CHECK (rate > 0),
  rate_reason      text CONSTRAINT sales_invoice_line_rreason_check CHECK (length(rate_reason) <= 200),
  row_version      bigint NOT NULL DEFAULT 1,
  CONSTRAINT sales_invoice_line_uq UNIQUE (invoice_id, line_no) DEFERRABLE,
  CONSTRAINT sales_invoice_line_rate_reason CHECK (order_rate IS NULL OR rate = order_rate OR btrim(coalesce(rate_reason, '')) <> ''),
  CONSTRAINT sales_invoice_line_weight_reason CHECK (challan_kg IS NULL OR weight_kg IS NULL OR weight_kg = challan_kg OR btrim(coalesce(weight_reason, '')) <> '')
);

CREATE TABLE sales_invoice_charge (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id  bigint NOT NULL REFERENCES sales_invoice,
  charge_id   bigint NOT NULL REFERENCES charge,                                  -- I09: taxed at its SAC
  amount      numeric(14,2) NOT NULL CONSTRAINT sales_invoice_charge_amount_check CHECK (amount > 0),
  note        text CONSTRAINT sales_invoice_charge_note_check CHECK (length(note) <= 200),
  row_version bigint NOT NULL DEFAULT 1
);

CREATE VIEW sales_invoice_line_calc AS
SELECT l.*, i.inter_state, i.invoice_date, erp.gst_rate_on(l.hsn_id, i.invoice_date) AS gst_rate, a.amount, t.cgst, t.sgst, t.igst
  FROM erp.sales_invoice_line l JOIN erp.sales_invoice i ON i.id = l.invoice_id
 CROSS JOIN LATERAL (SELECT erp.po_line_amount(l.rate_basis, CASE l.unit WHEN 'nos' THEN 'pcs' WHEN 'bar' THEN 'pcs' ELSE l.unit END, l.quantity, l.weight_kg, l.length_mm, l.rate) AS amount) a
 CROSS JOIN LATERAL erp.gst_split(a.amount, erp.gst_rate_on(l.hsn_id, i.invoice_date), i.inter_state) t;

CREATE VIEW sales_invoice_charge_calc AS
SELECT c.*, ch.name AS charge_name, erp.gst_rate_on(ch.sac_id, i.invoice_date) AS gst_rate, t.cgst, t.sgst, t.igst
  FROM erp.sales_invoice_charge c JOIN erp.sales_invoice i ON i.id = c.invoice_id JOIN erp.charge ch ON ch.id = c.charge_id
 CROSS JOIN LATERAL erp.gst_split(c.amount, erp.gst_rate_on(ch.sac_id, i.invoice_date), i.inter_state) t;

-- I12, G13: one calculation of the totals, round-off at most ₹1.
CREATE FUNCTION invoice_totals(p_invoice bigint, OUT taxable numeric, OUT cgst numeric, OUT sgst numeric, OUT igst numeric, OUT round_off numeric, OUT grand_total numeric, OUT complete boolean)
LANGUAGE sql STABLE AS $$
  WITH x AS (SELECT amount, cgst, sgst, igst, gst_rate FROM erp.sales_invoice_line_calc WHERE invoice_id = p_invoice
             UNION ALL SELECT amount, cgst, sgst, igst, gst_rate FROM erp.sales_invoice_charge_calc WHERE invoice_id = p_invoice)
  SELECT coalesce(sum(amount), 0.00), coalesce(sum(cgst), 0.00), coalesce(sum(sgst), 0.00), coalesce(sum(igst), 0.00),
         erp.round_off(coalesce(sum(amount + cgst + sgst + igst), 0.00)), round(coalesce(sum(amount + cgst + sgst + igst), 0.00), 0),
         count(*) > 0 AND bool_and(amount IS NOT NULL AND gst_rate IS NOT NULL) FROM x
$$;

-- -----------------------------------------------------------------------------
-- 3. Sales credit notes (K01–K05, K07): from a posted invoice, GST as on it, never above its balance
-- -----------------------------------------------------------------------------
CREATE TABLE sales_credit_note (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT sales_credit_note_number_key UNIQUE,         -- CN/26-27/0001 (K04)
  document_number_id  bigint REFERENCES document_number,
  invoice_id          bigint NOT NULL REFERENCES sales_invoice,                   -- K01, K05
  kind                text NOT NULL CONSTRAINT sales_credit_note_kind_check CHECK (kind IN ('rate_difference', 'short_supply', 'return', 'other')),   -- K07
  note_date           date NOT NULL,
  reason              text NOT NULL CONSTRAINT sales_credit_note_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT sales_credit_note_status_check CHECK (status IN ('draft', 'posted', 'cancelled')),
  status_reason       text CONSTRAINT sales_credit_note_sreason_check CHECK (length(status_reason) <= 300),
  created_by          bigint NOT NULL REFERENCES app_user,
  posted_by           bigint REFERENCES app_user,
  posted_at           timestamptz,
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT sales_credit_note_posted CHECK ((status = 'posted') = (number IS NOT NULL AND posted_at IS NOT NULL))
);
CREATE TABLE sales_credit_note_line (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  note_id          bigint NOT NULL REFERENCES sales_credit_note,
  invoice_line_id  bigint NOT NULL REFERENCES sales_invoice_line,
  quantity         numeric(14,3) NOT NULL CONSTRAINT sales_credit_note_line_qty_check CHECK (quantity > 0),   -- kg for a per-kg line, else its unit
  rate             numeric(14,2) NOT NULL CONSTRAINT sales_credit_note_line_rate_check CHECK (rate > 0),        -- the difference, or the invoice rate
  row_version      bigint NOT NULL DEFAULT 1
);
CREATE VIEW sales_credit_note_line_calc AS
SELECT l.*, il.description, il.rate_basis, il.hsn_id, i.inter_state, erp.gst_rate_on(il.hsn_id, i.invoice_date) AS gst_rate, a.amount, t.cgst, t.sgst, t.igst
  FROM erp.sales_credit_note_line l JOIN erp.sales_invoice_line il ON il.id = l.invoice_line_id JOIN erp.sales_invoice i ON i.id = il.invoice_id
 CROSS JOIN LATERAL (SELECT round(l.quantity * l.rate, 2) AS amount) a
 CROSS JOIN LATERAL erp.gst_split(a.amount, erp.gst_rate_on(il.hsn_id, i.invoice_date), i.inter_state) t;

CREATE FUNCTION credit_note_totals(p_note bigint, OUT taxable numeric, OUT cgst numeric, OUT sgst numeric, OUT igst numeric, OUT round_off numeric, OUT grand_total numeric) LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(amount), 0.00), coalesce(sum(cgst), 0.00), coalesce(sum(sgst), 0.00), coalesce(sum(igst), 0.00),
         erp.round_off(coalesce(sum(amount + cgst + sgst + igst), 0.00)), round(coalesce(sum(amount + cgst + sgst + igst), 0.00), 0)
    FROM erp.sales_credit_note_line_calc WHERE note_id = p_note
$$;

-- What is still owed on a posted invoice (I19): its total less its posted credit notes. Receipts join in 027.
CREATE FUNCTION invoice_balance(p_invoice bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN i.status = 'posted' THEN (erp.invoice_totals(i.id)).grand_total
              - coalesce((SELECT sum((erp.credit_note_totals(n.id)).grand_total) FROM erp.sales_credit_note n WHERE n.invoice_id = i.id AND n.status = 'posted'), 0) ELSE 0.00 END::numeric(14,2)
    FROM erp.sales_invoice i WHERE i.id = p_invoice
$$;

-- -----------------------------------------------------------------------------
-- 4. What an order has sent, and the credit check with real figures (S12, S14, H01)
-- -----------------------------------------------------------------------------
-- Pieces, kg or metres of an order line that have gone out, in the line's own unit.
CREATE OR REPLACE FUNCTION sales_order_dispatched(p_line bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(CASE l.unit WHEN 'kg' THEN d.weight_kg WHEN 'm' THEN round(d.pieces * coalesce(d.length_mm, 0) / 1000, 3) ELSE d.pieces END), 0)
    FROM erp.sales_order_line l JOIN erp.delivery_challan_line d ON d.order_line_id = l.id JOIN erp.delivery_challan c ON c.id = d.challan_id
   WHERE l.id = p_line AND c.kind = 'sale' AND c.status NOT IN ('draft', 'cancelled')
$$;
CREATE OR REPLACE FUNCTION sales_order_open_value(p_order bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN o.status IN ('closed', 'cancelled') THEN 0.00 ELSE greatest(erp.sales_order_total(o.id)
       - coalesce((SELECT sum(round(coalesce(k.amount, 0) * (100 + coalesce(k.gst_rate, 0)) / 100, 2)) FROM erp.delivery_challan_line_calc k JOIN erp.sales_order_line l ON l.id = k.order_line_id
                    WHERE l.order_id = o.id AND k.challan_kind = 'sale' AND k.challan_status NOT IN ('draft', 'cancelled')), 0), 0.00) END
    FROM erp.sales_order o WHERE o.id = p_order
$$;
-- H01: unpaid invoices + challans not yet invoiced + what open orders still have to send.
CREATE OR REPLACE FUNCTION site_exposure(p_site bigint, p_except_order bigint DEFAULT NULL, OUT invoices numeric, OUT challans numeric, OUT orders numeric, OUT total numeric) LANGUAGE sql STABLE AS $$
  SELECT x.i, x.c, x.o, x.i + x.c + x.o FROM (SELECT
    coalesce((SELECT sum(erp.invoice_balance(i.id)) FROM erp.sales_invoice i WHERE i.customer_site_id = p_site AND i.status = 'posted'), 0.00) AS i,
    coalesce((SELECT sum(erp.challan_value(c.id)) FROM erp.delivery_challan c LEFT JOIN erp.sales_invoice i ON i.challan_id = c.id
               WHERE c.customer_site_id = p_site AND c.status NOT IN ('draft', 'cancelled') AND coalesce(i.status, 'draft') <> 'posted'), 0.00) AS c,
    coalesce((SELECT sum(erp.sales_order_open_value(o.id)) FROM erp.sales_order o WHERE o.site_id = p_site AND o.status IN ('confirmed', 'held') AND o.id IS DISTINCT FROM p_except_order), 0.00) AS o) x
$$;

-- -----------------------------------------------------------------------------
-- 5. Posting a challan: every check in one place (L14), then the number, the stock and the draft invoice
-- -----------------------------------------------------------------------------
CREATE FUNCTION challan_problems(p_challan bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE c erp.delivery_challan; s erp.customer_site; cu erp.customer; out text[] := '{}'; r record; total numeric; used numeric; pct numeric; one_po boolean;
BEGIN
  SELECT * INTO c FROM erp.delivery_challan WHERE id = p_challan;
  SELECT * INTO s FROM erp.customer_site WHERE id = c.customer_site_id;
  SELECT * INTO cu FROM erp.customer WHERE id = s.customer_id;
  IF NOT erp.party_usable_for_new_document('customer', cu.id) THEN out := out || 'This customer is not active.'::text; END IF;
  IF cu.credit_hold THEN out := out || ('The customer is on credit hold: ' || coalesce(cu.credit_hold_reason, '') || ' (H03).'); END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.delivery_challan_line WHERE challan_id = p_challan) AND erp.challan_extra_lines(p_challan) = 0 THEN out := out || 'Add at least one piece (L12).'::text; END IF;
  out := out || erp.challan_extra_problems(p_challan);
  IF c.kind IN ('replacement', 'scrap') AND c.owner_approved_by IS NULL THEN out := out || 'A replacement or scrap challan needs the Owner’s approval (L16).'::text; END IF;
  FOR r IN SELECT d.line_no, sp.number, o.number AS order_no, o.status, o.site_id AS order_site_id, o.id AS order_id, (erp.sales_order_advance(o.id)).waiting AS advance_waiting,
                  erp.piece_kept_elsewhere(sp.id, d.order_line_id) AS kept,
                  erp.piece_free(sp.id) AS free, coalesce((SELECT b.pieces FROM erp.stock_balance b WHERE b.piece_id = sp.id AND b.location = 'main'), 0) AS have, d.pieces, d.order_line_id,
                  EXISTS (SELECT 1 FROM erp.products_for(ol.product_id) x WHERE x = sp.product_id) AS fits
             FROM erp.delivery_challan_line d JOIN erp.stock_piece sp ON sp.id = d.piece_id
             LEFT JOIN erp.sales_order_line ol ON ol.id = d.order_line_id LEFT JOIN erp.sales_order o ON o.id = ol.order_id
            WHERE d.challan_id = p_challan ORDER BY d.line_no LOOP
    IF c.kind = 'sale' AND r.order_line_id IS NULL THEN out := out || format('Line %s: a sale is sent against a line of a confirmed order (L01).', r.line_no); CONTINUE; END IF;
    IF r.order_line_id IS NOT NULL THEN
      IF r.status = 'held' THEN out := out || format('Line %s: order %s is on hold (S13).', r.line_no, r.order_no);
      ELSIF r.status <> 'confirmed' THEN out := out || format('Line %s: order %s is not open.', r.line_no, coalesce(r.order_no, 'draft')); END IF;
      IF r.order_site_id <> c.customer_site_id THEN out := out || format('Line %s: order %s is for another customer or plant (L03).', r.line_no, r.order_no); END IF;
      IF r.advance_waiting THEN
        out := out || format('Order %s waits for its advance, or for the Owner to release it (S09).', r.order_no);
      END IF;
      IF NOT r.fits THEN out := out || format('Line %s: bar %s is not the ordered product or an approved equivalent (L10).', r.line_no, r.number); END IF;
    END IF;
    IF c.status = 'draft' AND (NOT r.free OR r.have < r.pieces) THEN out := out || format('Line %s: piece %s is not free in Main stock (held, planned for a cut or already sent) (L14).', r.line_no, r.number); END IF;
    IF r.kept THEN out := out || format('Line %s: bar %s is kept for another order: release it there first (N10).', r.line_no, r.number); END IF;
  END LOOP;
  -- L03: "one challan per PO" for the customers who need it.
  one_po := coalesce((SELECT one_challan_per_po FROM erp.customer_dispatch_rule WHERE customer_id = cu.id), false);
  IF one_po AND (SELECT count(DISTINCT ol.order_id) FROM erp.delivery_challan_line d JOIN erp.sales_order_line ol ON ol.id = d.order_line_id WHERE d.challan_id = p_challan) > 1 THEN
    out := out || 'This customer wants one challan per PO: send each order on its own challan (L03).'::text;
  END IF;
  -- L04: more than ordered — up to the setting an alert; above it the Owner approves.
  SELECT over_send_pct INTO pct FROM erp.sales_settings WHERE company_id = c.company_id;
  IF c.over_send_approved_by IS NULL THEN
    FOR r IN SELECT ol.id, o.number, ol.line_no, ol.weight_kg AS ordered, erp.order_line_sent_kg(ol.id) + sum(d.weight_kg) FILTER (WHERE c.status = 'draft') AS sent
               FROM erp.delivery_challan_line d JOIN erp.sales_order_line ol ON ol.id = d.order_line_id JOIN erp.sales_order o ON o.id = ol.order_id
              WHERE d.challan_id = p_challan AND ol.weight_kg IS NOT NULL GROUP BY ol.id, o.number, ol.line_no, ol.weight_kg LOOP
      IF r.sent > r.ordered * (100 + pct) / 100 THEN
        out := out || format('Order %s line %s: %s kg is more than %s%% above the %s kg ordered: the Owner approves (L04).', r.number, r.line_no, r.sent, trim_scale(pct), r.ordered);
      END IF;
    END LOOP;
  END IF;
  -- H01, L15: what the plant owes or will owe. The goods of this challan are already counted in their order's open value;
  -- only what goes out above the order adds to it.
  IF c.kind = 'sale' AND c.status = 'draft' AND c.credit_approved_by IS NULL AND NOT s.no_limit AND s.credit_basis = 'credit' THEN
    IF s.credit_limit IS NULL THEN out := out || 'No credit limit is set for this customer: the Owner or the Accounts head approves the challan (C09).'::text;
    ELSE
      used := (erp.site_exposure(s.id)).total;
      total := (SELECT coalesce(sum(greatest(x.v - erp.sales_order_open_value(x.order_id), 0)), 0) FROM (
                  SELECT l.order_id, sum(round(coalesce(k.amount, 0) * (100 + coalesce(k.gst_rate, 0)) / 100, 2)) AS v
                    FROM erp.delivery_challan_line_calc k JOIN erp.sales_order_line l ON l.id = k.order_line_id WHERE k.challan_id = p_challan GROUP BY l.order_id) x);
      -- An order let through above the limit may be sent up to what was allowed (H01).
      IF used + total > greatest(s.credit_limit, coalesce((SELECT max(o.credit_approved_upto) FROM erp.delivery_challan_line d JOIN erp.sales_order_line l ON l.id = d.order_line_id
                                                             JOIN erp.sales_order o ON o.id = l.order_id WHERE d.challan_id = p_challan), 0)) THEN
        out := out || format('This plant is over its credit limit: limit ₹%s, owed and on order ₹%s. The Owner or the Accounts head approves the challan (H01).', s.credit_limit, used + total);
      END IF;
    END IF;
  END IF;
  RETURN out;
END $$;

CREATE FUNCTION challan_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE problems text[];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A challan is never deleted: cancel it with a reason (L18)' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('sales.delivery.create', 'make a challan');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL THEN RAISE EXCEPTION 'A challan starts as a draft' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.number IS NOT NULL AND NEW.number IS DISTINCT FROM OLD.number OR (NEW.customer_site_id, NEW.created_by, NEW.kind) IS DISTINCT FROM (OLD.customer_site_id, OLD.created_by, OLD.kind) THEN
    RAISE EXCEPTION 'A challan''s number, customer and kind never change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'cancelled' THEN RAISE EXCEPTION 'A cancelled challan never changes' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.credit_approved_by IS DISTINCT FROM OLD.credit_approved_by AND NEW.credit_approved_by IS NOT NULL THEN PERFORM erp.require_actor('customer.credit.override', 'approve a challan above the credit limit'); END IF;
  IF NEW.over_send_approved_by IS DISTINCT FROM OLD.over_send_approved_by AND NEW.over_send_approved_by IS NOT NULL THEN PERFORM erp.require_actor('owner', 'approve sending more than ordered'); END IF;
  IF NEW.owner_approved_by IS DISTINCT FROM OLD.owner_approved_by AND NEW.owner_approved_by IS NOT NULL THEN PERFORM erp.require_actor('owner', 'approve a replacement or scrap challan'); END IF;
  -- L07, L18: after posting only the transport details, the e-way bill and the receipt note change, until invoiced.
  IF OLD.status = 'invoiced' AND NEW.status = 'invoiced'
     AND (to_jsonb(NEW) - 'received_note' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'received_note' - 'row_version') THEN
    RAISE EXCEPTION 'An invoiced challan does not change: a correction goes through a credit note (L18)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status NOT IN ('draft') AND NOT erp.sales_marked('challan_invoice', OLD.id)
     AND (to_jsonb(NEW) - 'status' - 'status_reason' - 'transporter_id' - 'vehicle_no' - 'lr_no' - 'lr_date' - 'eway_bill_no' - 'eway_consolidated_no' - 'received_note' - 'row_version')
         IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'status_reason' - 'transporter_id' - 'vehicle_no' - 'lr_no' - 'lr_date' - 'eway_bill_no' - 'eway_consolidated_no' - 'received_note' - 'row_version') THEN
    RAISE EXCEPTION 'A posted challan changes only in its transport details, e-way bill and receipt (L07, L18)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'ready' THEN
      IF OLD.status <> 'draft' OR NOT erp.sales_marked('challan_post', OLD.id) THEN RAISE EXCEPTION 'A challan is posted only by Post (L14)' USING ERRCODE = 'restrict_violation'; END IF;
      problems := erp.challan_problems(OLD.id);
      IF cardinality(problems) > 0 THEN RAISE EXCEPTION 'The challan cannot be posted yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation'; END IF;
    ELSIF NEW.status IN ('dispatched', 'delivered') THEN
      IF NOT ((OLD.status = 'ready' AND NEW.status = 'dispatched') OR (OLD.status IN ('ready', 'dispatched') AND NEW.status = 'delivered')) THEN
        RAISE EXCEPTION 'A % challan cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
      END IF;
    ELSIF NEW.status = 'invoiced' THEN
      IF NOT erp.sales_marked('challan_invoice', OLD.id) THEN RAISE EXCEPTION 'A challan becomes invoiced when its invoice is posted (L17)' USING ERRCODE = 'restrict_violation'; END IF;
    ELSIF NEW.status = 'cancelled' THEN
      IF OLD.status = 'invoiced' THEN RAISE EXCEPTION 'An invoiced challan is not cancelled: the invoice is cancelled or a credit note is issued (L18)' USING ERRCODE = 'restrict_violation'; END IF;
      IF btrim(coalesce(NEW.status_reason, '')) = '' THEN RAISE EXCEPTION 'Give a reason for cancelling the challan (L18)' USING ERRCODE = 'restrict_violation'; END IF;
    ELSE
      RAISE EXCEPTION 'A % challan cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NOT erp.sales_marked('challan_invoice', OLD.id) THEN PERFORM erp.require_actor('sales.delivery.create', 'change a challan'); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER challan_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_challan FOR EACH ROW EXECUTE FUNCTION challan_guard();
CREATE TRIGGER zz_challan_row_version BEFORE UPDATE ON delivery_challan FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION challan_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM erp.delivery_challan WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.challan_id ELSE NEW.challan_id END FOR UPDATE;
  IF st <> 'draft' THEN RAISE EXCEPTION 'The pieces of a posted challan do not change: cancel it, or correct it by a credit note after invoicing (L18)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER challan_line_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_challan_line FOR EACH ROW EXECUTE FUNCTION challan_line_guard();

-- L05, L12, I01: post — the shared number, the pieces out of stock, the draft invoice with the same number and the order's rates.
CREATE FUNCTION challan_post(p_challan bigint, p_user bigint) RETURNS erp.delivery_challan LANGUAGE plpgsql AS $$
DECLARE c erp.delivery_challan; dn erp.document_number; inv bigint; today date := erp.today_ist(); r record; billing bigint;
BEGIN
  SELECT * INTO c FROM erp.delivery_challan WHERE id = p_challan FOR UPDATE;
  IF c.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft challan is posted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('sales.delivery.create', 'post a challan');
  dn := erp.next_document_number('challan_invoice', 'delivery_challan', today, p_user);
  PERFORM set_config('erp.challan_post', p_challan::text, true);
  UPDATE erp.delivery_challan SET status = 'ready', number = dn.formatted, document_number_id = dn.id, challan_date = today, posted_by = p_user, posted_at = now()
   WHERE id = p_challan RETURNING * INTO c;
  PERFORM set_config('erp.challan_post', '', true);
  PERFORM set_config('erp.challan_stock', p_challan::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, recorded_by)
  SELECT d.piece_id, 'challan', today, -d.pieces, -d.weight_kg, 'main', b.rack_id, p_user
    FROM erp.delivery_challan_line d JOIN erp.stock_balance b ON b.piece_id = d.piece_id AND b.location = 'main' WHERE d.challan_id = p_challan;
  PERFORM set_config('erp.challan_stock', '', true);
  PERFORM erp.release_kept_piece(d.piece_id, 'Sent on challan ' || dn.formatted) FROM erp.delivery_challan_line d WHERE d.challan_id = p_challan;
  -- I01, I05: the draft invoice, same number; rates from the order (I07), billed weight from the scale (I08).
  billing := coalesce((SELECT o.bill_address_id FROM erp.delivery_challan_line d JOIN erp.sales_order_line l ON l.id = d.order_line_id JOIN erp.sales_order o ON o.id = l.order_id
                        WHERE d.challan_id = p_challan ORDER BY d.line_no LIMIT 1),
                      (SELECT a.id FROM erp.address a WHERE a.customer_site_id = c.customer_site_id AND a.kind = 'billing' AND a.is_active ORDER BY a.is_default DESC, a.id LIMIT 1));
  PERFORM erp.claim_shared_number('challan_invoice', 'sales_invoice', dn.number, today, p_user, 'draft');
  PERFORM set_config('erp.invoice_from_challan', p_challan::text, true);
  INSERT INTO erp.sales_invoice (company_id, challan_id, number, invoice_date, customer_site_id, billing_address_id, delivery_address_id, inter_state, created_by)
  VALUES (c.company_id, c.id, c.number, today, c.customer_site_id, billing, c.delivery_address_id, erp.sales_inter_state(c.customer_site_id, c.delivery_address_id), p_user)
  RETURNING id INTO inv;
  FOR r IN SELECT d.*, sp.product_id, p.hsn_id, ol.unit AS ounit, ol.rate, ol.rate_basis FROM erp.delivery_challan_line d JOIN erp.stock_piece sp ON sp.id = d.piece_id JOIN erp.product p ON p.id = sp.product_id
             LEFT JOIN erp.sales_order_line ol ON ol.id = d.order_line_id WHERE d.challan_id = p_challan ORDER BY d.line_no LOOP
    IF r.rate IS NULL THEN CONTINUE; END IF;   -- a line without an order rate is priced on the invoice (I07)
    INSERT INTO erp.sales_invoice_line (invoice_id, line_no, challan_line_id, description, hsn_id, unit, quantity, length_mm, challan_kg, weight_kg, rate_basis, order_rate, rate)
    VALUES (inv, r.line_no, r.id, coalesce(r.print_grade || ' — ', '') || erp.product_label(r.product_id), r.hsn_id, coalesce(r.ounit, 'kg'),
            CASE WHEN r.ounit IN ('pcs', 'bar') THEN r.pieces WHEN r.ounit = 'm' THEN round(r.pieces * coalesce(r.length_mm, 0) / 1000, 3) ELSE r.weight_kg END,
            r.length_mm, r.weight_kg, r.weight_kg, r.rate_basis, r.rate, r.rate);
  END LOOP;
  PERFORM set_config('erp.invoice_from_challan', '', true);
  RETURN c;
END $$;

-- L18: cancelling a challan before it is invoiced brings its pieces back to Main stock.
CREATE FUNCTION challan_cancel(p_challan bigint, p_reason text, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE c erp.delivery_challan;
BEGIN
  SELECT * INTO c FROM erp.delivery_challan WHERE id = p_challan FOR UPDATE;
  IF c.status IN ('cancelled', 'invoiced') THEN RAISE EXCEPTION 'This challan is %: it is not cancelled (L18)', c.status USING ERRCODE = 'restrict_violation'; END IF;
  IF EXISTS (SELECT 1 FROM erp.sales_invoice WHERE challan_id = p_challan AND status = 'submitted') THEN
    RAISE EXCEPTION 'Its invoice is waiting for approval: have it returned for correction first' USING ERRCODE = 'restrict_violation';
  END IF;
  UPDATE erp.delivery_challan SET status = 'cancelled', status_reason = p_reason WHERE id = p_challan;
  IF c.status <> 'draft' THEN
    PERFORM set_config('erp.challan_stock', p_challan::text, true);
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, recorded_by)
    SELECT d.piece_id, 'challan', erp.today_ist(), d.pieces, d.weight_kg, 'main',
           (SELECT m.rack_id FROM erp.stock_movement m WHERE m.piece_id = d.piece_id ORDER BY m.id DESC LIMIT 1), p_user
      FROM erp.delivery_challan_line d WHERE d.challan_id = p_challan;
    PERFORM set_config('erp.challan_stock', '', true);
    PERFORM erp.challan_extra_cancel(p_challan, p_user);
    PERFORM set_config('erp.invoice_from_challan', p_challan::text, true);
    UPDATE erp.sales_invoice SET status = 'cancelled', status_reason = 'Challan cancelled: ' || p_reason WHERE challan_id = p_challan AND status <> 'cancelled';
    UPDATE erp.document_number SET status = 'cancelled' WHERE id = c.document_number_id;
    PERFORM set_config('erp.invoice_from_challan', '', true);
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 6. The invoice's own rules (I06, I13, I17, I20–I22)
-- -----------------------------------------------------------------------------
CREATE FUNCTION invoice_problems(p_invoice bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE i erp.sales_invoice; c erp.delivery_challan; cu erp.customer; out text[] := '{}'; back integer; t record; r record;
BEGIN
  SELECT * INTO i FROM erp.sales_invoice WHERE id = p_invoice;
  SELECT * INTO c FROM erp.delivery_challan WHERE id = i.challan_id;
  SELECT cu2.* INTO cu FROM erp.customer cu2 JOIN erp.customer_site s ON s.customer_id = cu2.id WHERE s.id = i.customer_site_id;
  SELECT invoice_back_days INTO back FROM erp.sales_settings WHERE company_id = i.company_id;
  IF cu.credit_hold THEN out := out || ('The customer is on credit hold: ' || coalesce(cu.credit_hold_reason, '') || ' (H03).'); END IF;
  IF EXISTS (SELECT 1 FROM erp.delivery_challan_line d JOIN erp.sales_order_line l ON l.id = d.order_line_id JOIN erp.sales_order o ON o.id = l.order_id WHERE d.challan_id = c.id AND o.status = 'held') THEN
    out := out || 'Its order is on hold (S13).'::text;
  END IF;
  IF i.invoice_date > erp.today_ist() THEN out := out || 'The invoice date is in the future (I06).'::text; END IF;
  IF i.invoice_date < c.challan_date THEN out := out || 'The invoice date is before the challan date (I06).'::text; END IF;
  IF i.invoice_date < erp.today_ist() - back THEN out := out || format('The invoice date is more than %s days back (I06).', back); END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.sales_invoice_line WHERE invoice_id = p_invoice) THEN out := out || 'The invoice has no lines.'::text; END IF;
  FOR r IN SELECT line_no, description FROM erp.sales_invoice_line_calc WHERE invoice_id = p_invoice AND gst_rate IS NULL LOOP
    out := out || format('Line %s (%s): its HSN has no verified GST rate — fix the HSN first (I13).', r.line_no, r.description);
  END LOOP;
  IF EXISTS (SELECT 1 FROM erp.sales_invoice_charge_calc WHERE invoice_id = p_invoice AND gst_rate IS NULL) THEN out := out || 'A charge’s SAC has no verified GST rate (I09).'::text; END IF;
  -- L19: above the e-way bill limit the number is entered first.
  IF c.eway_bill_no IS NULL AND (erp.invoice_totals(p_invoice)).grand_total > (SELECT CASE WHEN i.inter_state THEN eway_inter_limit ELSE eway_intra_limit END FROM erp.sales_settings WHERE company_id = i.company_id) THEN
    out := out || 'The invoice is above the e-way bill limit: enter the e-way bill number on the challan (L19).'::text;
  END IF;
  RETURN out;
END $$;

CREATE FUNCTION invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id(); problems text[]; s erp.customer_site;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An invoice is never deleted: it is cancelled, and its number stays used (I22)' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT erp.sales_marked('invoice_from_challan', NEW.challan_id) THEN RAISE EXCEPTION 'An invoice is made by posting its challan (I01)' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.number, NEW.challan_id, NEW.customer_site_id, NEW.company_id) IS DISTINCT FROM (OLD.number, OLD.challan_id, OLD.customer_site_id, OLD.company_id) THEN
    RAISE EXCEPTION 'An invoice keeps its challan''s number and customer (I05)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'cancelled' THEN RAISE EXCEPTION 'A cancelled invoice never changes' USING ERRCODE = 'restrict_violation'; END IF;
  IF OLD.status = 'posted' THEN
    IF NEW.status = 'cancelled' THEN
      PERFORM erp.require_actor('sales.invoice.cancel', 'cancel an invoice');   -- I22: the Owner or the Accounts head
      IF btrim(coalesce(NEW.status_reason, '')) = '' THEN RAISE EXCEPTION 'Give a reason for cancelling the invoice (I22)' USING ERRCODE = 'restrict_violation'; END IF;
      IF EXISTS (SELECT 1 FROM erp.sales_credit_note WHERE invoice_id = OLD.id AND status = 'posted') THEN RAISE EXCEPTION 'A credit note is posted against this invoice: it is not cancelled' USING ERRCODE = 'restrict_violation'; END IF;
      RETURN NEW;
    END IF;
    IF erp.sales_marked('invoice_irn', OLD.id) AND (to_jsonb(NEW) - 'irn' - 'irn_ack_no' - 'irn_ack_at' - 'row_version') = (to_jsonb(OLD) - 'irn' - 'irn_ack_no' - 'irn_ack_at' - 'row_version') THEN RETURN NEW; END IF;   -- I16 (041)
    IF NOT erp.sales_marked('invoice_correct', OLD.id) OR (to_jsonb(NEW) - 'note' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'note' - 'row_version') THEN
      RAISE EXCEPTION 'A posted invoice is locked: wording is corrected with a reason by the Owner or Accounts head; money through a credit note (I21)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'submitted' AND NEW.status = 'submitted' AND (to_jsonb(NEW) - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version') THEN
    RAISE EXCEPTION 'A submitted invoice is returned for correction before it changes (I20)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('submitted', 'cancelled')) OR (OLD.status = 'submitted' AND NEW.status IN ('draft', 'posted'))) THEN
      RAISE EXCEPTION 'A % invoice cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'cancelled' AND NOT erp.sales_marked('invoice_from_challan', OLD.challan_id) THEN
      RAISE EXCEPTION 'A draft invoice goes with its challan: cancel the challan (L18)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status IN ('submitted', 'posted') THEN
      problems := erp.invoice_problems(OLD.id);
      IF cardinality(problems) > 0 THEN RAISE EXCEPTION 'The invoice cannot go forward yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation'; END IF;
    END IF;
    IF NEW.status = 'submitted' THEN
      PERFORM erp.require_actor('sales.invoice.create', 'submit an invoice');
      NEW.submitted_by := coalesce(a, NEW.submitted_by); NEW.return_note := NULL;
    ELSIF NEW.status = 'draft' THEN
      IF btrim(coalesce(NEW.return_note, '')) = '' THEN RAISE EXCEPTION 'Say what has to be corrected' USING ERRCODE = 'restrict_violation'; END IF;
      NEW.submitted_by := NULL;
    ELSIF NEW.status = 'posted' THEN
      PERFORM erp.require_actor('sales.invoice.correct.approve', 'approve and post an invoice');
      IF a IS NOT NULL AND (a = OLD.submitted_by OR a = OLD.created_by) THEN RAISE EXCEPTION 'The person who made or submitted the invoice cannot approve it (I20)' USING ERRCODE = 'restrict_violation'; END IF;
      SELECT * INTO s FROM erp.customer_site WHERE id = OLD.customer_site_id;
      NEW.due_date := NEW.invoice_date + coalesce(s.credit_days, 0);   -- I17, C10: frozen now; an advance customer is due at once
      NEW.posted_by := a; NEW.posted_at := now();
    END IF;
  ELSIF OLD.status = 'draft' THEN
    PERFORM erp.require_actor('sales.invoice.create', 'change an invoice');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_invoice FOR EACH ROW EXECUTE FUNCTION invoice_guard();
CREATE TRIGGER zz_invoice_row_version BEFORE UPDATE ON sales_invoice FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- Posting the invoice marks its challan invoiced (L17) and its document number posted.
CREATE FUNCTION invoice_after() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'posted' AND OLD.status <> 'posted' THEN
    PERFORM set_config('erp.challan_invoice', NEW.challan_id::text, true);
    UPDATE erp.delivery_challan SET status = 'invoiced' WHERE id = NEW.challan_id;
    PERFORM set_config('erp.challan_invoice', '', true);
    UPDATE erp.document_number SET status = 'posted' WHERE series_key = 'challan_invoice' AND document_type = 'sales_invoice' AND formatted = NEW.number;
  ELSIF NEW.status = 'cancelled' AND OLD.status = 'posted' THEN
    UPDATE erp.document_number SET status = 'cancelled' WHERE series_key = 'challan_invoice' AND document_type = 'sales_invoice' AND formatted = NEW.number;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER invoice_after AFTER UPDATE ON sales_invoice FOR EACH ROW EXECUTE FUNCTION invoice_after();

CREATE FUNCTION invoice_part_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM erp.sales_invoice WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END FOR UPDATE;
  IF st <> 'draft' AND NOT (TG_OP = 'UPDATE' AND erp.sales_marked('invoice_correct', NEW.invoice_id)
                            AND (to_jsonb(NEW) - 'description' - 'hsn_id' - 'row_version') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'description' - 'hsn_id' - 'row_version')) THEN
    RAISE EXCEPTION 'Only a draft invoice changes (I20, I21)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP <> 'DELETE' AND NOT erp.sales_marked('invoice_from_challan', (SELECT challan_id FROM erp.sales_invoice WHERE id = NEW.invoice_id)) THEN
    PERFORM erp.require_actor('sales.invoice.create', 'change an invoice');
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER invoice_line_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_invoice_line FOR EACH ROW EXECUTE FUNCTION invoice_part_guard();
CREATE TRIGGER invoice_charge_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_invoice_charge FOR EACH ROW EXECUTE FUNCTION invoice_part_guard();
CREATE TRIGGER zz_invoice_line_row_version BEFORE UPDATE ON sales_invoice_line FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- K01–K03: a credit note only against a posted invoice, never above its balance; posted with its number.
CREATE FUNCTION credit_note_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bal numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A credit note is never deleted: a draft is cancelled' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('sales.invoice.create', 'raise a credit note');
  IF (SELECT status FROM erp.sales_invoice WHERE id = NEW.invoice_id) <> 'posted' THEN RAISE EXCEPTION 'A credit note is raised only against a posted invoice (K03)' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'A credit note starts as a draft' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'A % credit note never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.status = 'posted' THEN
    PERFORM erp.require_actor('sales.invoice.correct.approve', 'post a credit note');
    IF erp.actor_id() = OLD.created_by THEN RAISE EXCEPTION 'The person who raised the credit note cannot post it' USING ERRCODE = 'restrict_violation'; END IF;
    bal := erp.invoice_balance(NEW.invoice_id);
    IF (erp.credit_note_totals(OLD.id)).grand_total > bal THEN
      RAISE EXCEPTION 'The credit note (₹%) is more than the invoice still owes (₹%) (K03)', (erp.credit_note_totals(OLD.id)).grand_total, bal USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.sales_credit_note_line WHERE note_id = OLD.id) THEN RAISE EXCEPTION 'Add at least one line' USING ERRCODE = 'restrict_violation'; END IF;
    NEW.posted_by := erp.actor_id(); NEW.posted_at := now();
  ELSIF NEW.status = 'cancelled' AND btrim(coalesce(NEW.status_reason, '')) = '' THEN
    RAISE EXCEPTION 'Give a reason for cancelling the draft' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER credit_note_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_credit_note FOR EACH ROW EXECUTE FUNCTION credit_note_guard();
CREATE TRIGGER zz_credit_note_row_version BEFORE UPDATE ON sales_credit_note FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE FUNCTION credit_note_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n erp.sales_credit_note;
BEGIN
  SELECT * INTO n FROM erp.sales_credit_note WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.note_id ELSE NEW.note_id END FOR UPDATE;
  IF n.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft credit note changes' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP <> 'DELETE' AND (SELECT invoice_id FROM erp.sales_invoice_line WHERE id = NEW.invoice_line_id) <> n.invoice_id THEN
    RAISE EXCEPTION 'A credit note line is a line of its own invoice (K02)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER credit_note_line_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_credit_note_line FOR EACH ROW EXECUTE FUNCTION credit_note_line_guard();

-- -----------------------------------------------------------------------------
-- 7. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('customer_dispatch_rule');
SELECT erp.enable_audit('delivery_challan');
SELECT erp.enable_audit('delivery_challan_line');
SELECT erp.enable_audit('sales_invoice');
SELECT erp.enable_audit('sales_invoice_line');
SELECT erp.enable_audit('sales_invoice_charge');
SELECT erp.enable_audit('sales_credit_note');
SELECT erp.enable_audit('sales_credit_note_line');
GRANT SELECT, INSERT, UPDATE ON delivery_challan, sales_invoice, sales_credit_note, customer_dispatch_rule TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON delivery_challan_line, sales_invoice_line, sales_invoice_charge, sales_credit_note_line TO erp_app;
GRANT SELECT ON delivery_challan_line_calc, sales_invoice_line_calc, sales_invoice_charge_calc, sales_credit_note_line_calc TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
