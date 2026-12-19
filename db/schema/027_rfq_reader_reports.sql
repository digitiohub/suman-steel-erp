-- =============================================================================
-- 027 — Makes, Vendor RFQ, pipeline and sales reports (Phase 4a2)
--
-- Rules: docs/blueprint/Sales.md E10 (alternatives), E12, E13; the owner's decisions of 13 and 28 Nov 2026
-- (Quotation_Module_Design, CRM_Design, Vendor RFQ).
--   * any line may be offered in 2 or 3 makes, each with its own rate. The totals use the first make; options are never
--     added together. On acceptance the customer's make of each such line is recorded: only that one goes to the order.
--   * a Vendor RFQ asks vendors or brokers for a rate. LANDED ₹/kg = the rate per kg (a rate per piece ÷ the piece's
--     weight) + brokerage % + freight per kg from the delivery point (not set: not added, and said so).
--   * the chosen reply's landed cost is the line's cost for the margin check while the vendor's validity lasts,
--     ahead of the stock value and the last purchase order.
--   * the customer's name, our selling rate and other vendors' names are never in what a vendor reads
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Permission, lists and settings
-- -----------------------------------------------------------------------------
UPDATE permission SET sort_order = sort_order + 1 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'sales.settings.edit');
INSERT INTO permission (key, description, "group", sort_order)
SELECT 'sales.rfq.create', 'Ask vendors for rates (RFQ), enter their replies and choose one', "group", sort_order + 1 FROM permission WHERE key = 'sales.settings.edit';
INSERT INTO role_permission (role_id, permission_key) SELECT id, 'sales.rfq.create' FROM role WHERE key IN ('owner', 'accounts', 'sales', 'purchase');

ALTER TABLE list_entry DROP CONSTRAINT list_entry_list_check;
ALTER TABLE list_entry ADD CONSTRAINT list_entry_list_check
  CHECK (list IN ('customer_category', 'contact_designation', 'vendor_type', 'vehicle_type', 'enquiry_source', 'lost_reason', 'steel_condition'));
INSERT INTO list_entry (list, name, sort_order) VALUES ('steel_condition', 'VD route', 1), ('steel_condition', 'ESR', 2), ('steel_condition', 'Annealed', 3), ('steel_condition', 'Hardened & tempered', 4);

INSERT INTO number_series (key, name, prefix_pattern, restarts_yearly, padding, max_length, document_types, sort_order)
SELECT 'vendor_rfq', 'Vendor RFQ', 'RFQ/{fy}/', restarts_yearly, padding, max_length, ARRAY['vendor_rfq'], sort_order FROM number_series WHERE key = 'quotation';

-- A regular customer with no enquiry, quotation or call for this many days is on the salesperson's list (CRM_Design).
ALTER TABLE sales_settings ADD COLUMN silent_days smallint NOT NULL DEFAULT 90 CONSTRAINT sales_settings_silent_check CHECK (silent_days BETWEEN 7 AND 1000);

