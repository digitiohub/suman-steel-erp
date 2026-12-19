-- =============================================================================
-- 042 — Selling scrap, and cutting the customer's own material (Phases 4c and 5)
--
-- Rules: docs/blueprint/Operations.md RM06 (scrap is sold on a scrap challan and invoice, which lowers scrap stock),
--        CT13 and CT11 (the customer's own bars come in on their challan, are cut, and go back with the leftover; the
--        invoice carries the cutting charge only); docs/blueprint/Sales.md I01, L16.
-- Links: both are kinds of the one delivery challan (030), so they take the shared number and make their invoice the
-- same way. 030 and 035 call the challan_extra_* functions; this file fills them in. The customer's material is in its
-- own tables and never in stock_movement: it is not our stock and has no value (CT13).
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Scrap sold by the kilogram from a family (RM06)
-- -----------------------------------------------------------------------------
-- [PENDING RM06-CA] the HSN of each family and its GST (TCS, TDS or reverse charge on scrap) wait for the CA.
ALTER TABLE scrap_family ADD COLUMN hsn_id bigint REFERENCES hsn_code;
ALTER TABLE scrap_movement ADD COLUMN challan_id bigint REFERENCES delivery_challan;

CREATE TABLE challan_scrap_line (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  challan_id   bigint NOT NULL REFERENCES delivery_challan,
  family       text NOT NULL REFERENCES scrap_family,
  kg           numeric(14,3) NOT NULL CONSTRAINT challan_scrap_line_kg_check CHECK (kg > 0),
  rate         numeric(14,2) NOT NULL CONSTRAINT challan_scrap_line_rate_check CHECK (rate > 0),
  row_version  bigint NOT NULL DEFAULT 1,
  CONSTRAINT challan_scrap_line_uq UNIQUE (challan_id, family)
);

-- -----------------------------------------------------------------------------
-- 2. The customer's own material (CT13)
-- -----------------------------------------------------------------------------
CREATE TABLE customer_material (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id         smallint NOT NULL REFERENCES company,
  customer_site_id   bigint NOT NULL REFERENCES customer_site,
  their_challan_no   text NOT NULL CONSTRAINT customer_material_challan_check CHECK (btrim(their_challan_no) <> '' AND length(their_challan_no) <= 40),
  their_challan_date date,
  received_on        date NOT NULL,
  note               text CONSTRAINT customer_material_note_check CHECK (length(note) <= 300),
  created_by         bigint NOT NULL REFERENCES app_user,
  created_at         timestamptz NOT NULL DEFAULT now(),
  row_version        bigint NOT NULL DEFAULT 1,
  CONSTRAINT customer_material_challan_uq UNIQUE (customer_site_id, their_challan_no)
);
CREATE TABLE customer_material_line (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_id   bigint NOT NULL REFERENCES customer_material,
  line_no      smallint NOT NULL,
  grade        text NOT NULL CONSTRAINT customer_material_line_grade_check CHECK (btrim(grade) <> '' AND length(grade) <= 60),   -- as the customer names it
  size         text NOT NULL CONSTRAINT customer_material_line_size_check CHECK (btrim(size) <> '' AND length(size) <= 80),
  pieces       integer NOT NULL CONSTRAINT customer_material_line_pieces_check CHECK (pieces >= 1),
  weight_kg    numeric(14,3) NOT NULL CONSTRAINT customer_material_line_weight_check CHECK (weight_kg > 0),
  rack_id      bigint REFERENCES rack,                                             -- where it is kept
  -- the cutting: every figure from the scale, once
  cut_size     text CONSTRAINT customer_material_line_cut_size_check CHECK (length(cut_size) <= 80),
  cut_pieces   integer CONSTRAINT customer_material_line_cut_pieces_check CHECK (cut_pieces >= 1),
  cut_kg       numeric(14,3) CONSTRAINT customer_material_line_cut_kg_check CHECK (cut_kg > 0),
  left_kg      numeric(14,3) CONSTRAINT customer_material_line_left_check CHECK (left_kg >= 0),
  charge       numeric(14,2) CONSTRAINT customer_material_line_charge_check CHECK (charge >= 0),   -- CT11: ₹ for the cutting
  cut_by       bigint REFERENCES app_user,
  cut_at       timestamptz,
  row_version  bigint NOT NULL DEFAULT 1,
  CONSTRAINT customer_material_line_uq UNIQUE (receipt_id, line_no),
  CONSTRAINT customer_material_line_cut CHECK (num_nonnulls(cut_size, cut_pieces, cut_kg, left_kg, charge, cut_at) IN (0, 6)),
  CONSTRAINT customer_material_line_kg CHECK (cut_kg IS NULL OR cut_kg + left_kg <= weight_kg)
);
-- A line goes back whole: its cut pieces and what is left of it, on one challan.
CREATE TABLE challan_own_line (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  challan_id   bigint NOT NULL REFERENCES delivery_challan,
  material_id  bigint NOT NULL REFERENCES customer_material_line,
  row_version  bigint NOT NULL DEFAULT 1,
  CONSTRAINT challan_own_line_uq UNIQUE (challan_id, material_id)
);
CREATE INDEX challan_own_line_material_ix ON challan_own_line (material_id);

