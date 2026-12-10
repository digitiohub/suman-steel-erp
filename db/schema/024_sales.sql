-- =============================================================================
-- 024 — Quotations and sales orders, with the credit check (Phase 4a)
--
-- Rules: docs/blueprint/Sales.md E01–E15, S01–S15, H01–H05 (Masters C08, C09, G02, P10).
-- Reuses: number series 'quotation' (QT/) and 'sales_order' (SO/) of 004; permissions sales.quotation.create,
-- sales.order.create, customer.credit.override of 003; po_line_amount, gst_split, gst_rate_on (012, 015); stock (020).
-- Nothing already merged is changed.
-- Limits nobody has given a figure for are settings, marked [PENDING <ref>], so the Owner can set them on screen.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Sales settings: every limit the sales rules speak of, in one row an Owner changes
-- -----------------------------------------------------------------------------
CREATE TABLE sales_settings (
  company_id            smallint PRIMARY KEY REFERENCES company,
  quote_validity_days   smallint NOT NULL DEFAULT 7      CONSTRAINT sales_settings_validity_check CHECK (quote_validity_days BETWEEN 1 AND 180),      -- E05
  delivery_days         smallint NOT NULL DEFAULT 3      CONSTRAINT sales_settings_delivery_check CHECK (delivery_days BETWEEN 0 AND 90),             -- S05
  margin_limit_pct      numeric(5,2) NOT NULL DEFAULT 5.00  CONSTRAINT sales_settings_margin_check CHECK (margin_limit_pct BETWEEN 0 AND 100),        -- E12, H04 [PENDING E12-limit]
  over_send_pct         numeric(5,2) NOT NULL DEFAULT 20.00 CONSTRAINT sales_settings_over_check CHECK (over_send_pct BETWEEN 0 AND 100),             -- L04
  weight_tolerance_pct  numeric(5,2) NOT NULL DEFAULT 1.00  CONSTRAINT sales_settings_weight_check CHECK (weight_tolerance_pct BETWEEN 0 AND 100),    -- L13 [PENDING L13-limit]
  discount_limit_pct    numeric(5,2) NOT NULL DEFAULT 2.00  CONSTRAINT sales_settings_discount_check CHECK (discount_limit_pct BETWEEN 0 AND 100),    -- I10 [PENDING I10-limit]
  invoice_back_days     smallint NOT NULL DEFAULT 3      CONSTRAINT sales_settings_back_check CHECK (invoice_back_days BETWEEN 0 AND 30),             -- I06 [PENDING I06-days]
  eway_inter_limit      numeric(14,2) NOT NULL DEFAULT 50000.00  CONSTRAINT sales_settings_eway_inter_check CHECK (eway_inter_limit >= 0),            -- L19
  eway_intra_limit      numeric(14,2) NOT NULL DEFAULT 100000.00 CONSTRAINT sales_settings_eway_intra_check CHECK (eway_intra_limit >= 0),            -- L19
  updated_by            bigint REFERENCES app_user,
  updated_at            timestamptz,
  row_version           bigint NOT NULL DEFAULT 1
);
INSERT INTO sales_settings (company_id) SELECT id FROM company;
CREATE FUNCTION sales_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'The sales settings are never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('company.settings', 'change the sales settings');
  RETURN NEW;