-- What the Owner paid for Google Ads, or another source, in a month.
CREATE TABLE ads_spend (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id   smallint NOT NULL REFERENCES company,
  source_id    bigint NOT NULL REFERENCES list_entry,
  month        date NOT NULL CONSTRAINT ads_spend_month_check CHECK (extract(day FROM month) = 1),
  amount       numeric(14,2) NOT NULL CONSTRAINT ads_spend_amount_check CHECK (amount >= 0),
  updated_by   bigint REFERENCES app_user,
  row_version  bigint NOT NULL DEFAULT 1,
  CONSTRAINT ads_spend_uq UNIQUE (company_id, source_id, month)
);
CREATE TRIGGER ads_spend_guard BEFORE INSERT OR UPDATE ON ads_spend FOR EACH ROW EXECUTE FUNCTION sales_settings_guard();
CREATE TRIGGER ads_spend_no_delete BEFORE DELETE ON ads_spend FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_ads_spend_row_version BEFORE UPDATE ON ads_spend FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- Where a vendor hands the goods over, and what it costs per kg to bring them to Vasai. Empty: "freight not set".
CREATE TABLE delivery_point (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name           text NOT NULL CONSTRAINT delivery_point_name_check CHECK (btrim(name) <> '' AND name = btrim(name) AND length(name) <= 80),
  freight_per_kg numeric(10,2) CONSTRAINT delivery_point_freight_check CHECK (freight_per_kg >= 0),
  is_active      boolean NOT NULL DEFAULT true,
  row_version    bigint NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX delivery_point_name_uq ON delivery_point (lower(name));
INSERT INTO delivery_point (name, freight_per_kg) VALUES ('Ex-Taloja', NULL), ('Ex-works vendor', NULL), ('Door delivery', 0);
-- A broker's usual brokerage (a broker is a vendor of the type "Broker", V05).
CREATE TABLE broker_terms (
  vendor_id      bigint PRIMARY KEY REFERENCES vendor,
  brokerage_pct  numeric(5,2) NOT NULL CONSTRAINT broker_terms_pct_check CHECK (brokerage_pct BETWEEN 0 AND 20),
  row_version    bigint NOT NULL DEFAULT 1
);
CREATE FUNCTION rfq_list_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('sales.rfq.create', 'change delivery points and brokerage');
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_point_guard BEFORE INSERT OR UPDATE ON delivery_point FOR EACH ROW EXECUTE FUNCTION rfq_list_guard();
CREATE TRIGGER delivery_point_no_delete BEFORE DELETE ON delivery_point FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_delivery_point_row_version BEFORE UPDATE ON delivery_point FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER broker_terms_guard BEFORE INSERT OR UPDATE ON broker_terms FOR EACH ROW EXECUTE FUNCTION rfq_list_guard();
CREATE TRIGGER broker_terms_no_delete BEFORE DELETE ON broker_terms FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_broker_terms_row_version BEFORE UPDATE ON broker_terms FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 2. The RFQ: what is asked, who is asked, and their replies
-- -----------------------------------------------------------------------------
CREATE TABLE rfq (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id         smallint NOT NULL REFERENCES company,
  number             text NOT NULL CONSTRAINT rfq_number_key UNIQUE,                  -- RFQ/26-27/0001
  document_number_id bigint NOT NULL REFERENCES document_number,
  enquiry_id         bigint REFERENCES enquiry,
  status             text NOT NULL DEFAULT 'open' CONSTRAINT rfq_status_check CHECK (status IN ('open', 'closed')),
  status_reason      text CONSTRAINT rfq_reason_check CHECK (length(status_reason) <= 500),
  created_by         bigint NOT NULL REFERENCES app_user,
  created_at         timestamptz NOT NULL DEFAULT now(),
  row_version        bigint NOT NULL DEFAULT 1,
  CONSTRAINT rfq_closed CHECK (status = 'open' OR btrim(coalesce(status_reason, '')) <> '')
);
CREATE INDEX rfq_enquiry_ix ON rfq (enquiry_id) WHERE enquiry_id IS NOT NULL;
CREATE TABLE rfq_line (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rfq_id           bigint NOT NULL REFERENCES rfq,
  line_no          smallint NOT NULL CONSTRAINT rfq_line_no_check CHECK (line_no BETWEEN 1 AND 200),
  grade_id         bigint NOT NULL REFERENCES grade,
  shape_code       text NOT NULL REFERENCES shape,
  dims             jsonb NOT NULL,
  unit             text NOT NULL DEFAULT 'pcs' CONSTRAINT rfq_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm')),
  quantity         numeric(14,3) NOT NULL CONSTRAINT rfq_line_qty_check CHECK (quantity > 0),
  piece_weight_kg  numeric(14,3),                                                   -- worked out, for a rate per piece
  weight_kg        numeric(14,3),
  make_wanted      text CONSTRAINT rfq_line_make_check CHECK (length(make_wanted) <= 80),
  condition_wanted text CONSTRAINT rfq_line_condition_check CHECK (length(condition_wanted) <= 80),
  chosen_reply_id  bigint,
  choice_reason    text CONSTRAINT rfq_line_reason_check CHECK (length(choice_reason) <= 500),
  chosen_by        bigint REFERENCES app_user,
  chosen_at        timestamptz,
  row_version      bigint NOT NULL DEFAULT 1,
  CONSTRAINT rfq_line_uq UNIQUE (rfq_id, line_no),
  CONSTRAINT rfq_line_chosen CHECK (num_nonnulls(chosen_reply_id, chosen_by, chosen_at) IN (0, 3))
);
CREATE TABLE rfq_vendor (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rfq_id        bigint NOT NULL REFERENCES rfq,
  vendor_id     bigint NOT NULL REFERENCES vendor,
  asked_at      timestamptz,
  asked_via     text CONSTRAINT rfq_vendor_via_check CHECK (asked_via IN ('email', 'whatsapp', 'hand', 'other')),
  status        text NOT NULL DEFAULT 'waiting' CONSTRAINT rfq_vendor_status_check CHECK (status IN ('waiting', 'replied', 'not_available')),
  vendor_ref    text CONSTRAINT rfq_vendor_ref_check CHECK (length(vendor_ref) <= 100),        -- the vendor's own quotation number
  reply_text    text CONSTRAINT rfq_vendor_text_check CHECK (length(reply_text) <= 10000),
  replied_at    timestamptz,
  row_version   bigint NOT NULL DEFAULT 1,
  CONSTRAINT rfq_vendor_uq UNIQUE (rfq_id, vendor_id),
  CONSTRAINT rfq_vendor_replied CHECK ((status = 'waiting') = (replied_at IS NULL))
);
CREATE TABLE rfq_reply (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  rfq_vendor_id     bigint NOT NULL REFERENCES rfq_vendor,
  rfq_line_id       bigint NOT NULL REFERENCES rfq_line,
  rate              numeric(14,2) NOT NULL CONSTRAINT rfq_reply_rate_check CHECK (rate > 0),
  rate_basis        text NOT NULL CONSTRAINT rfq_reply_basis_check CHECK (rate_basis IN ('per_kg', 'per_piece')),
  make              text CONSTRAINT rfq_reply_make_check CHECK (length(make) <= 80),
  condition         text CONSTRAINT rfq_reply_condition_check CHECK (length(condition) <= 80),
  payment_days      smallint CONSTRAINT rfq_reply_days_check CHECK (payment_days BETWEEN 0 AND 365),     -- shown, not priced
  brokerage_pct     numeric(5,2) CONSTRAINT rfq_reply_brokerage_check CHECK (brokerage_pct BETWEEN 0 AND 20),
  delivery_point_id bigint REFERENCES delivery_point,
  valid_until       date,
  freight_per_kg    numeric(10,2),                          -- as it was when the reply was entered
  rate_per_kg       numeric(14,2),
  landed_per_kg     numeric(14,2),
  created_by        bigint NOT NULL REFERENCES app_user,
  created_at        timestamptz NOT NULL DEFAULT now(),
  row_version       bigint NOT NULL DEFAULT 1,
  CONSTRAINT rfq_reply_uq UNIQUE (rfq_vendor_id, rfq_line_id)
);
ALTER TABLE rfq_line ADD CONSTRAINT rfq_line_chosen_fk FOREIGN KEY (chosen_reply_id) REFERENCES rfq_reply;

CREATE FUNCTION rfq_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('sales.rfq.create', 'make or change a Vendor RFQ');
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'closed' THEN RAISE EXCEPTION 'A closed RFQ never changes' USING ERRCODE = 'restrict_violation'; END IF;
    IF (to_jsonb(NEW) - 'status' - 'status_reason' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'status_reason' - 'row_version') THEN
      RAISE EXCEPTION 'An RFQ keeps its number and its enquiry' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rfq_guard BEFORE INSERT OR UPDATE ON rfq FOR EACH ROW EXECUTE FUNCTION rfq_guard();

CREATE FUNCTION rfq_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE w erp.quotation_line; q erp.quotation; low numeric; r erp.rfq_reply;
BEGIN
  PERFORM erp.require_actor('sales.rfq.create', 'make or change a Vendor RFQ');
  IF (SELECT status FROM erp.rfq WHERE id = NEW.rfq_id) <> 'open' THEN RAISE EXCEPTION 'A closed RFQ never changes' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.chosen_reply_id IS NOT NULL THEN RAISE EXCEPTION 'A reply is chosen after it came' USING ERRCODE = 'restrict_violation'; END IF;
    -- The same weight as on a quotation line (the same function).
    SELECT company_id INTO q.company_id FROM erp.rfq WHERE id = NEW.rfq_id;
    q.quote_date := erp.today_ist();
    w := jsonb_populate_record(NULL::erp.quotation_line, jsonb_build_object('grade_id', NEW.grade_id, 'shape_code', NEW.shape_code, 'dims', NEW.dims, 'unit', NEW.unit, 'quantity', NEW.quantity, 'mg', false, 'light_cut', false));
    w := erp.quotation_line_fill(w, q);
    NEW.dims := w.dims; NEW.piece_weight_kg := w.piece_weight_kg; NEW.weight_kg := w.weight_kg;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'chosen_reply_id' - 'choice_reason' - 'chosen_by' - 'chosen_at' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'chosen_reply_id' - 'choice_reason' - 'chosen_by' - 'chosen_at' - 'row_version') THEN
    RAISE EXCEPTION 'What was asked never changes: make a new RFQ' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.chosen_reply_id IS NOT NULL THEN
    SELECT * INTO r FROM erp.rfq_reply WHERE id = NEW.chosen_reply_id;
    IF r.rfq_line_id IS DISTINCT FROM NEW.id THEN RAISE EXCEPTION 'This reply is for another line' USING ERRCODE = 'restrict_violation'; END IF;
    IF r.landed_per_kg IS NULL THEN RAISE EXCEPTION 'The cost per kg of this reply cannot be worked out: the piece has no weight' USING ERRCODE = 'restrict_violation'; END IF;
    IF r.valid_until IS NULL THEN RAISE EXCEPTION 'Enter until when the vendor holds this rate, then choose it' USING ERRCODE = 'restrict_violation'; END IF;
    SELECT min(x.landed_per_kg) INTO low FROM erp.rfq_reply x WHERE x.rfq_line_id = NEW.id;
    IF r.landed_per_kg > low AND btrim(coalesce(NEW.choice_reason, '')) = '' THEN
      RAISE EXCEPTION 'This is not the lowest cost (₹% per kg is): write why it is chosen', low USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rfq_line_guard BEFORE INSERT OR UPDATE ON rfq_line FOR EACH ROW EXECUTE FUNCTION rfq_line_guard();