-- The challan a customer's line went back on, if any.
CREATE FUNCTION own_material_challan(p_line bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT c.id FROM erp.challan_own_line x JOIN erp.delivery_challan c ON c.id = x.challan_id WHERE x.material_id = p_line AND c.status <> 'cancelled' ORDER BY c.id DESC LIMIT 1
$$;

CREATE FUNCTION customer_material_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Material received from a customer is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_TABLE_NAME = 'customer_material' THEN
    PERFORM erp.require_actor('sales.delivery.create', 'receive a customer''s material');
    IF TG_OP = 'INSERT' AND NEW.received_on > erp.today_ist() THEN RAISE EXCEPTION 'The day received is in the future' USING ERRCODE = 'restrict_violation'; END IF;
    IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - 'note' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'note' - 'row_version') THEN
      RAISE EXCEPTION 'What was received from a customer does not change' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN PERFORM erp.require_actor('sales.delivery.create', 'receive a customer''s material'); RETURN NEW; END IF;
  IF (NEW.receipt_id, NEW.line_no, NEW.grade, NEW.size, NEW.pieces, NEW.weight_kg) IS DISTINCT FROM (OLD.receipt_id, OLD.line_no, OLD.grade, OLD.size, OLD.pieces, OLD.weight_kg) THEN
    RAISE EXCEPTION 'What was received from a customer does not change' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('stock.cut', 'cut a customer''s material');
  IF erp.own_material_challan(OLD.id) IS NOT NULL THEN RAISE EXCEPTION 'This material is already on a challan back to the customer (CT13)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_material_guard BEFORE INSERT OR UPDATE OR DELETE ON customer_material FOR EACH ROW EXECUTE FUNCTION customer_material_guard();
CREATE TRIGGER customer_material_line_guard BEFORE INSERT OR UPDATE OR DELETE ON customer_material_line FOR EACH ROW EXECUTE FUNCTION customer_material_guard();
CREATE TRIGGER zz_customer_material_row_version BEFORE UPDATE ON customer_material FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER zz_customer_material_line_row_version BEFORE UPDATE ON customer_material_line FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- Both kinds of line follow their challan: changed only while it is a draft, and only on their own kind of challan.
CREATE FUNCTION challan_extra_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT kind FROM erp.delivery_challan WHERE id = NEW.challan_id) <> TG_ARGV[0] THEN
    RAISE EXCEPTION 'This line belongs on a % challan', CASE TG_ARGV[0] WHEN 'scrap' THEN 'scrap' ELSE 'customer''s own material' END USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_TABLE_NAME = 'challan_own_line' THEN
    IF (SELECT m.customer_site_id FROM erp.customer_material_line l JOIN erp.customer_material m ON m.id = l.receipt_id WHERE l.id = (to_jsonb(NEW)->>'material_id')::bigint)
       <> (SELECT customer_site_id FROM erp.delivery_challan WHERE id = NEW.challan_id) THEN
      RAISE EXCEPTION 'That material belongs to another customer or plant (CT13)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF erp.own_material_challan((to_jsonb(NEW)->>'material_id')::bigint) IS DISTINCT FROM NULL AND erp.own_material_challan((to_jsonb(NEW)->>'material_id')::bigint) <> NEW.challan_id THEN
      RAISE EXCEPTION 'This material is already on another challan back to the customer (CT13)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER challan_scrap_line_guard BEFORE INSERT OR UPDATE OR DELETE ON challan_scrap_line FOR EACH ROW EXECUTE FUNCTION challan_line_guard();
CREATE TRIGGER challan_own_line_guard BEFORE INSERT OR UPDATE OR DELETE ON challan_own_line FOR EACH ROW EXECUTE FUNCTION challan_line_guard();
CREATE TRIGGER challan_scrap_line_kind BEFORE INSERT ON challan_scrap_line FOR EACH ROW EXECUTE FUNCTION challan_extra_kind('scrap');
CREATE TRIGGER challan_own_line_kind BEFORE INSERT ON challan_own_line FOR EACH ROW EXECUTE FUNCTION challan_extra_kind('labour');
CREATE TRIGGER zz_challan_scrap_line_row_version BEFORE UPDATE ON challan_scrap_line FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER zz_challan_own_line_row_version BEFORE UPDATE ON challan_own_line FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 3. The challan's extra lines: counted, valued, checked, posted and cancelled with it (030, 035)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION challan_extra_lines(p_challan bigint) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT ((SELECT count(*) FROM erp.challan_scrap_line WHERE challan_id = p_challan) + (SELECT count(*) FROM erp.challan_own_line WHERE challan_id = p_challan))::int
$$;
CREATE OR REPLACE FUNCTION challan_extra_value(p_challan bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(round(x.amount * (100 + coalesce(x.gst, 0)) / 100, 2)), 0.00) FROM (
    SELECT round(s.kg * s.rate, 2) AS amount, erp.gst_rate_on(f.hsn_id, c.challan_date) AS gst FROM erp.challan_scrap_line s JOIN erp.scrap_family f ON f.code = s.family JOIN erp.delivery_challan c ON c.id = s.challan_id WHERE s.challan_id = p_challan
    UNION ALL
    SELECT coalesce(l.charge, 0), erp.gst_rate_on(ch.sac_id, c.challan_date) FROM erp.challan_own_line o JOIN erp.customer_material_line l ON l.id = o.material_id JOIN erp.delivery_challan c ON c.id = o.challan_id
      JOIN erp.sales_settings st ON st.company_id = c.company_id LEFT JOIN erp.charge ch ON ch.id = st.cut_charge_id WHERE o.challan_id = p_challan) x
