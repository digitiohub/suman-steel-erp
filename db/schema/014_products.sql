-- =============================================================================
-- SUMAN STEELS ERP — Phase 2b2: materials, grades, aliases, equivalent grades,
-- the twelve shapes and products (grade + shape + size)
--
--   0. Permission grade.manage (Owners only — "only the owner adds new grades",
--      P03; owner, 28 Oct 2026): add grades, their aliases and materials;
--      approve or withdraw equivalent grades.
--   1. Materials (P07): default density per material; "Other" has none, so
--      each product of it carries its own. An Owner may add a material.
--   2. Grades (P03, P04): code, material, DIN number (1.2311), description,
--      active. The code and every alias are kept as one normalised spelling
--      each (EN-31 = EN 31 = EN31), unique across all grades, so a second
--      spelling of a grade is refused and search finds every spelling.
--   3. Equivalent grades (P04, P05): proposed (by DIN or as a chosen pair) by
--      anyone who adds products, approved or rejected by an Owner on the
--      version that was reviewed (013), withdrawn by an Owner with a reason.
--   4. Shapes (P06; owner, 25 Oct 2026): twelve shapes, each with its own
--      dimension boxes and weight formula; the Owner's minimum usable length
--      per shape (RM02, used in Phase 5).
--   5. Weights (P06, P08): kg = volume mm³ × density g/cm³ ÷ 1,000,000, rounded
--      to 3 decimals, in exact numeric arithmetic only (π as a 36-digit
--      constant, squares as products — never ^, which works in floating point).
--   6. Products (P02, P06–P14, CT12): grade + shape + size, P-00001; size
--      checked per shape; HSN verified; units; mill lengths for bars and
--      pipes (blocks may have them); reorder level in the unit of its shape
--      (mm, pieces or kg); Nesting tick on plates; Tally stock item link
--      with the same HSN and unit; never deleted, deactivated with a reason.
--   7. Imports of grades and products, with Undo (C16 pattern).
--   8. Approvals carry the reviewed version (013): equivalent grades.
--
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 0. Permission grade.manage (docs/security/role_permissions.md)
-- -----------------------------------------------------------------------------
UPDATE permission SET sort_order = sort_order + 1 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'product.edit');
INSERT INTO permission (key, description, "group", sort_order)
SELECT 'grade.manage', 'Add grades (code, material, DIN number, aliases) and materials; approve or withdraw equivalent grades', 'Masters', sort_order + 1
  FROM permission WHERE key = 'product.edit';
-- Owners only, as P03 says (owner, 28 Oct 2026). The Owner can tick it for another role later on "What each role may do".
INSERT INTO role_permission (role_id, permission_key) SELECT id, 'grade.manage' FROM role WHERE key = 'owner';

-- -----------------------------------------------------------------------------
-- 1. Materials (P07)
-- -----------------------------------------------------------------------------
ALTER TABLE material
  ADD COLUMN created_by bigint REFERENCES app_user,
  ADD COLUMN created_at timestamptz,
  ADD CONSTRAINT material_code_format CHECK (code ~ '^[A-Z0-9_]{2,20}$'),
  ADD CONSTRAINT material_name_given CHECK (btrim(name) <> '' AND length(name) <= 60);
ALTER TABLE material RENAME CONSTRAINT material_default_density_check TO material_density_positive;
-- Upgrade: an older row's created_at is when the activity log saw it added; unknown stays empty (never the upgrade time).
UPDATE material m SET created_at = (SELECT min(l.at) FROM activity_log l WHERE l.table_name = 'material' AND l.action = 'insert' AND l.record_id = m.code);
ALTER TABLE material ALTER COLUMN created_at SET DEFAULT now();
-- The seeded name only, as it was written in 001: a name someone changed stays theirs.
UPDATE material SET name = 'Other (Inconel, Monel, titanium …)' WHERE code = 'OTHER' AND name = 'Other — density entered per product';

CREATE FUNCTION material_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('grade.manage', 'add or change a material');
  IF TG_OP = 'UPDATE' THEN
    IF NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'A material''s code never changes' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.default_density IS DISTINCT FROM OLD.default_density AND EXISTS (SELECT 1 FROM erp.grade WHERE material_code = NEW.code) THEN
      RAISE EXCEPTION 'Grades use this material: its density stays as it is (P07)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER material_guard BEFORE INSERT OR UPDATE ON material FOR EACH ROW EXECUTE FUNCTION material_guard();
CREATE TRIGGER material_no_delete BEFORE DELETE ON material FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- -----------------------------------------------------------------------------
-- 2. Grades and their spellings (P03, P04)
-- -----------------------------------------------------------------------------
-- The one spelling rule, used by the unique index, the alias table, the server and search: upper case,
-- only letters, digits and dots ("EN-31", "en 31" → "EN31"; "1.2311" stays "1.2311").
CREATE FUNCTION grade_key(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9.]', '', 'g'))
$$;

-- Upgrade pre-flight: data written before this migration that its new rules would refuse is listed, all of
-- it in one message, and nothing is changed — never dropped, never moved to another grade, never guessed.
-- It is put right by hand, then the update is run again (docs/data-model/products.md, "Upgrade").
DO $$
DECLARE problems text;
BEGIN
  SELECT string_agg(x, '; ' ORDER BY x) INTO problems FROM (
    SELECT format('spelling "%s" of grade %s is grade %s''s own code', ga.alias_key, og.code, g.code) AS x
      FROM erp.grade g JOIN erp.grade_alias ga ON ga.alias_key = erp.grade_key(g.code) JOIN erp.grade og ON og.id = ga.grade_id
     WHERE ga.grade_id <> g.id
    UNION ALL
    SELECT format('grade "%s": its code is longer than 40 characters or has no letter or digit', code) FROM erp.grade
     WHERE length(code) > 40 OR erp.grade_key(code) = ''
    UNION ALL
    SELECT format('grade %s: its description is longer than 200 characters', code) FROM erp.grade WHERE length(description) > 200
    UNION ALL
    SELECT format('a spelling of grade %s is empty', g.code) FROM erp.grade_alias ga JOIN erp.grade g ON g.id = ga.grade_id WHERE ga.alias_key = ''
    UNION ALL
    SELECT format('product %s: its reorder level is in kg, but a %s''s reorder level is now in mm', p.code, lower(s.name))
      FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.reorder_basis = 'kg'
    UNION ALL
    SELECT format('product %s: its reorder level %s mm is not a whole number of mm', code, reorder_level) FROM erp.product
     WHERE reorder_basis = 'mm' AND reorder_level <> trunc(reorder_level)
    UNION ALL
    SELECT format('a spelling of grade %s is longer than 40 characters', g.code) FROM erp.grade_alias ga JOIN erp.grade g ON g.id = ga.grade_id
     WHERE length(ga.alias_key) > 40
    UNION ALL
    SELECT format('material "%s": its code must be 2–20 capital letters, digits or _, and its name 1–60 characters', code) FROM erp.material
     WHERE code !~ '^[A-Z0-9_]{2,20}$' OR btrim(name) = '' OR length(name) > 60
    UNION ALL
    -- Equivalences: the old table held approved pairs only. One with no approver, or whose approval cannot be
    -- dated from the activity log, has no clear meaning: it is listed, not guessed approved or proposed.
    SELECT format('equivalence %s = %s: %s', ga.code, gb.code,
                  CASE WHEN e.approved_by IS NULL THEN 'no approver was recorded' ELSE 'the activity log has no date for its approval' END)
      FROM erp.grade_equivalent e JOIN erp.grade ga ON ga.id = e.grade_a JOIN erp.grade gb ON gb.id = e.grade_b
     WHERE e.approved_by IS NULL
        OR NOT EXISTS (SELECT 1 FROM erp.activity_log l WHERE l.table_name = 'grade_equivalent' AND l.record_id = e.grade_a || ':' || e.grade_b
                          AND l.changes->'approved_by'->>'new' = e.approved_by::text)
  ) problems;
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION 'This update (014, grades and products) cannot be installed until these are put right by hand: %', problems
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check;
ALTER TABLE import_batch ADD CONSTRAINT import_batch_kind_check
  CHECK (kind IN ('customer', 'vendor', 'hsn', 'charge', 'tally_ledger', 'tally_stock_item', 'grade', 'product'));