CREATE FUNCTION rfq_vendor_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v erp.vendor;
BEGIN
  PERFORM erp.require_actor('sales.rfq.create', 'ask a vendor for rates');
  IF (SELECT status FROM erp.rfq WHERE id = NEW.rfq_id) <> 'open' THEN RAISE EXCEPTION 'A closed RFQ never changes' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO v FROM erp.vendor WHERE id = NEW.vendor_id;
    IF v.status <> 'active' THEN RAISE EXCEPTION 'Vendor % is %', v.legal_name, v.status USING ERRCODE = 'restrict_violation'; END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.list_entry t WHERE t.id = ANY (v.type_ids) AND t.uses && ARRAY['material_purchase', 'broker']) THEN
      RAISE EXCEPTION '% is neither a supplier nor a broker', v.legal_name USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF (NEW.rfq_id, NEW.vendor_id) IS DISTINCT FROM (OLD.rfq_id, OLD.vendor_id) THEN
    RAISE EXCEPTION 'A reply stays with the vendor who was asked' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rfq_vendor_guard BEFORE INSERT OR UPDATE ON rfq_vendor FOR EACH ROW EXECUTE FUNCTION rfq_vendor_guard();

CREATE FUNCTION rfq_reply_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l erp.rfq_line;
BEGIN
  PERFORM erp.require_actor('sales.rfq.create', 'enter a vendor''s reply');
  SELECT * INTO l FROM erp.rfq_line WHERE id = NEW.rfq_line_id;
  IF l.rfq_id <> (SELECT rfq_id FROM erp.rfq_vendor WHERE id = NEW.rfq_vendor_id) THEN RAISE EXCEPTION 'This line is of another RFQ' USING ERRCODE = 'restrict_violation'; END IF;
  IF (SELECT status FROM erp.rfq WHERE id = l.rfq_id) <> 'open' THEN RAISE EXCEPTION 'A closed RFQ never changes' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF l.chosen_reply_id = OLD.id AND (NEW.rate, NEW.rate_basis, NEW.brokerage_pct, NEW.delivery_point_id) IS DISTINCT FROM (OLD.rate, OLD.rate_basis, OLD.brokerage_pct, OLD.delivery_point_id) THEN
      RAISE EXCEPTION 'This reply is chosen: choose another one first' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  SELECT freight_per_kg INTO NEW.freight_per_kg FROM erp.delivery_point WHERE id = NEW.delivery_point_id;
  NEW.rate_per_kg := round(CASE NEW.rate_basis WHEN 'per_kg' THEN NEW.rate ELSE NEW.rate / nullif(l.piece_weight_kg, 0) END, 2);
  NEW.landed_per_kg := round(CASE NEW.rate_basis WHEN 'per_kg' THEN NEW.rate ELSE NEW.rate / nullif(l.piece_weight_kg, 0) END * (1 + coalesce(NEW.brokerage_pct, 0) / 100) + coalesce(NEW.freight_per_kg, 0), 2);
  RETURN NEW;