$$;
CREATE OR REPLACE FUNCTION challan_extra_problems(p_challan bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE c erp.delivery_challan; out text[] := '{}'; r record;
BEGIN
  SELECT * INTO c FROM erp.delivery_challan WHERE id = p_challan;
  IF c.status <> 'draft' THEN RETURN out; END IF;
  FOR r IN SELECT f.name, f.hsn_id, s.kg, (SELECT coalesce(sum(m.kg), 0) FROM erp.scrap_movement m WHERE m.family = f.code) AS have
             FROM erp.challan_scrap_line s JOIN erp.scrap_family f ON f.code = s.family WHERE s.challan_id = p_challan ORDER BY f.sort_order LOOP
    IF r.hsn_id IS NULL THEN out := out || format('%s scrap has no HSN code yet: the Owner sets it in Stock control (RM06).', r.name); END IF;
    IF r.kg > r.have THEN out := out || format('%s scrap: %s kg to sell, %s kg in stock (RM06).', r.name, r.kg, r.have); END IF;
  END LOOP;
  IF c.kind = 'labour' AND erp.challan_extra_value(p_challan) > 0 AND (SELECT cut_charge_id FROM erp.sales_settings WHERE company_id = c.company_id) IS NULL THEN
    out := out || 'Choose the charge (with its SAC) for cutting in Settings, so the cutting is invoiced (CT11).'::text;
  END IF;
  RETURN out;
END $$;
CREATE OR REPLACE FUNCTION challan_extra_post(p_challan bigint, p_invoice bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE c erp.delivery_challan;
BEGIN
  SELECT * INTO c FROM erp.delivery_challan WHERE id = p_challan;
  IF c.kind = 'scrap' THEN
    PERFORM set_config('erp.challan_stock', p_challan::text, true);
    INSERT INTO erp.scrap_movement (family, kg, on_date, note, challan_id, recorded_by)
    SELECT family, -kg, erp.today_ist(), 'Sold on challan ' || c.number, p_challan, p_user FROM erp.challan_scrap_line WHERE challan_id = p_challan;
    PERFORM set_config('erp.challan_stock', '', true);
    INSERT INTO erp.sales_invoice_line (invoice_id, line_no, description, hsn_id, unit, quantity, challan_kg, weight_kg, rate_basis, order_rate, rate)
    SELECT p_invoice, coalesce((SELECT max(line_no) FROM erp.sales_invoice_line WHERE invoice_id = p_invoice), 0) + row_number() OVER (ORDER BY f.sort_order),
           f.name || ' scrap', f.hsn_id, 'kg', s.kg, s.kg, s.kg, 'per_kg', s.rate, s.rate
      FROM erp.challan_scrap_line s JOIN erp.scrap_family f ON f.code = s.family WHERE s.challan_id = p_challan;
  ELSIF c.kind = 'labour' THEN
    INSERT INTO erp.sales_invoice_charge (invoice_id, charge_id, amount, note)
    SELECT p_invoice, st.cut_charge_id, l.charge, left(format('Cutting your %s %s: %s × %s', l.grade, l.size, l.cut_pieces, l.cut_size), 200)
      FROM erp.challan_own_line o JOIN erp.customer_material_line l ON l.id = o.material_id JOIN erp.sales_settings st ON st.company_id = c.company_id
     WHERE o.challan_id = p_challan AND l.charge > 0 ORDER BY l.id;
  END IF;
END $$;
CREATE OR REPLACE FUNCTION challan_extra_cancel(p_challan bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('erp.challan_stock', p_challan::text, true);
  INSERT INTO erp.scrap_movement (family, kg, on_date, note, challan_id, recorded_by)
  SELECT family, kg, erp.today_ist(), 'Challan cancelled', p_challan, p_user FROM erp.challan_scrap_line WHERE challan_id = p_challan;
  PERFORM set_config('erp.challan_stock', '', true);
END $$;

SELECT erp.enable_audit('challan_scrap_line');
SELECT erp.enable_audit('customer_material');
SELECT erp.enable_audit('customer_material_line');
SELECT erp.enable_audit('challan_own_line');
GRANT SELECT, INSERT, UPDATE ON customer_material, customer_material_line TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON challan_scrap_line, challan_own_line TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