END $$;
CREATE TRIGGER sales_settings_guard BEFORE UPDATE OR DELETE ON sales_settings FOR EACH ROW EXECUTE FUNCTION sales_settings_guard();
CREATE TRIGGER zz_sales_settings_row_version BEFORE UPDATE ON sales_settings FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- L03: "one challan per PO" is set once per customer.
CREATE TABLE customer_dispatch_rule (
  customer_id         bigint PRIMARY KEY REFERENCES customer,
  one_challan_per_po  boolean NOT NULL DEFAULT false,
  updated_by          bigint REFERENCES app_user,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- The machining and grinding processes (E15, JW03): six, and cutting labour; no heat treatment.
-- [PENDING JW03-names] the six names are to be confirmed by the owner; they are a list, so a name is easy to change.
CREATE TABLE mg_process (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code         text NOT NULL CONSTRAINT mg_process_code_key UNIQUE CONSTRAINT mg_process_code_check CHECK (code ~ '^[A-Z0-9_]{2,20}$'),
  name         text NOT NULL CONSTRAINT mg_process_name_key UNIQUE CONSTRAINT mg_process_name_check CHECK (btrim(name) <> '' AND length(name) <= 60),
  basis        text NOT NULL CONSTRAINT mg_process_basis_check CHECK (basis IN ('per_pc', 'per_kg', 'per_sqin')),   -- JW04
  rate         numeric(14,2) CONSTRAINT mg_process_rate_check CHECK (rate > 0),
  charge_id    bigint REFERENCES charge,            -- the charge (with its SAC) it is invoiced under (JW11, I09)
  is_active    boolean NOT NULL DEFAULT true,
  row_version  bigint NOT NULL DEFAULT 1
);
INSERT INTO mg_process (code, name, basis) VALUES
  ('MILL_2', 'Milling, two sides', 'per_sqin'), ('MILL_4', 'Milling, four sides', 'per_sqin'), ('MILL_6', 'Milling, six sides', 'per_sqin'),
  ('SG_2', 'Surface grinding, two sides', 'per_sqin'), ('SG_ALL', 'Surface grinding, all sides', 'per_sqin'), ('TURN', 'Turning', 'per_pc'),
  ('CUT', 'Cutting labour', 'per_kg');
CREATE TRIGGER mg_process_no_delete BEFORE DELETE ON mg_process FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_mg_process_row_version BEFORE UPDATE ON mg_process FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 2. Helpers
-- -----------------------------------------------------------------------------
-- "98x48x200" → {98,48,200}; null when it is not a size.
CREATE FUNCTION size_dims(p text) RETURNS numeric[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN regexp_replace(lower(p), '\s', '', 'g') ~ '^\d+(\.\d+)?([x×*]\d+(\.\d+)?){0,2}$'
              THEN regexp_split_to_array(regexp_replace(lower(p), '\s', '', 'g'), '[x×*]')::numeric[] END
$$;

-- S03: a line's size problem, in plain words; null when there is none.
CREATE FUNCTION sales_size_problem(p_finish text, p_rough text, p_light boolean) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_finish IS NULL AND p_rough IS NULL THEN NULL
    WHEN p_finish IS NOT NULL AND erp.size_dims(p_finish) IS NULL THEN 'the finish size is not a size, for example 98x48x200'
    WHEN p_rough IS NOT NULL AND erp.size_dims(p_rough) IS NULL THEN 'the rough size is not a size, for example 102x52x205'
    WHEN p_finish IS NULL OR p_rough IS NULL THEN CASE WHEN p_light THEN NULL ELSE 'give both the finish size and the rough size' END
    WHEN cardinality(erp.size_dims(p_finish)) <> cardinality(erp.size_dims(p_rough)) THEN 'the finish size and the rough size do not have the same number of sides'
    WHEN p_light THEN CASE WHEN erp.size_dims(p_finish) = erp.size_dims(p_rough) THEN NULL ELSE 'for a light cut the rough size is the same as the finish size' END
    WHEN EXISTS (SELECT 1 FROM unnest(erp.size_dims(p_finish), erp.size_dims(p_rough)) AS d(f, r) WHERE r <= f) THEN 'the rough size must be bigger than the finish size on every side (tick “light cut” if it is meant to be the same)'
  END
$$;

-- Kilograms of a sales line: what was typed wins; else the product's own formula.
CREATE FUNCTION sales_line_weight(p_product bigint, p_unit text, p_qty numeric, p_length numeric, p_width numeric) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_unit IN ('pcs', 'bar') AND p_width IS NOT NULL AND p_length IS NOT NULL AND p_qty = trunc(p_qty) AND p_qty BETWEEN 1 AND 100000
              THEN erp.piece_calc_weight_kg(p_product, p_qty::int, p_length, p_width)
              ELSE erp.line_weight_kg(p_product, p_unit, p_qty, p_length) END
$$;

-- What a product costs us per kg today: the value of the bars in stock over their weight; null when no bar has a value.
CREATE FUNCTION product_cost_per_kg(p_product bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT round(sum(value) / nullif(sum(weight_kg), 0), 2) FROM erp.stock_piece WHERE product_id = p_product AND value IS NOT NULL
     AND EXISTS (SELECT 1 FROM erp.stock_balance b WHERE b.piece_id = stock_piece.id AND b.pieces > 0)
$$;

-- E12, H04: below the limit, or no cost known → low.
CREATE FUNCTION sales_margin_pct(p_amount numeric, p_weight numeric, p_cost numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_amount > 0 AND p_weight > 0 AND p_cost IS NOT NULL THEN erp.percent_of(p_amount - p_weight * p_cost, p_amount, 2) END
$$;

-- G02: inter-state or not, from where the goods are delivered (else the customer's own state); unknown is refused.
CREATE FUNCTION sales_inter_state(p_site bigint, p_delivery bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT a.state_code FROM erp.address a WHERE a.id = p_delivery), c.state_code) IS DISTINCT FROM co.state_code
    FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id CROSS JOIN LATERAL (SELECT state_code FROM erp.company ORDER BY id LIMIT 1) co
   WHERE s.id = p_site
$$;

-- S05: the date so many working days after a date.
CREATE FUNCTION working_days_after(p_from date, p_days integer) RETURNS date LANGUAGE plpgsql STABLE AS $$
DECLARE d date := p_from;
BEGIN
  FOR i IN 1..p_days LOOP d := erp.next_working_day(d); END LOOP;
  RETURN d;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Quotation (E01–E15)
-- -----------------------------------------------------------------------------
CREATE TABLE quotation (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT quotation_number_key UNIQUE,               -- QT/26-27/0001, the first time it is issued (E04)
  document_number_id  bigint REFERENCES document_number,
  revision            smallint NOT NULL DEFAULT 0,                               -- E06
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT quotation_status_check CHECK (status IN ('draft', 'sent', 'accepted', 'lost')),
  customer_site_id    bigint REFERENCES customer_site,                           -- E02: from the master …
  prospect_name       text CONSTRAINT quotation_prospect_check CHECK (length(prospect_name) <= 120),   -- … or a typed name
  prospect_contact    text CONSTRAINT quotation_contact_check CHECK (length(prospect_contact) <= 200),
  prospect_state      char(2) REFERENCES gst_state(code),                        -- E09: GST is split only when the state is known
  quote_date          date NOT NULL,
  valid_until         date NOT NULL,                                             -- E05
  freight_terms       text CONSTRAINT quotation_freight_check CHECK (freight_terms IN ('paid', 'to_pay', 'ex_works', 'door')),
  terms               text CONSTRAINT quotation_terms_check CHECK (length(terms) <= 2000),   -- E11: only the terms chosen here are printed
  note                text CONSTRAINT quotation_note_check CHECK (length(note) <= 500),      -- ours; never printed
  margin_approved_by  bigint REFERENCES app_user,                                -- E12, for this revision
  margin_approved_at  timestamptz,
  accepted_option     char(1),                                                   -- E10
  sent_via            text CONSTRAINT quotation_via_check CHECK (sent_via IN ('email', 'whatsapp', 'hand', 'other')),
  sent_by             bigint REFERENCES app_user,
  sent_at             timestamptz,
  status_reason       text CONSTRAINT quotation_reason_check CHECK (length(status_reason) <= 300),
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT quotation_customer CHECK (customer_site_id IS NOT NULL OR btrim(coalesce(prospect_name, '')) <> ''),
  CONSTRAINT quotation_validity CHECK (valid_until >= quote_date),
  CONSTRAINT quotation_issued CHECK (status = 'draft' OR status = 'lost' OR number IS NOT NULL)
);
CREATE INDEX quotation_site_ix ON quotation (customer_site_id);

CREATE TABLE quotation_line (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quotation_id  bigint NOT NULL REFERENCES quotation,
  option_code   char(1) NOT NULL DEFAULT 'A' CONSTRAINT quotation_line_option_check CHECK (option_code BETWEEN 'A' AND 'E'),   -- E10
  line_no       smallint NOT NULL CONSTRAINT quotation_line_no_check CHECK (line_no > 0),
  product_id    bigint NOT NULL REFERENCES product,
  customer_grade text CONSTRAINT quotation_line_grade_check CHECK (length(customer_grade) <= 60),   -- the name the customer uses (L11)
  unit          text NOT NULL CONSTRAINT quotation_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm')),
  quantity      numeric(14,3) NOT NULL CONSTRAINT quotation_line_qty_check CHECK (quantity > 0),
  length_mm     numeric(10,2) CONSTRAINT quotation_line_length_check CHECK (length_mm > 0),
  width_mm      numeric(10,2) CONSTRAINT quotation_line_width_check CHECK (width_mm > 0),
  weight_kg     numeric(14,3) CONSTRAINT quotation_line_weight_check CHECK (weight_kg > 0),
  rate          numeric(14,2) NOT NULL CONSTRAINT quotation_line_rate_check CHECK (rate > 0),
  rate_basis    text NOT NULL CONSTRAINT quotation_line_basis_check CHECK (rate_basis IN ('per_kg', 'per_piece', 'per_bar', 'per_metre')),   -- E08
  finish_size   text CONSTRAINT quotation_line_finish_check CHECK (length(finish_size) <= 40),
  rough_size    text CONSTRAINT quotation_line_rough_check CHECK (length(rough_size) <= 40),
  light_cut     boolean NOT NULL DEFAULT false,
  mg_process_id bigint REFERENCES mg_process,                                     -- E15
  mg_quantity   numeric(14,3) CONSTRAINT quotation_line_mgqty_check CHECK (mg_quantity > 0),
  mg_rate       numeric(14,2) CONSTRAINT quotation_line_mgrate_check CHECK (mg_rate > 0),
  note          text CONSTRAINT quotation_line_note_check CHECK (length(note) <= 200),
  row_version   bigint NOT NULL DEFAULT 1,
  CONSTRAINT quotation_line_uq UNIQUE (quotation_id, option_code, line_no) DEFERRABLE,
  CONSTRAINT quotation_line_fits CHECK (rate_basis_fits(rate_basis, unit, length_mm)),
  CONSTRAINT quotation_line_mg CHECK ((mg_process_id IS NULL) = (mg_quantity IS NULL) AND (mg_process_id IS NULL) = (mg_rate IS NULL))
);

-- E06: the version before every change of a sent quotation, whole.
CREATE TABLE quotation_revision (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quotation_id  bigint NOT NULL REFERENCES quotation,
  revision      smallint NOT NULL,
  snapshot      jsonb NOT NULL,
  reason        text NOT NULL CONSTRAINT quotation_revision_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  made_by       bigint REFERENCES app_user,
  made_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quotation_revision_uq UNIQUE (quotation_id, revision)
);

CREATE VIEW quotation_line_calc AS
SELECT l.*, q.quote_date,
       erp.po_line_amount(l.rate_basis, l.unit, l.quantity, l.weight_kg, l.length_mm, l.rate) AS amount,
       coalesce(round(l.mg_quantity * l.mg_rate, 2), 0.00) AS mg_amount,
       erp.gst_rate_on(p.hsn_id, q.quote_date) AS gst_rate,
       erp.product_cost_per_kg(l.product_id) AS cost_per_kg
  FROM erp.quotation_line l JOIN erp.quotation q ON q.id = l.quotation_id JOIN erp.product p ON p.id = l.product_id;

-- E10: the total of one option; E09: one GST figure.
CREATE FUNCTION quotation_totals(p_quotation bigint, p_option char, OUT taxable numeric, OUT gst numeric, OUT round_off numeric, OUT grand_total numeric, OUT complete boolean) LANGUAGE sql STABLE AS $$
  WITH x AS (SELECT amount + mg_amount AS a, gst_rate, round((amount + mg_amount) * gst_rate / 100, 2) AS g FROM erp.quotation_line_calc WHERE quotation_id = p_quotation AND option_code = p_option)
  SELECT coalesce(sum(a), 0.00), coalesce(sum(g), 0.00), round(coalesce(sum(a + coalesce(g, 0)), 0), 0) - coalesce(sum(a + coalesce(g, 0)), 0.00),
         round(coalesce(sum(a + coalesce(g, 0)), 0), 0), count(*) > 0 AND bool_and(a IS NOT NULL AND gst_rate IS NOT NULL) FROM x
$$;

-- E12: the lines whose margin is below the limit, or whose cost nobody knows.
CREATE FUNCTION quotation_low_margin(p_quotation bigint) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT count(*)::int FROM erp.quotation_line_calc c, erp.sales_settings s
   WHERE c.quotation_id = p_quotation AND s.company_id = (SELECT company_id FROM erp.quotation WHERE id = p_quotation)
     AND coalesce(erp.sales_margin_pct(c.amount, c.weight_kg, c.cost_per_kg), -1) < s.margin_limit_pct
$$;

CREATE FUNCTION quotation_snapshot(p_quotation bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT to_jsonb(q) || jsonb_build_object('lines', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.option_code, l.line_no) FROM erp.quotation_line l WHERE l.quotation_id = q.id))
    FROM erp.quotation q WHERE q.id = p_quotation
$$;

CREATE FUNCTION sales_marked(p_setting text, p_id bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('erp.' || p_setting, true), '') = p_id::text
$$;

CREATE FUNCTION quotation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A quotation is never deleted: mark it lost' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('sales.quotation.create', 'make a quotation');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL THEN RAISE EXCEPTION 'A quotation starts as a draft' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.number IS NOT NULL AND NEW.number IS DISTINCT FROM OLD.number THEN RAISE EXCEPTION 'A quotation''s number never changes (E04)' USING ERRCODE = 'restrict_violation'; END IF;
  IF OLD.status IN ('accepted', 'lost') AND NOT (OLD.status = 'lost' AND NEW.status = 'draft') THEN
    RAISE EXCEPTION 'This quotation is %: make a new one', OLD.status USING ERRCODE = 'restrict_violation';
  END IF;
  -- E12: only an Owner approves a low margin; any other change of the quotation's own words takes the approval away again.
  IF NEW.margin_approved_by IS DISTINCT FROM OLD.margin_approved_by AND NEW.margin_approved_by IS NOT NULL THEN
    PERFORM erp.require_actor('owner', 'approve a low-margin quotation');
  ELSE
    PERFORM erp.require_actor('sales.quotation.create', 'change a quotation');
  END IF;
  IF OLD.status = 'sent' AND NEW.status = 'draft' THEN
    -- E06: a change to a sent quotation is a revision, and the earlier version is kept.
    IF NOT EXISTS (SELECT 1 FROM erp.quotation_revision r WHERE r.quotation_id = OLD.id AND r.revision = OLD.revision) OR NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'A sent quotation changes only as a new revision, with a reason (E06)' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF NEW.revision <> OLD.revision THEN
    RAISE EXCEPTION 'A revision is made only from a sent quotation (E06)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'sent' AND NEW.status = 'sent' AND (NEW.valid_until, NEW.terms, NEW.freight_terms, NEW.customer_site_id, NEW.prospect_name)
      IS DISTINCT FROM (OLD.valid_until, OLD.terms, OLD.freight_terms, OLD.customer_site_id, OLD.prospect_name) THEN
    RAISE EXCEPTION 'A sent quotation changes only as a new revision, with a reason (E06)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'sent' AND OLD.status = 'draft' THEN
    IF NEW.number IS NULL THEN RAISE EXCEPTION 'A quotation has its number before it is sent (E04)' USING ERRCODE = 'restrict_violation'; END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.quotation_line WHERE quotation_id = OLD.id) THEN RAISE EXCEPTION 'Add at least one line (E03)' USING ERRCODE = 'restrict_violation'; END IF;
    IF EXISTS (SELECT 1 FROM erp.quotation_line_calc WHERE quotation_id = OLD.id AND amount IS NULL) THEN
      RAISE EXCEPTION 'A line has no value yet: give its weight (E03)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.margin_approved_by IS NULL AND erp.quotation_low_margin(OLD.id) > 0 THEN
      RAISE EXCEPTION 'A line is below your margin limit, or its cost is not known: an Owner approves the quotation before it is sent or printed (E12)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.status = 'accepted' AND OLD.status <> 'sent' THEN RAISE EXCEPTION 'Only a sent quotation is accepted' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quotation_guard BEFORE INSERT OR UPDATE OR DELETE ON quotation FOR EACH ROW EXECUTE FUNCTION quotation_guard();
CREATE TRIGGER zz_quotation_row_version BEFORE UPDATE ON quotation FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION quotation_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM erp.quotation WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.quotation_id ELSE NEW.quotation_id END FOR UPDATE;
  IF st <> 'draft' THEN RAISE EXCEPTION 'The lines of a % quotation do not change: make a revision (E06)', st USING ERRCODE = 'restrict_violation'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER quotation_line_guard BEFORE INSERT OR UPDATE OR DELETE ON quotation_line FOR EACH ROW EXECUTE FUNCTION quotation_line_guard();
CREATE TRIGGER quotation_revision_no_change BEFORE UPDATE OR DELETE ON quotation_revision FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- -----------------------------------------------------------------------------
-- 4. Sales order (S01–S15)
-- -----------------------------------------------------------------------------
CREATE TABLE sales_order (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id           smallint NOT NULL REFERENCES company,
  number               text CONSTRAINT sales_order_number_key UNIQUE,            -- SO/26-27/0001, when confirmed (S04)
  document_number_id   bigint REFERENCES document_number,
  status               text NOT NULL DEFAULT 'draft' CONSTRAINT sales_order_status_check CHECK (status IN ('draft', 'confirmed', 'closed', 'short_closed', 'cancelled')),
  customer_site_id     bigint NOT NULL REFERENCES customer_site,
  billing_address_id   bigint REFERENCES address,
  delivery_address_id  bigint REFERENCES address,
  order_date           date NOT NULL,
  po_no                text CONSTRAINT sales_order_po_check CHECK (length(po_no) <= 40),      -- S02: the customer's PO …
  po_date              date,
  verbal_by            text CONSTRAINT sales_order_verbal_check CHECK (length(verbal_by) <= 80),   -- … or "verbal order" with the person's name
  delivery_date        date,                                                     -- S05
  freight_terms        text CONSTRAINT sales_order_freight_check CHECK (freight_terms IN ('paid', 'to_pay', 'ex_works', 'door')),   -- S10
  advance_amount       numeric(14,2) CONSTRAINT sales_order_advance_check CHECK (advance_amount > 0),   -- S09: the advance asked for
  advance_released_by  bigint REFERENCES app_user,
  advance_release_reason text CONSTRAINT sales_order_release_check CHECK (length(advance_release_reason) <= 300),
  on_hold              boolean NOT NULL DEFAULT false,                           -- S13
  hold_reason          text CONSTRAINT sales_order_hold_check CHECK (length(hold_reason) <= 300),
  credit_approved_by   bigint REFERENCES app_user,                               -- H01, C09
  credit_approved_total numeric(14,2),                                           -- up to this order value
  quotation_id         bigint REFERENCES quotation,                              -- E14
  repeat_of_id         bigint REFERENCES sales_order,                            -- S15
  note                 text CONSTRAINT sales_order_note_check CHECK (length(note) <= 500),
  status_reason        text CONSTRAINT sales_order_reason_check CHECK (length(status_reason) <= 300),
  confirmed_by         bigint REFERENCES app_user,
  confirmed_at         timestamptz,
  created_by           bigint NOT NULL REFERENCES app_user,
  created_at           timestamptz NOT NULL DEFAULT now(),
  row_version          bigint NOT NULL DEFAULT 1,
  CONSTRAINT sales_order_confirmed CHECK (status IN ('draft', 'cancelled') OR (number IS NOT NULL AND confirmed_at IS NOT NULL)),
  CONSTRAINT sales_order_held CHECK (NOT on_hold OR btrim(coalesce(hold_reason, '')) <> '')
);
CREATE INDEX sales_order_site_ix ON sales_order (customer_site_id);

CREATE TABLE sales_order_line (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id      bigint NOT NULL REFERENCES sales_order,
  line_no       smallint NOT NULL CONSTRAINT sales_order_line_no_check CHECK (line_no > 0),
  product_id    bigint NOT NULL REFERENCES product,
  customer_grade text CONSTRAINT sales_order_line_grade_check CHECK (length(customer_grade) <= 60),
  unit          text NOT NULL CONSTRAINT sales_order_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm')),
  quantity      numeric(14,3) CONSTRAINT sales_order_line_qty_check CHECK (quantity > 0),
  length_mm     numeric(10,2) CONSTRAINT sales_order_line_length_check CHECK (length_mm > 0),
  width_mm      numeric(10,2) CONSTRAINT sales_order_line_width_check CHECK (width_mm > 0),
  weight_kg     numeric(14,3) CONSTRAINT sales_order_line_weight_check CHECK (weight_kg > 0),
  rate          numeric(14,2) CONSTRAINT sales_order_line_rate_check CHECK (rate > 0),
  rate_basis    text CONSTRAINT sales_order_line_basis_check CHECK (rate_basis IN ('per_kg', 'per_piece', 'per_bar', 'per_metre')),
  finish_size   text CONSTRAINT sales_order_line_finish_check CHECK (length(finish_size) <= 40),
  rough_size    text CONSTRAINT sales_order_line_rough_check CHECK (length(rough_size) <= 40),
  light_cut     boolean NOT NULL DEFAULT false,                                  -- S03
  mg_process_id bigint REFERENCES mg_process,
  mg_quantity   numeric(14,3) CONSTRAINT sales_order_line_mgqty_check CHECK (mg_quantity > 0),
  mg_rate       numeric(14,2) CONSTRAINT sales_order_line_mgrate_check CHECK (mg_rate > 0),
  note          text CONSTRAINT sales_order_line_note_check CHECK (length(note) <= 200),
  row_version   bigint NOT NULL DEFAULT 1,
  CONSTRAINT sales_order_line_uq UNIQUE (order_id, line_no) DEFERRABLE,
  CONSTRAINT sales_order_line_fits CHECK (rate_basis IS NULL OR rate_basis_fits(rate_basis, unit, length_mm)),
  CONSTRAINT sales_order_line_mg CHECK ((mg_process_id IS NULL) = (mg_quantity IS NULL) AND (mg_process_id IS NULL) = (mg_rate IS NULL))
);

-- S12: every amendment of a confirmed order: the order before it, whole, with the reason.
CREATE TABLE sales_order_amendment (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id    bigint NOT NULL REFERENCES sales_order,
  seq         smallint NOT NULL,
  reason      text NOT NULL CONSTRAINT sales_order_amendment_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  before      jsonb NOT NULL,
  made_by     bigint REFERENCES app_user,
  made_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_order_amendment_uq UNIQUE (order_id, seq)
);
CREATE TRIGGER sales_order_amendment_no_change BEFORE UPDATE OR DELETE ON sales_order_amendment FOR EACH ROW EXECUTE FUNCTION forbid_delete();

CREATE VIEW sales_order_line_calc AS
SELECT l.*, x.inter_state, a.amount, a.mg_amount, g.gst_rate, t.cgst, t.sgst, t.igst
  FROM erp.sales_order_line l
  JOIN erp.sales_order o ON o.id = l.order_id
  JOIN erp.product p ON p.id = l.product_id
 CROSS JOIN LATERAL (SELECT erp.sales_inter_state(o.customer_site_id, o.delivery_address_id) AS inter_state) x
 CROSS JOIN LATERAL (SELECT erp.po_line_amount(l.rate_basis, l.unit, l.quantity, l.weight_kg, l.length_mm, l.rate) AS amount, coalesce(round(l.mg_quantity * l.mg_rate, 2), 0.00) AS mg_amount) a
 CROSS JOIN LATERAL (SELECT erp.gst_rate_on(p.hsn_id, o.order_date) AS gst_rate) g
 CROSS JOIN LATERAL erp.gst_split(a.amount + a.mg_amount, g.gst_rate, x.inter_state) t;

CREATE FUNCTION sales_order_totals(p_order bigint, OUT taxable numeric, OUT cgst numeric, OUT sgst numeric, OUT igst numeric, OUT round_off numeric, OUT grand_total numeric, OUT complete boolean) LANGUAGE sql STABLE AS $$
  WITH x AS (SELECT amount + mg_amount AS a, coalesce(cgst, 0) AS c, coalesce(sgst, 0) AS s, coalesce(igst, 0) AS i, gst_rate FROM erp.sales_order_line_calc WHERE order_id = p_order)
  SELECT coalesce(sum(a), 0.00), coalesce(sum(c), 0.00), coalesce(sum(s), 0.00), coalesce(sum(i), 0.00),
         round(coalesce(sum(a + c + s + i), 0), 0) - coalesce(sum(a + c + s + i), 0.00), round(coalesce(sum(a + c + s + i), 0), 0),
         count(*) > 0 AND bool_and(a IS NOT NULL AND gst_rate IS NOT NULL) FROM x
$$;

-- H01: what of this plant's credit is used by its open confirmed orders. The challan and the invoice join it in
-- their own step (026): unpaid invoices + challans not yet invoiced + what the open orders still have to send.
CREATE FUNCTION credit_used(p_site bigint, p_except_order bigint DEFAULT NULL) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum((erp.sales_order_totals(o.id)).grand_total), 0.00) FROM erp.sales_order o
   WHERE o.customer_site_id = p_site AND o.status = 'confirmed' AND o.id IS DISTINCT FROM p_except_order
$$;

-- What stops this order being confirmed, in plain words (S02, S03, H01, H03, C07, C09).
CREATE FUNCTION sales_order_problems(p_order bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE o erp.sales_order; s erp.customer_site; c erp.customer; t record; out text[] := '{}'; l record; p text; used numeric;
BEGIN
  SELECT * INTO o FROM erp.sales_order WHERE id = p_order;
  SELECT * INTO s FROM erp.customer_site WHERE id = o.customer_site_id;
  SELECT * INTO c FROM erp.customer WHERE id = s.customer_id;
  IF NOT erp.party_usable_for_new_document('customer', c.id) OR NOT s.is_active THEN out := out || 'This customer (or plant) is not active.'::text; END IF;
  IF c.credit_hold THEN out := out || ('The customer is on credit hold: ' || coalesce(c.credit_hold_reason, '') || ' (H03).'); END IF;
  IF NOT ((btrim(coalesce(o.po_no, '')) <> '' AND o.po_date IS NOT NULL) OR btrim(coalesce(o.verbal_by, '')) <> '') THEN
    out := out || 'Give the customer’s PO number and date, or the name of the person who gave the verbal order (S02).'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.sales_order_line WHERE order_id = p_order) THEN out := out || 'Add at least one line (S02).'::text; END IF;
  FOR l IN SELECT k.*, pr.is_active FROM erp.sales_order_line_calc k JOIN erp.product pr ON pr.id = k.product_id WHERE k.order_id = p_order ORDER BY k.line_no LOOP
    IF l.quantity IS NULL THEN out := out || format('Line %s: give the quantity (S02).', l.line_no); END IF;
    IF l.rate IS NULL OR l.rate_basis IS NULL THEN out := out || format('Line %s: give the rate and its basis (S02).', l.line_no);
    ELSIF l.quantity IS NOT NULL AND l.amount IS NULL THEN out := out || format('Line %s: give the weight, so that its value is known (S02).', l.line_no); END IF;
    IF NOT l.is_active THEN out := out || format('Line %s: this product is not active.', l.line_no); END IF;
    p := erp.sales_size_problem(l.finish_size, l.rough_size, l.light_cut);
    IF p IS NOT NULL THEN out := out || format('Line %s: %s (S03).', l.line_no, p); END IF;
  END LOOP;
  RETURN out;
END $$;

-- H01, C09: null when the credit is enough (or an Owner has approved it), else what is wrong.
CREATE FUNCTION sales_credit_problem(p_order bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE o erp.sales_order; s erp.customer_site; total numeric; used numeric;
BEGIN
  SELECT * INTO o FROM erp.sales_order WHERE id = p_order;
  SELECT * INTO s FROM erp.customer_site WHERE id = o.customer_site_id;
  IF s.no_limit OR s.credit_basis = 'advance' THEN RETURN NULL; END IF;   -- an advance order is stopped at the challan instead (S09)
  total := (erp.sales_order_totals(p_order)).grand_total;
  IF o.credit_approved_by IS NOT NULL AND total <= o.credit_approved_total THEN RETURN NULL; END IF;
  IF s.credit_limit IS NULL THEN RETURN 'No credit limit is set for this customer: set it first, or an Owner approves this order (C09).'; END IF;
  used := erp.credit_used(s.id, p_order);
  IF used + total > s.credit_limit THEN
    RETURN format('This order takes the customer over the credit limit: limit ₹%s, already used ₹%s, this order ₹%s. An Owner must approve it (H01).', s.credit_limit, used, total);
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION sales_order_snapshot(p_order bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT to_jsonb(o) || jsonb_build_object('lines', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.line_no) FROM erp.sales_order_line l WHERE l.order_id = o.id))
    FROM erp.sales_order o WHERE o.id = p_order
$$;

-- What of an order has been sent: the challan step (026) answers it. Until then nothing has.
CREATE FUNCTION sales_order_dispatched(p_order bigint) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;

CREATE FUNCTION sales_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE problems text[]; cp text;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A sales order is never deleted: an Owner cancels it' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('sales.order.create', 'make a sales order');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL OR NEW.credit_approved_by IS NOT NULL OR NEW.advance_released_by IS NOT NULL THEN
      RAISE EXCEPTION 'A sales order starts as a plain draft (S02)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.company_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at) OR (OLD.number IS NOT NULL AND NEW.number IS DISTINCT FROM OLD.number) THEN
    RAISE EXCEPTION 'An order''s number and maker never change (S04)' USING ERRCODE = 'restrict_violation';
  END IF;
  -- S15: closed and cancelled orders are not reopened.
  IF OLD.status IN ('closed', 'short_closed', 'cancelled') THEN
    RAISE EXCEPTION 'This order is %: it is not reopened. Use “Repeat order” (S15).', replace(OLD.status, '_', '-') USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.credit_approved_by IS DISTINCT FROM OLD.credit_approved_by AND NEW.credit_approved_by IS NOT NULL THEN
    PERFORM erp.require_actor('customer.credit.override', 'approve an order above the credit limit');   -- H05
  END IF;
  IF NEW.advance_released_by IS DISTINCT FROM OLD.advance_released_by AND NEW.advance_released_by IS NOT NULL THEN
    PERFORM erp.require_actor('owner', 'release an advance order');   -- S09
    IF btrim(coalesce(NEW.advance_release_reason, '')) = '' THEN RAISE EXCEPTION 'Say why the order is released without its advance (S09)' USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  IF OLD.status = 'confirmed' AND NEW.status = 'confirmed' AND NOT erp.sales_marked('order_amend', OLD.id)
     AND (to_jsonb(NEW) - 'on_hold' - 'hold_reason' - 'advance_released_by' - 'advance_release_reason' - 'credit_approved_by' - 'credit_approved_total' - 'row_version')
         IS DISTINCT FROM (to_jsonb(OLD) - 'on_hold' - 'hold_reason' - 'advance_released_by' - 'advance_release_reason' - 'credit_approved_by' - 'credit_approved_total' - 'row_version') THEN
    RAISE EXCEPTION 'A confirmed order changes only through Amend, with a reason (S12)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.on_hold AND NOT NEW.on_hold THEN PERFORM erp.require_actor('sales.order.create', 'release an order'); END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'confirmed' THEN
      PERFORM erp.require_actor('sales.order.create', 'confirm a sales order');
      problems := erp.sales_order_problems(OLD.id);
      IF NEW.delivery_date IS NULL THEN problems := problems || 'Give the delivery date (S05).'::text; END IF;
      cp := erp.sales_credit_problem(OLD.id);
      IF cp IS NOT NULL THEN problems := problems || cp; END IF;
      IF cardinality(problems) > 0 THEN RAISE EXCEPTION 'The order cannot be confirmed yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation'; END IF;
    ELSIF NEW.status = 'cancelled' THEN
      -- A draft is given up by its maker's side; a confirmed order is cancelled by an Owner only (S13).
      IF OLD.status = 'confirmed' THEN PERFORM erp.require_actor('owner', 'cancel a sales order'); END IF;
      IF btrim(coalesce(NEW.status_reason, '')) = '' THEN RAISE EXCEPTION 'Give a reason for cancelling (S13)' USING ERRCODE = 'restrict_violation'; END IF;
      IF erp.sales_order_dispatched(OLD.id) THEN RAISE EXCEPTION 'Goods have been sent on this order: short-close it instead (S14)' USING ERRCODE = 'restrict_violation'; END IF;
    ELSIF NEW.status = 'short_closed' THEN
      IF NOT erp.sales_order_dispatched(OLD.id) THEN RAISE EXCEPTION 'Nothing has been sent on this order: an Owner cancels it instead (S14)' USING ERRCODE = 'restrict_violation'; END IF;
      IF btrim(coalesce(NEW.status_reason, '')) = '' THEN RAISE EXCEPTION 'Give a reason for short-closing (S14)' USING ERRCODE = 'restrict_violation'; END IF;
    ELSIF NEW.status = 'closed' THEN
      IF NOT erp.sales_order_dispatched(OLD.id) THEN RAISE EXCEPTION 'An order closes only after its goods have been sent' USING ERRCODE = 'restrict_violation'; END IF;
    ELSE
      RAISE EXCEPTION 'A % order cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_order_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_order FOR EACH ROW EXECUTE FUNCTION sales_order_guard();
CREATE TRIGGER zz_sales_order_row_version BEFORE UPDATE ON sales_order FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION sales_order_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o erp.sales_order;
BEGIN
  SELECT * INTO o FROM erp.sales_order WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END FOR UPDATE;
  IF o.status <> 'draft' AND NOT (o.status = 'confirmed' AND erp.sales_marked('order_amend', o.id)) THEN
    RAISE EXCEPTION 'The lines of a % order change only through Amend (S12)', replace(o.status, '_', '-') USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER sales_order_line_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_order_line FOR EACH ROW EXECUTE FUNCTION sales_order_line_guard();
CREATE TRIGGER zz_sales_order_line_row_version BEFORE UPDATE ON sales_order_line FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 5. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('sales_settings');
SELECT erp.enable_audit('customer_dispatch_rule');
SELECT erp.enable_audit('mg_process');
SELECT erp.enable_audit('quotation');
SELECT erp.enable_audit('quotation_line');
SELECT erp.enable_audit('quotation_revision', ARRAY['snapshot']);
SELECT erp.enable_audit('sales_order');
SELECT erp.enable_audit('sales_order_line');
SELECT erp.enable_audit('sales_order_amendment', ARRAY['before']);

GRANT SELECT, UPDATE ON sales_settings TO erp_app;
GRANT SELECT, INSERT, UPDATE ON customer_dispatch_rule, mg_process, quotation, sales_order TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON quotation_line, sales_order_line TO erp_app;
GRANT SELECT, INSERT ON quotation_revision, sales_order_amendment TO erp_app;
GRANT SELECT ON quotation_line_calc, sales_order_line_calc TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