END $$;
CREATE TRIGGER rfq_reply_guard BEFORE INSERT OR UPDATE ON rfq_reply FOR EACH ROW EXECUTE FUNCTION rfq_reply_guard();
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['rfq', 'rfq_line', 'rfq_vendor', 'rfq_reply'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.forbid_document_delete()', t || '_no_delete', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.bump_row_version()', 'zz_' || t || '_row_version', t);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Makes on a quotation line (E10), and the cost of the chosen reply (E12)
-- -----------------------------------------------------------------------------
-- options: the 2nd and 3rd make, [{"make": "…", "rate": "…", "amount": "…"}]; the amount is worked out here.
ALTER TABLE quotation_line ADD COLUMN options jsonb NOT NULL DEFAULT '[]'
  CONSTRAINT quotation_line_options_check CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) <= 2);
ALTER TABLE quotation_line ADD COLUMN rfq_line_id bigint REFERENCES rfq_line;
-- The make the customer took, by line: {"3": 2} = line 3, the second make. Lines not named: the first make.
ALTER TABLE quotation ADD COLUMN accepted_makes jsonb NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION quotation_step_columns() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['status', 'number', 'document_number_id', 'prepared_at', 'sent_at', 'sent_by', 'sent_via', 'sent_to', 'accepted_on', 'accepted_by_name', 'customer_po_ref', 'accepted_makes',
               'lost_reason_id', 'competitor_rate', 'status_reason', 'revision', 'row_version', 'words_allowed_by', 'words_allowed_reason']