ALTER TABLE grade RENAME CONSTRAINT grade_code_check TO grade_code_given;
ALTER TABLE grade RENAME CONSTRAINT grade_din_number_check TO grade_din_format;
ALTER TABLE grade
  ADD COLUMN status_reason   text,
  ADD COLUMN created_at      timestamptz,
  ADD COLUMN import_batch_id bigint REFERENCES import_batch;
-- Upgrade: an older row's created_at is when the activity log saw it added; unknown stays empty (never the upgrade time).
UPDATE grade g SET created_at = (SELECT min(l.at) FROM activity_log l WHERE l.table_name = 'grade' AND l.action = 'insert' AND l.record_id = g.id::text);
ALTER TABLE grade ALTER COLUMN created_at SET DEFAULT now();
-- Upgrade: a grade made inactive before reasons were kept says so, rather than inventing a reason.
UPDATE grade SET status_reason = 'Made inactive before update 014; no reason was recorded then' WHERE NOT is_active;
ALTER TABLE grade
  ADD CONSTRAINT grade_code_length CHECK (length(code) <= 40 AND erp.grade_key(code) <> ''),
  ADD CONSTRAINT grade_description_length CHECK (description IS NULL OR length(description) <= 200),
  ADD CONSTRAINT grade_inactive_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> '');
CREATE INDEX grade_batch_ix ON grade (import_batch_id) WHERE import_batch_id IS NOT NULL;

-- Every spelling of every grade — its own code (is_code) and its aliases — one row each, unique: a spelling
-- belongs to one grade only. alias is the spelling as written; alias_key the normalised one.
ALTER TABLE grade_alias RENAME CONSTRAINT grade_alias_alias_key_check TO grade_alias_key_normalised;
ALTER TABLE grade_alias
  ADD COLUMN alias           text,
  ADD COLUMN is_code         boolean NOT NULL DEFAULT false,
  ADD COLUMN created_by      bigint REFERENCES app_user,
  ADD COLUMN created_at      timestamptz,
  ADD COLUMN import_batch_id bigint REFERENCES import_batch,
  ADD CONSTRAINT grade_alias_key_given CHECK (alias_key <> ''),
  ADD CONSTRAINT grade_alias_length CHECK (alias IS NULL OR length(alias) <= 40);
CREATE INDEX grade_alias_grade_ix ON grade_alias (grade_id);

