-- =============================================================================
-- 036 — Scrap stock by family (Phase 5e)
--
-- Rules: docs/blueprint/Operations.md RM05 (RM02 decides what is scrap). Not here: RM06, selling scrap on a challan and
-- invoice, which needs a challan line that is not a numbered piece (open question for the owner and CA).
-- Links: the scrap a weighed cut leaves (029) and a returned piece the inspection scraps (034) go into scrap stock by
-- family by themselves; Stores can weigh other scrap in. Each family has its ₹/kg, set by the Owner.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE TABLE scrap_family (
  code          text PRIMARY KEY CONSTRAINT scrap_family_code_check CHECK (code ~ '^[A-Z_]{2,20}$'),
  name          text NOT NULL CONSTRAINT scrap_family_name_check CHECK (btrim(name) <> '' AND length(name) <= 60),
  material_codes text[] NOT NULL DEFAULT '{}',                                   -- the materials whose scrap goes here
  rate_per_kg   numeric(10,2) CONSTRAINT scrap_family_rate_check CHECK (rate_per_kg >= 0),   -- [PENDING RM05-rates] set by the Owner
  sort_order    smallint NOT NULL DEFAULT 0,
  row_version   bigint NOT NULL DEFAULT 1
);
INSERT INTO scrap_family (code, name, material_codes, sort_order) VALUES
  ('TOOL', 'Tool steel', ARRAY['TOOL'], 1), ('ALLOY', 'Alloy steel', ARRAY['ALLOY'], 2), ('STAINLESS', 'Stainless steel', ARRAY['SS', 'STAINLESS'], 3),
  ('MILD', 'Mild steel', ARRAY['MS', 'MILD', 'CARBON'], 4), ('OTHER', 'Other', '{}', 5);
CREATE FUNCTION scrap_family_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A scrap family is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('company.settings', 'change the scrap families and their rates');
  RETURN NEW;
END $$;
CREATE TRIGGER scrap_family_guard BEFORE INSERT OR UPDATE OR DELETE ON scrap_family FOR EACH ROW EXECUTE FUNCTION scrap_family_guard();
CREATE TRIGGER zz_scrap_family_row_version BEFORE UPDATE ON scrap_family FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- The family a product's scrap goes to.
CREATE FUNCTION scrap_family_of(p_product bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT f.code FROM erp.scrap_family f JOIN erp.grade g ON g.material_code = ANY (f.material_codes) JOIN erp.product p ON p.grade_id = g.id WHERE p.id = p_product LIMIT 1), 'OTHER')
$$;

CREATE TABLE scrap_movement (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  family               text NOT NULL REFERENCES scrap_family,
  kg                   numeric(14,3) NOT NULL CONSTRAINT scrap_movement_kg_check CHECK (kg <> 0),
  on_date              date NOT NULL,
  cutting_job_id       bigint REFERENCES cutting_job,
  complaint_return_id  bigint REFERENCES complaint_return,
  note                 text CONSTRAINT scrap_movement_note_check CHECK (length(note) <= 300),
  recorded_by          bigint REFERENCES app_user,
  recorded_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scrap_movement_source CHECK (num_nonnulls(cutting_job_id, complaint_return_id) <= 1 AND (num_nonnulls(cutting_job_id, complaint_return_id) = 1 OR btrim(coalesce(note, '')) <> '')),
  CONSTRAINT scrap_movement_cut_once UNIQUE (cutting_job_id),
  CONSTRAINT scrap_movement_return_once UNIQUE (complaint_return_id)
);
CREATE FUNCTION scrap_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'A scrap movement is permanent' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.cutting_job_id IS NULL AND NEW.complaint_return_id IS NULL AND erp.actor_id() IS NOT NULL
     AND NOT (erp.user_may(erp.actor_id(), 'stock.rack.manage') OR erp.user_may(erp.actor_id(), 'stock.adjust.enter')) THEN
    RAISE EXCEPTION 'You do not have permission to weigh scrap in or out' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.kg < 0 AND (SELECT coalesce(sum(kg), 0) FROM erp.scrap_movement WHERE family = NEW.family) + NEW.kg < 0 THEN
    RAISE EXCEPTION 'There is not that much % scrap in stock', (SELECT name FROM erp.scrap_family WHERE code = NEW.family) USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scrap_movement_guard BEFORE INSERT OR UPDATE OR DELETE ON scrap_movement FOR EACH ROW EXECUTE FUNCTION scrap_movement_guard();

-- RM05: the scrap a weighed cut leaves goes into scrap stock by itself.
CREATE FUNCTION scrap_from_cut() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'weighed' AND OLD.status <> 'weighed' AND coalesce(NEW.scrap_kg, 0) > 0 THEN
    INSERT INTO erp.scrap_movement (family, kg, on_date, cutting_job_id, recorded_by)
    SELECT erp.scrap_family_of(sp.product_id), NEW.scrap_kg, erp.today_ist(), NEW.id, NEW.weighed_by FROM erp.stock_piece sp WHERE sp.id = NEW.piece_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER scrap_from_cut AFTER UPDATE ON cutting_job FOR EACH ROW EXECUTE FUNCTION scrap_from_cut();

-- RM05, K06: a returned piece the inspection scraps goes into scrap stock.
CREATE FUNCTION scrap_from_return() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.outcome = 'scrap' AND OLD.outcome IS NULL THEN
    INSERT INTO erp.scrap_movement (family, kg, on_date, complaint_return_id, recorded_by)
    SELECT erp.scrap_family_of(sp.product_id), NEW.weight_kg, erp.today_ist(), NEW.id, erp.actor_id() FROM erp.stock_piece sp WHERE sp.id = NEW.piece_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER scrap_from_return AFTER UPDATE ON complaint_return FOR EACH ROW EXECUTE FUNCTION scrap_from_return();

-- RM05: scrap stock and its value by family.
CREATE VIEW scrap_stock AS
SELECT f.code, f.name, f.rate_per_kg, coalesce(sum(m.kg), 0.000) AS kg, round(coalesce(sum(m.kg), 0) * f.rate_per_kg, 2) AS value, f.sort_order
  FROM erp.scrap_family f LEFT JOIN erp.scrap_movement m ON m.family = f.code GROUP BY f.code, f.name, f.rate_per_kg, f.sort_order;

SELECT erp.enable_audit('scrap_family');
SELECT erp.enable_audit('scrap_movement');
GRANT SELECT, INSERT, UPDATE ON scrap_family TO erp_app;
GRANT SELECT, INSERT ON scrap_movement TO erp_app;
GRANT SELECT ON scrap_stock TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