$$;

ALTER FUNCTION quotation_line_fill(quotation_line, quotation) RENAME TO quotation_line_fill_one_make;
CREATE FUNCTION quotation_line_fill(l erp.quotation_line, q erp.quotation) RETURNS erp.quotation_line LANGUAGE plpgsql STABLE AS $$
DECLARE len numeric;
BEGIN
  l := erp.quotation_line_fill_one_make(l, q);
  len := (coalesce(l.rough_dims, l.dims)->>'length')::numeric;
  SELECT coalesce(jsonb_agg(jsonb_build_object('make', nullif(btrim(coalesce(o->>'make', '')), ''), 'rate', nullif(o->>'rate', '')::numeric(14,2)::text,
                                               'amount', erp.po_line_amount(l.rate_basis, l.unit, l.quantity, l.weight_kg, len, nullif(o->>'rate', '')::numeric(14,2))::text) ORDER BY n), '[]')
    INTO l.options FROM jsonb_array_elements(coalesce(l.options, '[]')) WITH ORDINALITY x(o, n);
  -- The same enquiry asked vendors for this size, finished or rough, and one reply was chosen: that is its cost.
  l.rfq_line_id := (SELECT rl.id FROM erp.rfq_line rl JOIN erp.rfq r ON r.id = rl.rfq_id
                     WHERE r.enquiry_id = q.enquiry_id AND rl.chosen_reply_id IS NOT NULL AND rl.grade_id = l.grade_id AND rl.shape_code = l.shape_code AND rl.dims IN (l.dims, l.rough_dims)
                     ORDER BY rl.chosen_at DESC LIMIT 1);
  RETURN l;
END $$;