-- Upgrade: grades and aliases written before this migration (before the triggers below exist). Each grade's
-- own code becomes its is_code spelling; an alias that already spells a grade's own code becomes that row.
-- (An alias that spells another grade's code was reported by the pre-flight check above.)
UPDATE grade_alias ga SET alias = g.code, is_code = true, created_by = g.created_by
  FROM grade g WHERE ga.grade_id = g.id AND ga.alias_key = erp.grade_key(g.code);
UPDATE grade_alias SET alias = alias_key WHERE alias IS NULL;
UPDATE grade_alias ga SET created_at = (SELECT min(l.at) FROM activity_log l WHERE l.table_name = 'grade_alias' AND l.action = 'insert' AND l.record_id = ga.alias_key
                                         AND l.changes->'grade_id'->>'new' = ga.grade_id::text);
INSERT INTO grade_alias (alias_key, grade_id, alias, is_code, created_by, created_at)
SELECT erp.grade_key(g.code), g.id, g.code, true, g.created_by, g.created_at FROM grade g
 WHERE NOT EXISTS (SELECT 1 FROM grade_alias ga WHERE ga.alias_key = erp.grade_key(g.code));
ALTER TABLE grade_alias ALTER COLUMN created_at SET DEFAULT now();

CREATE FUNCTION grade_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('grade.manage', 'add a grade');
  ELSE
    IF NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'A grade''s code never changes: add another spelling as an alias, or add the right grade and deactivate this one'
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.material_code IS DISTINCT FROM OLD.material_code AND EXISTS (SELECT 1 FROM erp.product WHERE grade_id = NEW.id) THEN
      RAISE EXCEPTION 'Products use this grade: its material (and so their density) stays as it is (P07)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.material_code, NEW.din_number, NEW.description, NEW.is_active, NEW.status_reason)
       IS DISTINCT FROM (OLD.material_code, OLD.din_number, OLD.description, OLD.is_active, OLD.status_reason) THEN
      PERFORM erp.require_actor('grade.manage', 'change a grade');
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER grade_guard BEFORE INSERT OR UPDATE ON grade FOR EACH ROW EXECUTE FUNCTION grade_guard();

-- A new grade's own code is its first spelling: "EN31" can then not be an alias of another grade.
CREATE FUNCTION grade_code_spelling() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO erp.grade_alias (alias_key, grade_id, alias, is_code, created_by, import_batch_id)
  VALUES (erp.grade_key(NEW.code), NEW.id, NEW.code, true, NEW.created_by, NEW.import_batch_id);
  RETURN NULL;
END $$;
CREATE TRIGGER grade_code_spelling AFTER INSERT ON grade FOR EACH ROW EXECUTE FUNCTION grade_code_spelling();

CREATE FUNCTION grade_alias_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b bigint := nullif(current_setting('erp.undo_batch', true), '')::bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('grade.manage', 'add a spelling (alias) of a grade');
    NEW.alias := coalesce(NEW.alias, NEW.alias_key);
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'A spelling is not changed: remove it and add the right one' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.is_code AND NOT (b IS NOT NULL AND OLD.import_batch_id IS NOT DISTINCT FROM b) THEN
    RAISE EXCEPTION 'A grade''s own code is always one of its spellings' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('grade.manage', 'remove a spelling (alias) of a grade');
  RETURN OLD;
END $$;
CREATE TRIGGER grade_alias_guard BEFORE INSERT OR UPDATE OR DELETE ON grade_alias FOR EACH ROW EXECUTE FUNCTION grade_alias_guard();

-- The grade a spelling names ("EN-31", "en 31" and "EN31" give EN31), or NULL.
CREATE FUNCTION grade_by_spelling(p text) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT grade_id FROM erp.grade_alias WHERE alias_key = erp.grade_key(p)
$$;

-- -----------------------------------------------------------------------------
-- 3. Equivalent grades (P04, P05): proposed, then approved by an Owner
-- -----------------------------------------------------------------------------
ALTER TABLE grade_equivalent DROP CONSTRAINT grade_equivalent_pkey;
ALTER TABLE grade_equivalent RENAME CONSTRAINT grade_equivalent_check TO grade_equivalent_ordered;
ALTER TABLE grade_equivalent RENAME COLUMN approved_by TO decided_by;
ALTER TABLE grade_equivalent
  ADD COLUMN id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ADD COLUMN basis           text NOT NULL DEFAULT 'chosen' CHECK (basis IN ('din', 'chosen')),
  ADD COLUMN status          text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected', 'withdrawn')),
  ADD COLUMN note            text,
  ADD COLUMN proposed_by     bigint REFERENCES app_user,
  ADD COLUMN proposed_at     timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN decided_at      timestamptz,
  ADD COLUMN decision_note   text,
  ADD COLUMN withdrawn_by    bigint REFERENCES app_user,
  ADD COLUMN withdrawn_at    timestamptz,
  ADD COLUMN withdraw_reason text,
  ADD CONSTRAINT grade_equivalent_decided CHECK (status = 'proposed' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  ADD CONSTRAINT grade_equivalent_withdrawn CHECK ((status = 'withdrawn') = (withdrawn_at IS NOT NULL)
                                                   AND (status <> 'withdrawn' OR (withdrawn_by IS NOT NULL AND btrim(coalesce(withdraw_reason, '')) <> ''))),
  ADD CONSTRAINT grade_equivalent_notes CHECK (length(coalesce(note, '')) <= 300 AND length(coalesce(decision_note, '')) <= 300 AND length(coalesce(withdraw_reason, '')) <= 300);
-- Upgrade: a pair approved before this migration stays approved, by the same Owner, dated from the activity log
-- (the pre-flight check above stopped on any pair whose approver or date is unknown).
UPDATE grade_equivalent e SET status = 'approved', decided_at = a.at, proposed_at = a.at, decision_note = 'Approved before update 014'
  FROM (SELECT DISTINCT ON (l.record_id) l.record_id, l.at, l.changes->'approved_by'->>'new' AS by FROM activity_log l
         WHERE l.table_name = 'grade_equivalent' AND l.changes ? 'approved_by' ORDER BY l.record_id, l.id DESC) a
 WHERE a.record_id = e.grade_a || ':' || e.grade_b AND a.by = e.decided_by::text;
-- One live pair at a time: a rejected or withdrawn pair may be proposed again.
CREATE UNIQUE INDEX grade_equivalent_pair_uq ON grade_equivalent (grade_a, grade_b) WHERE status IN ('proposed', 'approved');

CREATE FUNCTION grade_equivalent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE din_a text; din_b text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('product.create', 'propose equivalent grades');
    IF erp.actor_id() IS NOT NULL AND (NEW.status <> 'proposed' OR NEW.proposed_by IS DISTINCT FROM erp.actor_id()) THEN
      RAISE EXCEPTION 'An equivalence is proposed first, by the person recorded; an Owner then approves it' USING ERRCODE = 'restrict_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM erp.grade WHERE id IN (NEW.grade_a, NEW.grade_b) AND NOT is_active) THEN
      RAISE EXCEPTION 'Both grades must be active' USING ERRCODE = 'restrict_violation';
    END IF;
    -- "By DIN" only when both grades carry the same DIN number (P04).
    SELECT din_number INTO din_a FROM erp.grade WHERE id = NEW.grade_a;
    SELECT din_number INTO din_b FROM erp.grade WHERE id = NEW.grade_b;
    NEW.basis := CASE WHEN din_a IS NOT NULL AND din_a = din_b THEN 'din' ELSE 'chosen' END;
    RETURN NEW;
  END IF;
  IF (NEW.grade_a, NEW.grade_b, NEW.basis, NEW.proposed_by, NEW.proposed_at, NEW.note)
     IS DISTINCT FROM (OLD.grade_a, OLD.grade_b, OLD.basis, OLD.proposed_by, OLD.proposed_at, OLD.note) THEN
    RAISE EXCEPTION 'A proposed equivalence does not change: reject it and propose the right pair' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'proposed' AND NEW.status IN ('approved', 'rejected') THEN
    PERFORM erp.require_actor('grade.manage', 'approve or reject equivalent grades');
    IF erp.actor_id() IS NOT NULL AND NEW.decided_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person deciding must be the one recorded' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.decided_by = NEW.proposed_by AND NOT erp.user_is_owner(NEW.decided_by) THEN
      RAISE EXCEPTION 'An equivalence is decided by someone other than the person who proposed it (only an Owner may decide their own)' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF OLD.status = 'approved' AND NEW.status = 'withdrawn' THEN
    PERFORM erp.require_actor('grade.manage', 'withdraw equivalent grades');
    IF erp.actor_id() IS NOT NULL AND NEW.withdrawn_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person withdrawing must be the one recorded' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.decided_by, NEW.decided_at, NEW.decision_note) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_note) THEN
      RAISE EXCEPTION 'The approval stays on record when an equivalence is withdrawn' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF to_jsonb(NEW) - 'row_version' IS DISTINCT FROM to_jsonb(OLD) - 'row_version' THEN
    RAISE EXCEPTION 'An equivalence is approved or rejected once; an approved one can only be withdrawn, with a reason' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER grade_equivalent_guard BEFORE INSERT OR UPDATE ON grade_equivalent FOR EACH ROW EXECUTE FUNCTION grade_equivalent_guard();
CREATE TRIGGER grade_equivalent_no_delete BEFORE DELETE ON grade_equivalent FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- The grades a cutting suggestion may offer for a grade (P05, Phase 5): the grade itself and its approved equivalents.
CREATE FUNCTION grades_equivalent_to(p_grade bigint) RETURNS SETOF bigint LANGUAGE sql STABLE AS $$
  SELECT p_grade
  UNION SELECT CASE WHEN e.grade_a = p_grade THEN e.grade_b ELSE e.grade_a END
    FROM erp.grade_equivalent e WHERE e.status = 'approved' AND p_grade IN (e.grade_a, e.grade_b)
$$;

-- -----------------------------------------------------------------------------
-- 4. The twelve shapes (P06; owner, 25 Oct 2026) and the minimum usable length (RM02)
-- -----------------------------------------------------------------------------
-- dims: the sizes that identify the product (its boxes on the product form).
-- piece_dims: sizes recorded per piece in stock (Phase 3), typed on the product form only for the weight preview.
-- per: 'length' — weighed per metre (bars, pipes and blocks); 'piece' — weighed per piece (plates, rings, circles).
-- mill_lengths: 'required' (bars and pipes), 'optional' (blocks), 'none' (plates, rings, circles) — P09.
-- reorder_unit: the one unit of a product's reorder level, fixed by its shape (owner, 28 Oct 2026, P13): mm for
-- bars, pipes and blocks; pieces for rings and circles; kg for plates.
-- Owner's answers, 28 Oct 2026: plate = grade + thickness (each plate's width × length per piece at the GRN);
-- block = grade + width × thickness, its length per piece like a flat bar's, so a cut block stays the same
-- product; ring = grade + OD × ID × H; circle = grade + D × T. Nesting (CT12) on plates only.
-- Minimum usable size (RM02): one length per shape; for plates a minimum width × length.
ALTER TABLE shape DROP CONSTRAINT shape_code_check;
ALTER TABLE shape
  ADD COLUMN dims            text[]   NOT NULL DEFAULT '{}',
  ADD COLUMN piece_dims      text[]   NOT NULL DEFAULT '{}',
  ADD COLUMN per             text     NOT NULL DEFAULT 'length' CHECK (per IN ('length', 'piece')),
  ADD COLUMN nesting_allowed boolean  NOT NULL DEFAULT false,
  ADD COLUMN min_usable_mm   integer  CHECK (min_usable_mm BETWEEN 1 AND 20000),
  ADD COLUMN min_usable_width_mm integer CHECK (min_usable_width_mm BETWEEN 1 AND 20000),
  ADD COLUMN mill_lengths    text     NOT NULL DEFAULT 'required' CHECK (mill_lengths IN ('required', 'optional', 'none')),
  ADD COLUMN reorder_unit    text     NOT NULL DEFAULT 'mm' CHECK (reorder_unit IN ('mm', 'pcs', 'kg')),
  ADD COLUMN sort_order      smallint NOT NULL DEFAULT 0;
UPDATE shape SET name = 'Round bar',  formula = 'π/4 × D² × L',  dims = '{dia}',             sort_order = 1 WHERE code = 'ROUND';
UPDATE shape SET name = 'Flat bar',   formula = 'W × T × L',     dims = '{width,thickness}', sort_order = 2 WHERE code = 'FLAT';
UPDATE shape SET name = 'Square bar', formula = 'S² × L',        dims = '{side}',            sort_order = 3 WHERE code = 'SQUARE';
UPDATE shape SET name = 'Hex bar',    formula = '0.866 × AF² × L', dims = '{af}',            sort_order = 4 WHERE code = 'HEX';
ALTER TABLE shape
  ADD CONSTRAINT shape_code_known CHECK (code IN ('ROUND', 'FLAT', 'SQUARE', 'HEX', 'PLATE', 'BLOCK', 'RING', 'CIRCLE',
                                                  'ROUND_PIPE', 'SEAMLESS_TUBE', 'SQUARE_PIPE', 'RECT_PIPE')),
  ADD CONSTRAINT shape_dims_known CHECK ((dims || piece_dims) <@ ARRAY['dia', 'width', 'thickness', 'side', 'af', 'od', 'id', 'height', 'wall', 'length']
                                         AND cardinality(dims) >= 1),
  ADD CONSTRAINT shape_min_width_plates CHECK (min_usable_width_mm IS NULL OR code = 'PLATE');
INSERT INTO shape (code, name, formula, dims, piece_dims, per, nesting_allowed, mill_lengths, reorder_unit, sort_order) VALUES
  ('PLATE',         'Plate',          'T × W × L',                       '{thickness}',          '{width,length}', 'piece',  true,  'none',     'kg',  5),
  ('BLOCK',         'Block',          'W × T × L',                       '{width,thickness}',    '{length}',       'length', false, 'optional', 'mm',  6),
  ('RING',          'Ring',           'π/4 × (OD² − ID²) × H',           '{od,id,height}',       '{}',             'piece',  false, 'none',     'pcs', 7),
  ('CIRCLE',        'Circle (disc)',  'π/4 × D² × T',                    '{dia,thickness}',      '{}',             'piece',  false, 'none',     'pcs', 8),
  ('ROUND_PIPE',    'Round pipe',     'π × (OD − t) × t × L',            '{od,wall}',            '{}',             'length', false, 'required', 'mm',  9),
  ('SEAMLESS_TUBE', 'Seamless tube',  'π × (OD − t) × t × L',            '{od,wall}',            '{}',             'length', false, 'required', 'mm',  10),
  ('SQUARE_PIPE',   'Square pipe',    '(S² − (S − 2t)²) × L',            '{side,wall}',          '{}',             'length', false, 'required', 'mm',  11),
  ('RECT_PIPE',     'Rectangle pipe', '(W × H − (W − 2t) × (H − 2t)) × L', '{width,height,wall}', '{}',             'length', false, 'required', 'mm',  12);

-- Shapes and their formulas come with the system; the Owner sets only the minimum usable size (RM02).
CREATE FUNCTION shape_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF erp.actor_id() IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE' OR (to_jsonb(NEW) - 'min_usable_mm' - 'min_usable_width_mm') IS DISTINCT FROM (to_jsonb(OLD) - 'min_usable_mm' - 'min_usable_width_mm') THEN
    RAISE EXCEPTION 'The shapes, their sizes and formulas come with the system: only the minimum usable size is set here' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('company.settings', 'set the minimum usable length');
  RETURN NEW;
END $$;
CREATE TRIGGER shape_guard BEFORE INSERT OR UPDATE OR DELETE ON shape FOR EACH ROW EXECUTE FUNCTION shape_guard();

CREATE FUNCTION dim_label(p_dim text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_dim
    WHEN 'dia' THEN 'diameter D' WHEN 'width' THEN 'width W' WHEN 'thickness' THEN 'thickness T' WHEN 'side' THEN 'side S'
    WHEN 'af' THEN 'across flats AF' WHEN 'od' THEN 'outer diameter OD' WHEN 'id' THEN 'inner diameter ID'
    WHEN 'height' THEN 'height H' WHEN 'wall' THEN 'wall thickness t' WHEN 'length' THEN 'length L' ELSE p_dim END
$$;

-- Why a size is impossible, or NULL: {"dim": "id", "message": "…"}. The product form, the import and the database
-- all ask this one function. With p_with_piece, the per-piece sizes (plate width × length) are needed too.
CREATE FUNCTION size_problem(p_shape text, p_dims jsonb, p_with_piece boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  s erp.shape; need text[]; k text; d jsonb := jsonb_strip_nulls(coalesce(p_dims, '{}'));
  od numeric; idia numeric; wall numeric; side numeric; w numeric; h numeric;
BEGIN
  SELECT * INTO s FROM erp.shape WHERE code = p_shape;
  IF s.code IS NULL THEN RETURN jsonb_build_object('dim', 'shape', 'message', 'Choose the shape from the list.'); END IF;
  need := s.dims || CASE WHEN p_with_piece THEN s.piece_dims ELSE '{}'::text[] END;
  FOREACH k IN ARRAY need LOOP
    IF d->>k IS NULL THEN
      RETURN jsonb_build_object('dim', k, 'message', 'Enter the ' || erp.dim_label(k) || ' in mm.');
    END IF;
    IF (d->>k)::numeric <= 0 THEN
      RETURN jsonb_build_object('dim', k, 'message', 'The ' || erp.dim_label(k) || ' must be more than 0 mm.');
    END IF;
  END LOOP;
  FOR k IN SELECT jsonb_object_keys(d) LOOP
    IF NOT k = ANY (need) THEN
      RETURN jsonb_build_object('dim', k, 'message', 'A ' || lower(s.name) || ' has no ' || erp.dim_label(k) || '.');
    END IF;
  END LOOP;
  od := (d->>'od')::numeric; idia := (d->>'id')::numeric; wall := (d->>'wall')::numeric;
  side := (d->>'side')::numeric; w := (d->>'width')::numeric; h := (d->>'height')::numeric;
  IF p_shape = 'RING' AND idia >= od THEN
    RETURN jsonb_build_object('dim', 'id', 'message', 'The inner diameter ID must be smaller than the outer diameter OD.');
  END IF;
  IF p_shape IN ('ROUND_PIPE', 'SEAMLESS_TUBE') AND 2 * wall >= od THEN
    RETURN jsonb_build_object('dim', 'wall', 'message', 'The wall thickness t must be less than half the outer diameter OD.');
  END IF;
  IF p_shape = 'SQUARE_PIPE' AND 2 * wall >= side THEN
    RETURN jsonb_build_object('dim', 'wall', 'message', 'The wall thickness t must be less than half the side S.');
  END IF;
  IF p_shape = 'RECT_PIPE' AND 2 * wall >= least(w, h) THEN
    RETURN jsonb_build_object('dim', 'wall', 'message', 'The wall thickness t must be less than half the smaller side (width W or height H).');
  END IF;
  RETURN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Weights (P06, P08): exact numeric arithmetic only
-- -----------------------------------------------------------------------------
-- π to 36 digits as a numeric constant (pi() is floating point). Every square is a product (x * x): the ^
-- operator on integers or literals works in floating point.
CREATE FUNCTION exact_pi() RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT 3.14159265358979323846264338327950288::numeric $$;

-- The volume in mm³ of a shape: bars and pipes over p_length_mm, pieces from their own sizes. NULL when a size is missing.
CREATE FUNCTION shape_volume_mm3(p_shape text, p_dims jsonb, p_length_mm numeric) RETURNS numeric LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  dia numeric := (p_dims->>'dia')::numeric;    w numeric := (p_dims->>'width')::numeric;
  t numeric := (p_dims->>'thickness')::numeric; s numeric := (p_dims->>'side')::numeric;
  af numeric := (p_dims->>'af')::numeric;       od numeric := (p_dims->>'od')::numeric;
  idia numeric := (p_dims->>'id')::numeric;     h numeric := (p_dims->>'height')::numeric;
  wall numeric := (p_dims->>'wall')::numeric;   len numeric := (p_dims->>'length')::numeric;
  l numeric := p_length_mm;
BEGIN
  RETURN CASE p_shape
    WHEN 'ROUND'         THEN erp.exact_pi() / 4 * dia * dia * l
    WHEN 'FLAT'          THEN w * t * l
    WHEN 'SQUARE'        THEN s * s * l
    WHEN 'HEX'           THEN 0.866 * af * af * l                       -- the prototype's formula, kept exactly (owner)
    WHEN 'PLATE'         THEN t * w * len
    WHEN 'BLOCK'         THEN w * t * coalesce(l, len)                  -- a block's length is per piece, like a flat bar's
    WHEN 'RING'          THEN erp.exact_pi() / 4 * (od * od - idia * idia) * h
    WHEN 'CIRCLE'        THEN erp.exact_pi() / 4 * dia * dia * t
    WHEN 'ROUND_PIPE'    THEN erp.exact_pi() * (od - wall) * wall * l
    WHEN 'SEAMLESS_TUBE' THEN erp.exact_pi() * (od - wall) * wall * l
    WHEN 'SQUARE_PIPE'   THEN (s * s - (s - 2 * wall) * (s - 2 * wall)) * l
    WHEN 'RECT_PIPE'     THEN (w * h - (w - 2 * wall) * (h - 2 * wall)) * l
  END;
END $$;

-- kg = volume mm³ × density g/cm³ ÷ 1,000,000, rounded to 3 decimals (P08). The product form's live preview asks this.
CREATE FUNCTION shape_weight_kg(p_shape text, p_dims jsonb, p_length_mm numeric, p_density numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT round(erp.shape_volume_mm3(p_shape, p_dims, p_length_mm) * p_density / 1000000, 3)
$$;

-- -----------------------------------------------------------------------------
-- 6. Products (P02, P06–P14, CT12)
-- -----------------------------------------------------------------------------
ALTER TABLE product DROP CONSTRAINT product_dimensions;
ALTER TABLE product DROP COLUMN size_key;   -- rebuilt below with every size box (its unique index goes with it)
ALTER TABLE product
  ADD COLUMN od_mm           numeric(8,2) CONSTRAINT product_od_mm_check CHECK (od_mm > 0),
  ADD COLUMN id_mm           numeric(8,2) CONSTRAINT product_id_mm_check CHECK (id_mm > 0),
  ADD COLUMN height_mm       numeric(8,2) CONSTRAINT product_height_mm_check CHECK (height_mm > 0),
  ADD COLUMN wall_mm         numeric(8,2) CONSTRAINT product_wall_mm_check CHECK (wall_mm > 0),
  ADD COLUMN length_mm       numeric(8,2) CONSTRAINT product_length_mm_check CHECK (length_mm > 0),
  ADD COLUMN nesting         boolean NOT NULL DEFAULT false,
  ADD COLUMN status_reason   text,
  ADD COLUMN import_batch_id bigint REFERENCES import_batch;
UPDATE product SET status_reason = 'Made inactive before update 014; no reason was recorded then' WHERE NOT is_active;   -- upgrade, as for grades
ALTER TABLE product ADD CONSTRAINT product_inactive_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> '');
ALTER TABLE product ALTER COLUMN reorder_level TYPE numeric(12,3);     -- kg to 3 decimals (P08)
ALTER TABLE product DROP CONSTRAINT product_reorder_basis_check;
ALTER TABLE product ADD CONSTRAINT product_reorder_basis_check CHECK (reorder_basis IN ('mm', 'pcs', 'kg'));
-- mm and pieces are whole numbers; kg has 3 decimals (owner, 28 Oct 2026).
ALTER TABLE product ADD CONSTRAINT product_reorder_whole CHECK (reorder_basis IS DISTINCT FROM 'mm' AND reorder_basis IS DISTINCT FROM 'pcs' OR reorder_level = trunc(reorder_level));
ALTER TABLE product ADD COLUMN size_key text GENERATED ALWAYS AS (
  shape_code || ':' || coalesce(dia_mm::text, '') || ':' || coalesce(width_mm::text, '') || ':' || coalesce(thickness_mm::text, '')
  || ':' || coalesce(side_mm::text, '') || ':' || coalesce(af_mm::text, '') || ':' || coalesce(od_mm::text, '') || ':' || coalesce(id_mm::text, '')
  || ':' || coalesce(height_mm::text, '') || ':' || coalesce(wall_mm::text, '') || ':' || coalesce(length_mm::text, '')) STORED;
CREATE UNIQUE INDEX product_grade_size_uq ON product (grade_id, size_key);                     -- P02
CREATE INDEX product_batch_ix ON product (import_batch_id) WHERE import_batch_id IS NOT NULL;

-- A product's sizes as {"dia": 50.00, …} (numeric, exact).
CREATE FUNCTION product_dims(p erp.product) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('dia', p.dia_mm, 'width', p.width_mm, 'thickness', p.thickness_mm, 'side', p.side_mm,
         'af', p.af_mm, 'od', p.od_mm, 'id', p.id_mm, 'height', p.height_mm, 'wall', p.wall_mm, 'length', p.length_mm))
$$;

-- "Round Ø50", "Flat 100 × 50", "Ring OD 200 × ID 100 × H 50" … (sizes without trailing zeros).
CREATE FUNCTION size_label(p_shape text, p_dims jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  dia text := trim_scale((p_dims->>'dia')::numeric)::text;      w text := trim_scale((p_dims->>'width')::numeric)::text;
  t text := trim_scale((p_dims->>'thickness')::numeric)::text;  s text := trim_scale((p_dims->>'side')::numeric)::text;
  af text := trim_scale((p_dims->>'af')::numeric)::text;        od text := trim_scale((p_dims->>'od')::numeric)::text;
  idia text := trim_scale((p_dims->>'id')::numeric)::text;      h text := trim_scale((p_dims->>'height')::numeric)::text;
  wall text := trim_scale((p_dims->>'wall')::numeric)::text;    len text := trim_scale((p_dims->>'length')::numeric)::text;
BEGIN
  RETURN CASE p_shape
    WHEN 'ROUND'         THEN 'Round Ø' || dia
    WHEN 'FLAT'          THEN 'Flat ' || w || ' × ' || t
    WHEN 'SQUARE'        THEN 'Square ' || s
    WHEN 'HEX'           THEN 'Hex AF ' || af
    WHEN 'PLATE'         THEN 'Plate ' || t || ' thick' || coalesce(' (' || w || ' × ' || len || ')', '')
    WHEN 'BLOCK'         THEN 'Block ' || w || ' × ' || t || coalesce(' × ' || len, '')
    WHEN 'RING'          THEN 'Ring OD ' || od || ' × ID ' || idia || ' × H ' || h
    WHEN 'CIRCLE'        THEN 'Circle Ø' || dia || ' × ' || t
    WHEN 'ROUND_PIPE'    THEN 'Round pipe OD ' || od || ' × ' || wall || ' wall'
    WHEN 'SEAMLESS_TUBE' THEN 'Seamless tube OD ' || od || ' × ' || wall || ' wall'
    WHEN 'SQUARE_PIPE'   THEN 'Square pipe ' || s || ' × ' || wall || ' wall'
    WHEN 'RECT_PIPE'     THEN 'Rectangle pipe ' || w || ' × ' || h || ' × ' || wall || ' wall'
  END;
END $$;

-- "EN31 Round Ø50": how a product is named on screens, alerts and the History.
CREATE FUNCTION product_label(p_product bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT g.code || ' ' || erp.size_label(p.shape_code, erp.product_dims(p)) FROM erp.product p JOIN erp.grade g ON g.id = p.grade_id WHERE p.id = p_product
$$;

-- Density actually used: the product's own, else the material default (unchanged from 001).
-- Calculated weight of `p_pieces` pieces in kg, 3 decimals (P06, P08): bars and pipes over p_length_mm; a block,
-- ring or circle from its own sizes (the length is not used); a plate needs each piece's size: product_piece_weight_kg.
CREATE OR REPLACE FUNCTION calc_weight_kg(p_product bigint, p_length_mm numeric, p_pieces integer DEFAULT 1)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT round(erp.shape_volume_mm3(p.shape_code, erp.product_dims(p), p_length_mm) * erp.product_density(p.id) / 1000000 * p_pieces, 3)
    FROM erp.product p WHERE p.id = p_product
$$;

-- A piece whose size is recorded per piece (a plate's width × length), in kg, 3 decimals.
CREATE FUNCTION product_piece_weight_kg(p_product bigint, p_piece jsonb, p_pieces integer DEFAULT 1)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT round(erp.shape_volume_mm3(p.shape_code, erp.product_dims(p) || p_piece, NULL) * erp.product_density(p.id) / 1000000 * p_pieces, 3)
    FROM erp.product p WHERE p.id = p_product
$$;

CREATE FUNCTION product_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s erp.shape; prob jsonb; mat numeric;
BEGIN
  SELECT * INTO s FROM erp.shape WHERE code = NEW.shape_code;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('product.create', 'add a product');
    IF NOT EXISTS (SELECT 1 FROM erp.grade WHERE id = NEW.grade_id AND is_active) THEN
      RAISE EXCEPTION 'This grade is deactivated: pick an active grade (P03)' USING ERRCODE = 'restrict_violation';
    END IF;
    prob := erp.size_problem(NEW.shape_code, erp.product_dims(NEW));
    IF prob IS NOT NULL THEN
      RAISE EXCEPTION '%', prob->>'message' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF (NEW.grade_id, NEW.shape_code, NEW.dia_mm, NEW.width_mm, NEW.thickness_mm, NEW.side_mm, NEW.af_mm, NEW.od_mm, NEW.id_mm, NEW.height_mm, NEW.wall_mm, NEW.length_mm)
       IS DISTINCT FROM (OLD.grade_id, OLD.shape_code, OLD.dia_mm, OLD.width_mm, OLD.thickness_mm, OLD.side_mm, OLD.af_mm, OLD.od_mm, OLD.id_mm, OLD.height_mm, OLD.wall_mm, OLD.length_mm) THEN
      RAISE EXCEPTION 'A product''s grade, shape and size never change: add the right product and deactivate this one (P02)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- size_key is computed after this trigger (a generated column), so it is left out of the comparison.
    IF (to_jsonb(NEW) - 'row_version' - 'size_key') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version' - 'size_key') THEN
      PERFORM erp.require_actor('product.edit', 'change a product');
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.hsn_id IS DISTINCT FROM OLD.hsn_id THEN
    IF NOT EXISTS (SELECT 1 FROM erp.hsn_code WHERE id = NEW.hsn_id AND kind = 'HSN' AND status = 'verified' AND is_active) THEN
      RAISE EXCEPTION 'A product needs a verified, active HSN code (G05)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.nesting AND NOT s.nesting_allowed THEN
    RAISE EXCEPTION 'Nesting is only for %s (CT12)', (SELECT string_agg(lower(name), ', ' ORDER BY sort_order) FROM erp.shape WHERE nesting_allowed)
      USING ERRCODE = 'restrict_violation';
  END IF;
  -- The reorder level's unit is fixed by the shape (owner, 28 Oct 2026, P13): mm, pieces or kg.
  IF NEW.reorder_basis IS NOT NULL AND NEW.reorder_basis <> s.reorder_unit THEN
    RAISE EXCEPTION 'The reorder level of a % is in %', lower(s.name), CASE s.reorder_unit WHEN 'mm' THEN 'mm' WHEN 'pcs' THEN 'pieces' ELSE 'kg' END
      USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT m.default_density INTO mat FROM erp.grade g JOIN erp.material m ON m.code = g.material_code WHERE g.id = NEW.grade_id;
  IF NEW.density IS NOT NULL AND NEW.density = mat THEN
    RAISE EXCEPTION 'Leave the density empty: % is already the material''s default (P07)', trim_scale(mat) USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_guard BEFORE INSERT OR UPDATE ON product FOR EACH ROW EXECUTE FUNCTION product_guard();

-- The Owner is alerted to every new product (P11), named as on screen.
CREATE OR REPLACE FUNCTION alert_new_product() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
  VALUES ('new_product', 'product', NEW.id, 'New product ' || NEW.code || ': ' || erp.product_label(NEW.id)
          || coalesce(' — added by ' || (SELECT full_name FROM erp.app_user WHERE id = erp.actor_id()), ''));
  RETURN NULL;
END $$;

-- A bar or pipe is bought in mill lengths: at least one, the first the PO default (P09; a block may have them).
-- Checked at the end of the transaction that adds the product or removes a mill length, whenever someone is acting.
CREATE FUNCTION check_product_mill_lengths() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid bigint;
BEGIN
  IF erp.actor_id() IS NULL THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'product' THEN pid := NEW.id; ELSE pid := OLD.product_id; END IF;
  IF EXISTS (SELECT 1 FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.id = pid AND s.mill_lengths = 'required')
     AND NOT EXISTS (SELECT 1 FROM erp.product_mill_length WHERE product_id = pid) THEN
    RAISE EXCEPTION 'A bar or pipe needs at least one mill length (P09)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER product_mill_lengths_given AFTER INSERT ON product
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_product_mill_lengths();
CREATE CONSTRAINT TRIGGER product_mill_length_kept AFTER DELETE ON product_mill_length
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_product_mill_lengths();

-- Mill lengths and the Tally link are parts of a product: added with it (product.create) or changed later (product.edit).
CREATE FUNCTION require_product_part_actor() RETURNS void LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id();
BEGIN
  IF a IS NOT NULL AND NOT (erp.user_may(a, 'product.create') OR erp.user_may(a, 'product.edit')) THEN
    RAISE EXCEPTION 'You do not have permission to change a product' USING ERRCODE = 'restrict_violation';
  END IF;
END $$;

CREATE FUNCTION product_mill_length_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_product_part_actor();
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.id = NEW.product_id AND s.mill_lengths = 'none') THEN
    RAISE EXCEPTION 'Only bars, pipes and blocks have mill lengths: a plate, ring or circle is kept by the piece (P09)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_mill_length_guard BEFORE INSERT OR UPDATE OR DELETE ON product_mill_length FOR EACH ROW EXECUTE FUNCTION product_mill_length_guard();

CREATE FUNCTION product_tally_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_product_part_actor();
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.tally_stock_item WHERE id = NEW.stock_item_id AND is_active) THEN
    RAISE EXCEPTION 'This Tally stock item is deactivated: pick an active one (P14)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_tally_item_guard BEFORE INSERT OR UPDATE OR DELETE ON product_tally_item FOR EACH ROW EXECUTE FUNCTION product_tally_item_guard();

-- A linked product keeps the stock item's HSN and unit (P14): checked at the end of the transaction, so the HSN
-- and the stock item can be changed together in one save.
CREATE FUNCTION check_product_tally_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM erp.product_tally_item pt JOIN erp.tally_stock_item s ON s.id = pt.stock_item_id JOIN erp.product p ON p.id = pt.product_id
              WHERE pt.product_id = NEW.id AND (s.hsn_id <> p.hsn_id OR s.unit <> p.stock_unit)) THEN
    RAISE EXCEPTION 'The linked Tally stock item has another HSN or unit: link a matching stock item, or remove the link (P14)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER product_tally_link_matches AFTER UPDATE OF hsn_id, stock_unit ON product
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_product_tally_link();

-- -----------------------------------------------------------------------------
-- 7. Reviewed versions (013) for the new records and the equivalent-grade approval
-- -----------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['grade', 'grade_equivalent', 'product'] LOOP
    EXECUTE format('ALTER TABLE erp.%I ADD COLUMN row_version bigint NOT NULL DEFAULT 1', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.bump_row_version()', 'zz_' || t || '_row_version', t);
  END LOOP;
END $$;
CREATE TRIGGER zz_grade_equivalent_review_guard BEFORE UPDATE ON grade_equivalent FOR EACH ROW EXECUTE FUNCTION review_guard();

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
    -- The pair and the two grades as the approver saw them (code, material, DIN, description).
    SELECT e.row_version || '.' || ga.row_version || '.' || gb.row_version INTO v
      FROM erp.grade_equivalent e JOIN erp.grade ga ON ga.id = e.grade_a JOIN erp.grade gb ON gb.id = e.grade_b WHERE e.id = p_id;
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
               -- Phase 2b2: grades with every spelling, products with their mill lengths and Tally links.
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
    IF o->>'status' IS DISTINCT FROM n->>'status' THEN k := 'grade_equivalent'; END IF;   -- approved, rejected or withdrawn
  END CASE;
  IF k IS NOT NULL AND NOT erp.was_reviewed(k, rid) THEN
    RAISE EXCEPTION 'An approval must say which version was reviewed: open it again, review it, then approve.' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 8. Import batches of grades and products, and Undo (C16 pattern)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION row_in_import_batch(tbl text, r jsonb, b bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN tbl IN ('customer', 'customer_site', 'vendor', 'tally_ledger', 'address', 'contact',
                 'hsn_code', 'hsn_rate', 'charge', 'tally_stock_item', 'grade', 'product') THEN (r->>'import_batch_id')::bigint IS NOT DISTINCT FROM b
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION import_batch_in_use(p_batch bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  customers bigint[]; sites bigint[]; vendors bigint[]; addresses bigint[]; contacts bigint[]; ledgers bigint[];
  codes bigint[]; rates bigint[]; charges bigint[]; items bigint[]; grades bigint[]; products bigint[];
  ids bigint[]; found text; r record;
BEGIN
  SELECT coalesce(array_agg(id), '{}') INTO customers FROM erp.customer WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO sites     FROM erp.customer_site WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO vendors   FROM erp.vendor WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO ledgers   FROM erp.tally_ledger WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO addresses FROM erp.address WHERE customer_site_id = ANY (sites) OR vendor_id = ANY (vendors);
  SELECT coalesce(array_agg(id), '{}') INTO contacts  FROM erp.contact WHERE customer_site_id = ANY (sites) OR vendor_id = ANY (vendors);
  SELECT coalesce(array_agg(id), '{}') INTO codes     FROM erp.hsn_code WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO rates     FROM erp.hsn_rate WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO charges   FROM erp.charge WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO items     FROM erp.tally_stock_item WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO grades    FROM erp.grade WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO products  FROM erp.product WHERE import_batch_id = p_batch;

  SELECT c.legal_name INTO found FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id
   WHERE c.id = ANY (customers) AND s.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN format('%s has a plant that was added after the import', found); END IF;

  SELECT 'an address or contact was added to one of its records after the import' INTO found
    FROM (SELECT import_batch_id FROM erp.address WHERE id = ANY (addresses)
          UNION ALL SELECT import_batch_id FROM erp.contact WHERE id = ANY (contacts)) x
   WHERE x.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  SELECT 'a GST rate was added to ' || h.code || ' after the import' INTO found
    FROM erp.hsn_rate hr JOIN erp.hsn_code h ON h.id = hr.hsn_id
   WHERE hr.hsn_id = ANY (codes) AND hr.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  SELECT 'a spelling was added to ' || g.code || ' after the import' INTO found
    FROM erp.grade_alias ga JOIN erp.grade g ON g.id = ga.grade_id
   WHERE ga.grade_id = ANY (grades) AND ga.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  SELECT 'a change request is open or recorded for one of its records' INTO found FROM erp.change_request
   WHERE (entity = 'customer' AND entity_id = ANY (customers)) OR (entity = 'customer_site' AND entity_id = ANY (sites))
      OR (entity = 'vendor' AND entity_id = ANY (vendors)) OR (entity = 'product' AND entity_id = ANY (products)) LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  FOR r IN
    SELECT src.relname AS src_table, a.attname AS col, tgt.relname AS tgt_table, format('%I.%I', ns.nspname, src.relname) AS qualified
      FROM pg_constraint c
      JOIN pg_class src ON src.oid = c.conrelid
      JOIN pg_namespace ns ON ns.oid = src.relnamespace
      JOIN pg_class tgt ON tgt.oid = c.confrelid
      JOIN pg_namespace tns ON tns.oid = tgt.relnamespace AND tns.nspname = 'erp'
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f'
       AND tgt.relname IN ('customer', 'customer_site', 'vendor', 'address', 'contact', 'tally_ledger',
                           'hsn_code', 'hsn_rate', 'charge', 'tally_stock_item', 'grade', 'product')
  LOOP
    -- The batch's own parts (plants, addresses, contacts, ledger links, rate lines, spellings, mill lengths,
    -- Tally links) are removed with it.
    CONTINUE WHEN (r.src_table, r.col) IN (('customer_site', 'customer_id'), ('address', 'customer_site_id'), ('address', 'vendor_id'),
                                          ('contact', 'customer_site_id'), ('contact', 'vendor_id'),
                                          ('customer_ledger', 'customer_id'), ('customer_ledger', 'customer_site_id'), ('customer_ledger', 'ledger_id'),
                                          ('vendor_ledger', 'vendor_id'), ('vendor_ledger', 'ledger_id'), ('hsn_rate', 'hsn_id'),
                                          ('grade_alias', 'grade_id'), ('product_mill_length', 'product_id'), ('product_tally_item', 'product_id'));
    ids := CASE r.tgt_table WHEN 'customer' THEN customers WHEN 'customer_site' THEN sites WHEN 'vendor' THEN vendors
                            WHEN 'address' THEN addresses WHEN 'contact' THEN contacts WHEN 'hsn_code' THEN codes
                            WHEN 'hsn_rate' THEN rates WHEN 'charge' THEN charges WHEN 'tally_stock_item' THEN items
                            WHEN 'grade' THEN grades WHEN 'product' THEN products ELSE ledgers END;
    CONTINUE WHEN cardinality(ids) = 0;
    EXECUTE format('SELECT 1 FROM %s WHERE %I = ANY ($1) LIMIT 1', r.qualified, r.col) INTO found USING ids;
    IF found IS NOT NULL THEN
      RETURN format('one of its records is already used (%s)', replace(r.src_table, '_', ' '));
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION undo_import_batch(p_batch bigint, p_user bigint, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE
  bt erp.import_batch; why text; n_customers int; n_sites int; n_vendors int; n_codes int; n_charges int; n_ledgers int; n_items int;
  n_grades int; n_products int;
BEGIN
  SELECT * INTO bt FROM erp.import_batch WHERE id = p_batch FOR UPDATE;
  IF bt.id IS NULL THEN RAISE EXCEPTION 'No such import' USING ERRCODE = 'restrict_violation'; END IF;
  IF bt.undone_at IS NOT NULL THEN RAISE EXCEPTION 'This import was already undone' USING ERRCODE = 'restrict_violation'; END IF;
  IF NOT erp.user_is_owner(p_user) THEN RAISE EXCEPTION 'Only an Owner can undo an import' USING ERRCODE = 'restrict_violation'; END IF;
  IF erp.actor_id() IS NOT NULL AND erp.actor_id() <> p_user THEN
    RAISE EXCEPTION 'The person undoing must be the one recorded' USING ERRCODE = 'restrict_violation';
  END IF;
  IF btrim(coalesce(p_reason, '')) = '' THEN RAISE EXCEPTION 'Give a reason for undoing the import' USING ERRCODE = 'restrict_violation'; END IF;
  why := erp.import_batch_in_use(p_batch);
  IF why IS NOT NULL THEN
    RAISE EXCEPTION 'This import cannot be undone: %', why USING ERRCODE = 'restrict_violation';
  END IF;

  PERFORM set_config('erp.undo_batch', p_batch::text, true);
  DELETE FROM erp.contact WHERE import_batch_id = p_batch;
  DELETE FROM erp.address WHERE import_batch_id = p_batch;
  DELETE FROM erp.customer_ledger WHERE customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = p_batch)
                                     OR customer_id IN (SELECT id FROM erp.customer WHERE import_batch_id = p_batch);
  DELETE FROM erp.vendor_ledger WHERE vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch);
  DELETE FROM erp.customer_site WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_sites = ROW_COUNT;
  DELETE FROM erp.customer WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_customers = ROW_COUNT;
  DELETE FROM erp.vendor WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_vendors = ROW_COUNT;
  DELETE FROM erp.product_tally_item WHERE product_id IN (SELECT id FROM erp.product WHERE import_batch_id = p_batch);
  DELETE FROM erp.product_mill_length WHERE product_id IN (SELECT id FROM erp.product WHERE import_batch_id = p_batch);
  DELETE FROM erp.product WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_products = ROW_COUNT;
  DELETE FROM erp.grade_alias WHERE grade_id IN (SELECT id FROM erp.grade WHERE import_batch_id = p_batch);
  DELETE FROM erp.grade WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_grades = ROW_COUNT;
  DELETE FROM erp.tally_stock_item WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_items = ROW_COUNT;
  DELETE FROM erp.charge WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_charges = ROW_COUNT;
  DELETE FROM erp.hsn_rate WHERE import_batch_id = p_batch;
  DELETE FROM erp.hsn_code WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_codes = ROW_COUNT;
  DELETE FROM erp.tally_ledger t WHERE t.import_batch_id = p_batch
     AND NOT EXISTS (SELECT 1 FROM erp.customer_ledger cl WHERE cl.ledger_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM erp.vendor_ledger vl WHERE vl.ledger_id = t.id);
  GET DIAGNOSTICS n_ledgers = ROW_COUNT;
  PERFORM set_config('erp.undo_batch', '', true);

  UPDATE erp.import_batch SET undone_by = p_user, undone_at = now(), undo_reason = btrim(p_reason) WHERE id = p_batch;
  RETURN jsonb_build_object('customers', n_customers, 'plants', n_sites, 'vendors', n_vendors, 'codes', n_codes,
                            'charges', n_charges, 'ledgers', n_ledgers, 'stockItems', n_items, 'grades', n_grades, 'products', n_products);
END $$;
REVOKE EXECUTE ON FUNCTION undo_import_batch(bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION undo_import_batch(bigint, bigint, text) TO erp_app;

-- Undo locks every record of the import before comparing versions (013, section 5); the same order, extended.
CREATE OR REPLACE FUNCTION lock_import_batch(p_batch bigint) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM erp.import_batch WHERE id = p_batch FOR UPDATE;
  PERFORM 1 FROM erp.customer WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.customer_site WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.vendor WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.address a
   WHERE a.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = p_batch)
      OR a.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch) ORDER BY a.id FOR UPDATE;
  PERFORM 1 FROM erp.contact k
   WHERE k.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = p_batch)
      OR k.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch) ORDER BY k.id FOR UPDATE;
  PERFORM 1 FROM erp.customer_ledger WHERE customer_id IN (SELECT id FROM erp.customer WHERE import_batch_id = p_batch) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.vendor_ledger WHERE vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch) ORDER BY vendor_id, ledger_id FOR UPDATE;
  PERFORM 1 FROM erp.tally_ledger WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.hsn_code WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.hsn_rate r
   WHERE r.import_batch_id = p_batch OR r.hsn_id IN (SELECT id FROM erp.hsn_code WHERE import_batch_id = p_batch) ORDER BY r.id FOR UPDATE;
  PERFORM 1 FROM erp.charge WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.tally_stock_item WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.grade WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.grade_alias WHERE grade_id IN (SELECT id FROM erp.grade WHERE import_batch_id = p_batch) ORDER BY alias_key FOR UPDATE;
  PERFORM 1 FROM erp.product WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.product_mill_length WHERE product_id IN (SELECT id FROM erp.product WHERE import_batch_id = p_batch) ORDER BY product_id, seq FOR UPDATE;
  PERFORM 1 FROM erp.product_tally_item WHERE product_id IN (SELECT id FROM erp.product WHERE import_batch_id = p_batch) ORDER BY company_id, product_id FOR UPDATE;