ALTER FUNCTION quotation_line_problem(quotation_line, quotation) RENAME TO quotation_line_problem_one_make;
CREATE FUNCTION quotation_line_problem(l erp.quotation_line, q erp.quotation) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE p jsonb := erp.quotation_line_problem_one_make(l, q); makes text[];
BEGIN
  IF p IS NOT NULL OR jsonb_array_length(l.options) = 0 THEN RETURN p; END IF;
  SELECT array_agg(lower(m)) INTO makes FROM (SELECT l.make UNION ALL SELECT o->>'make' FROM jsonb_array_elements(l.options) o) x(m);
  IF array_position(makes, NULL) IS NOT NULL THEN RETURN jsonb_build_object('field', 'make', 'message', 'Write the make of every option (E10).'); END IF;
  IF cardinality(makes) <> (SELECT count(DISTINCT m) FROM unnest(makes) m) THEN RETURN jsonb_build_object('field', 'make', 'message', 'The same make is offered twice.'); END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(l.options) o WHERE o->>'rate' IS NULL OR (o->>'rate')::numeric <= 0) THEN RETURN jsonb_build_object('field', 'rate', 'message', 'Enter the rate of every make.'); END IF;
  RETURN NULL;
END $$;

-- Accepted: each line with the make the customer took. Before that: as offered, the first make in the line itself.
CREATE OR REPLACE FUNCTION quotation_lines_of(p_quotation bigint) RETURNS erp.quotation_line[] LANGUAGE plpgsql STABLE AS $$
DECLARE l erp.quotation_line; out_ erp.quotation_line[] := '{}'; picks jsonb; st text; o jsonb;
BEGIN
  SELECT status, accepted_makes INTO st, picks FROM erp.quotation WHERE id = p_quotation;
  FOR l IN SELECT * FROM erp.quotation_line WHERE quotation_id = p_quotation ORDER BY line_no LOOP
    IF st = 'accepted' THEN
      o := l.options -> (coalesce((picks->>l.line_no::text)::int, 1) - 2);
      IF coalesce((picks->>l.line_no::text)::int, 1) > 1 THEN l.make := o->>'make'; l.rate := (o->>'rate')::numeric; l.material_amount := (o->>'amount')::numeric; END IF;
      l.options := '[]';
    END IF;
    out_ := out_ || l;
  END LOOP;
  RETURN out_;
END $$;

ALTER FUNCTION quotation_line_json(quotation_line) RENAME TO quotation_line_json_one_make;
CREATE FUNCTION quotation_line_json(l erp.quotation_line) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT erp.quotation_line_json_one_make(l) || jsonb_build_object('options', l.options)
$$;
ALTER FUNCTION quotation_document(bigint) RENAME TO quotation_document_as_offered;
CREATE FUNCTION quotation_document(p_quotation bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT erp.quotation_document_as_offered(p_quotation)
      || jsonb_build_object('lines', (SELECT coalesce(jsonb_agg(erp.quotation_line_json(l) ORDER BY l.line_no), '[]') FROM unnest(erp.quotation_lines_of(p_quotation)) l))
$$;

-- E13 reads the other makes too.
ALTER FUNCTION quotation_confidential(bigint) RENAME TO quotation_confidential_one_make;
CREATE FUNCTION quotation_confidential(p_quotation bigint) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT array(SELECT unnest(erp.quotation_confidential_one_make(p_quotation)) UNION
    SELECT w FROM erp.quotation q JOIN erp.sales_settings st ON st.company_id = q.company_id CROSS JOIN LATERAL unnest(st.confidential_words) w
      JOIN erp.quotation_line l ON l.quotation_id = q.id CROSS JOIN LATERAL jsonb_array_elements(l.options) o
     WHERE q.id = p_quotation AND btrim(w) <> '' AND o->>'make' ~* ('(^|[^[:alnum:]])' || regexp_replace(btrim(w), '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || '([^[:alnum:]]|$)') ORDER BY 1)
$$;

CREATE OR REPLACE FUNCTION quotation_line_cost(l erp.quotation_line, OUT cost numeric, OUT source text) LANGUAGE plpgsql STABLE AS $$
BEGIN
  SELECT r.landed_per_kg, 'rfq' INTO cost, source FROM erp.rfq_line rl JOIN erp.rfq_reply r ON r.id = rl.chosen_reply_id WHERE rl.id = l.rfq_line_id AND r.valid_until >= erp.today_ist();
  IF cost IS NULL THEN SELECT * INTO cost, source FROM erp.product_cost_per_kg(l.product_id); END IF;
END $$;
CREATE OR REPLACE FUNCTION cost_source_words(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT CASE p WHEN 'stock' THEN 'stock' WHEN 'rfq' THEN 'the Vendor RFQ' ELSE 'the last purchase order' END $$;

-- The margin of a line with several makes is that of the cheapest one: the Owners hear of the worst case.
ALTER FUNCTION quotation_margins(quotation_line[], smallint) RENAME TO quotation_margins_one_make;
CREATE FUNCTION quotation_margins(p_lines erp.quotation_line[], p_company smallint)
RETURNS TABLE (line_no smallint, cost_per_kg numeric, cost_source text, cost_amount numeric, sell_amount numeric, margin_pct numeric, low boolean) LANGUAGE plpgsql STABLE AS $$
DECLARE l erp.quotation_line; ls erp.quotation_line[] := '{}';
BEGIN
  FOREACH l IN ARRAY p_lines LOOP
    l.material_amount := least(l.material_amount, (SELECT min((o->>'amount')::numeric) FROM jsonb_array_elements(l.options) o));
    ls := ls || l;
  END LOOP;
  RETURN QUERY SELECT * FROM erp.quotation_margins_one_make(ls, p_company);
END $$;

-- On acceptance every line offered in several makes has the customer's choice.
CREATE FUNCTION quotation_accept_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; n int;
BEGIN
  IF NEW.status <> 'accepted' AND NEW.accepted_makes <> '{}' THEN RAISE EXCEPTION 'The makes are chosen when the customer accepts (E10)' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.status = 'accepted' AND OLD.status = 'sent' THEN
    FOR l IN SELECT line_no, jsonb_array_length(options) AS more FROM erp.quotation_line WHERE quotation_id = NEW.id AND options <> '[]' ORDER BY line_no LOOP
      n := (NEW.accepted_makes->>l.line_no::text)::int;
      IF n IS NULL OR n < 1 OR n > l.more + 1 THEN RAISE EXCEPTION 'Line %: choose the make the customer took (E10)', l.line_no USING ERRCODE = 'restrict_violation'; END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(NEW.accepted_makes) k WHERE NOT EXISTS (SELECT 1 FROM erp.quotation_line x WHERE x.quotation_id = NEW.id AND x.line_no::text = k AND x.options <> '[]')) THEN
      RAISE EXCEPTION 'A make is chosen only on a line offered in several makes' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER quotation_accept_guard BEFORE UPDATE ON quotation FOR EACH ROW EXECUTE FUNCTION quotation_accept_guard();

-- -----------------------------------------------------------------------------
-- 4. Silent customers: active, dealt with before, and nothing since
-- -----------------------------------------------------------------------------
CREATE FUNCTION silent_customers(p_today date) RETURNS TABLE (customer_id bigint, last_contact date, salesperson_id bigint) LANGUAGE sql STABLE AS $$
  SELECT c.id, x.last, coalesce(x.sp, c.sales_person_id) FROM erp.customer c
   CROSS JOIN LATERAL (
     SELECT max((t.at AT TIME ZONE 'Asia/Kolkata')::date) AS last, (array_agg(t.sp ORDER BY t.at DESC) FILTER (WHERE t.sp IS NOT NULL))[1] AS sp, bool_or(t.trade) AS trade FROM (
       SELECT e.received_at AS at, e.salesperson_id AS sp, true AS trade FROM erp.enquiry e WHERE e.customer_id = c.id
       UNION ALL SELECT coalesce(q.sent_at, q.created_at), q.salesperson_id, true FROM erp.quotation q WHERE q.customer_id = c.id
       UNION ALL SELECT a.happened_at, a.created_by, false FROM erp.crm_activity a WHERE a.customer_id = c.id AND a.kind <> 'system') t) x
   WHERE c.status = 'active' AND x.trade AND x.last < p_today - (SELECT min(silent_days) FROM erp.sales_settings)
$$;

-- -----------------------------------------------------------------------------
-- 5. Audit and access
-- -----------------------------------------------------------------------------
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['ads_spend', 'delivery_point', 'broker_terms', 'rfq', 'rfq_line', 'rfq_vendor', 'rfq_reply'] LOOP
    PERFORM erp.enable_audit(t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON erp.%I TO erp_app', t);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE ads_spend_id_seq, delivery_point_id_seq, rfq_id_seq, rfq_line_id_seq, rfq_vendor_id_seq, rfq_reply_id_seq TO erp_app;