END $$;

-- -----------------------------------------------------------------------------
-- 9. The demo lock also looks at materials (owner, 13 Oct 2026); grades were already looked at
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION demo_rows() RETURNS TABLE (kind text, name text) LANGUAGE sql STABLE AS $$
  SELECT 'customer', legal_name FROM erp.customer WHERE upper(legal_name) LIKE 'DEMO %'
  UNION ALL SELECT 'plant', plant_name FROM erp.customer_site WHERE upper(plant_name) LIKE 'DEMO %'
  UNION ALL SELECT 'vendor', legal_name FROM erp.vendor WHERE upper(legal_name) LIKE 'DEMO %'
  UNION ALL SELECT 'product grade', code FROM erp.grade WHERE upper(code) LIKE 'DEMO %' OR upper(coalesce(description, '')) LIKE 'DEMO %'
  UNION ALL SELECT 'material', name FROM erp.material WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'HSN/SAC code', code || ' ' || description FROM erp.hsn_code WHERE upper(description) LIKE 'DEMO %'
  UNION ALL SELECT 'charge', name FROM erp.charge WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'Tally ledger', name FROM erp.tally_ledger WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'Tally stock item', name FROM erp.tally_stock_item WHERE upper(name) LIKE 'DEMO %'
$$;

-- -----------------------------------------------------------------------------
-- 10. Privileges: spellings, mill lengths and Tally links are parts of a record, replaced as a whole (logged)
-- -----------------------------------------------------------------------------
GRANT DELETE ON grade_alias, product_mill_length, product_tally_item TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE grade_equivalent_id_seq TO erp_app;
