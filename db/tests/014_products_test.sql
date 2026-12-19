-- Tests for db/schema/014_products.sql (Phase 2b2) — every test names the rule it proves.
-- Run with db/tests/run.sh. Uses invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

-- Refused, and for the reason given (a fragment of the message).
CREATE FUNCTION pg_temp.refused(rule text, name text, q text, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    RAISE EXCEPTION 'NO_ERROR';
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail)
    VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0,
            CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

SET CONSTRAINTS ALL DEFERRED;

-- ---------- fixtures (demo), entered as setup (nobody acting) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO PR Owner'), ('DEMO PR Owner Two'), ('DEMO PR Head'), ('DEMO PR Sales'), ('DEMO PR Stores');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO PR Owner' THEN 'owner' WHEN 'DEMO PR Owner Two' THEN 'owner'
                                                      WHEN 'DEMO PR Head' THEN 'accounts_head' WHEN 'DEMO PR Sales' THEN 'sales' ELSE 'stores_dispatch' END
 WHERE u.full_name LIKE 'DEMO PR %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.g(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.grade WHERE code = c $$;
CREATE FUNCTION pg_temp.hsn(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.hsn_code WHERE code = c $$;
CREATE FUNCTION pg_temp.p(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE erp.product_label(id) = c $$;
CREATE FUNCTION pg_temp.w(shape text, dims text, len numeric, density numeric) RETURNS numeric LANGUAGE sql AS $$
  SELECT erp.shape_weight_kg(shape, dims::jsonb, len, density) $$;

SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
  ('7228', 'HSN', 'DEMO Bars and rods of other alloy steel', 'verified', pg_temp.uid('DEMO PR Owner'), now()),
  ('7224', 'HSN', 'DEMO Other alloy steel semi-finished', 'verified', pg_temp.uid('DEMO PR Owner'), now()),
  ('996511', 'SAC', 'DEMO Freight', 'verified', pg_temp.uid('DEMO PR Owner'), now());
INSERT INTO hsn_code (code, kind, description) VALUES ('7226', 'HSN', 'DEMO Provisional flat-rolled');
INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) VALUES
  (1, 'DEMO Alloy Bars 7228', pg_temp.hsn('7228'), 'kg'), (1, 'DEMO Blocks 7224', pg_temp.hsn('7224'), 'kg'), (1, 'DEMO Bars by piece', pg_temp.hsn('7228'), 'pcs');

-- ---------- P07 materials ----------
SELECT pg_temp.eq('P07', 'Default densities: tool, alloy, carbon and mild steel 7.85; stainless 7.90; aluminium 2.70; brass 8.50; copper 8.96; other none',
  (SELECT string_agg(code || '=' || coalesce(trim_scale(default_density)::text, '—'), ',' ORDER BY code) FROM material),
  'ALLOY=7.85,ALUMINIUM=2.7,BRASS=8.5,CARBON=7.85,COPPER=8.96,MILD=7.85,OTHER=—,STAINLESS=7.9,TOOL=7.85');
SELECT pg_temp.act('DEMO PR Sales');
SELECT pg_temp.refused('P07', 'Sales cannot add a material', $q$INSERT INTO material (code, name, default_density) VALUES ('TITANIUM', 'DEMO Titanium', 4.51)$q$, 'permission to add or change a material');
SELECT pg_temp.act('DEMO PR Owner');
SELECT pg_temp.ok('P07', 'An Owner adds a material with its default density', $q$INSERT INTO material (code, name, default_density, created_by) VALUES ('TITANIUM', 'DEMO Titanium', 4.51, pg_temp.uid('DEMO PR Owner'))$q$);
SELECT pg_temp.refused('P07', 'A density of 100 or more does not fit (at most 99.999)', $q$INSERT INTO material (code, name, default_density) VALUES ('LEADX', 'DEMO Heavy', 100)$q$, 'numeric field overflow');

-- ---------- P03 grades, P04 spellings ----------
SELECT pg_temp.act('DEMO PR Sales');
SELECT pg_temp.refused('P03', 'Only an Owner adds a grade (grade.manage): Sales is refused', $q$INSERT INTO grade (code, material_code) VALUES ('DEMO EN31', 'ALLOY')$q$, 'permission to add a grade');
SELECT pg_temp.act('DEMO PR Owner');
SELECT pg_temp.ok('P03', 'An Owner adds EN31 (alloy), P20 (tool, DIN 1.2311), DEMO 2311 (tool, DIN 1.2311), D2 (tool) and Inconel 718 (other)',
  $q$INSERT INTO grade (code, material_code, din_number, description, created_by) VALUES
       ('EN31', 'ALLOY', NULL, 'DEMO bearing steel', pg_temp.uid('DEMO PR Owner')),
       ('P20', 'TOOL', '1.2311', 'DEMO plastic mould steel', pg_temp.uid('DEMO PR Owner')),
       ('DEMO 2311', 'TOOL', '1.2311', 'DEMO mould steel from another mill', pg_temp.uid('DEMO PR Owner')),
       ('D2', 'TOOL', '1.2379', 'DEMO cold work', pg_temp.uid('DEMO PR Owner')),
       ('INCONEL 718', 'OTHER', NULL, 'DEMO nickel alloy', pg_temp.uid('DEMO PR Owner'))$q$);
SELECT pg_temp.eq('P04', 'A grade''s own code is its first spelling', (SELECT alias || '/' || alias_key || '/' || is_code FROM grade_alias WHERE grade_id = pg_temp.g('EN31')), 'EN31/EN31/true');
SELECT pg_temp.refused('P03', 'EN-31 is the same grade as EN31 and is refused', $q$INSERT INTO grade (code, material_code) VALUES ('EN-31', 'ALLOY')$q$, 'grade_code_uq');
SELECT pg_temp.refused('P03', 'A DIN number not written as 1.2311 is refused', $q$INSERT INTO grade (code, material_code, din_number) VALUES ('H13', 'TOOL', '12344')$q$, 'grade_din_format');
SELECT pg_temp.refused('P03', 'A grade code with no letter or digit is refused', $q$INSERT INTO grade (code, material_code) VALUES ('--', 'TOOL')$q$, 'grade_code_length');
SELECT pg_temp.ok('P04', 'Alias 535A99 is added to EN31', $q$INSERT INTO grade_alias (alias_key, alias, grade_id) VALUES (grade_key('535-A-99'), '535-A-99', pg_temp.g('EN31'))$q$);
SELECT pg_temp.refused('P04', 'An alias that is another grade''s code (P-20) is refused', $q$INSERT INTO grade_alias (alias_key, alias, grade_id) VALUES (grade_key('P-20'), 'P-20', pg_temp.g('EN31'))$q$, 'grade_alias_pkey');
SELECT pg_temp.refused('P04', 'A new grade whose code is an existing alias (535 A 99) is refused', $q$INSERT INTO grade (code, material_code) VALUES ('535 A 99', 'ALLOY')$q$, 'grade_alias_pkey');
SELECT pg_temp.eq('P04', 'EN-31, en 31 and 535a99 all find EN31', (SELECT count(DISTINCT grade_by_spelling(s)) FROM unnest(ARRAY['EN-31', 'en 31', '535a99', 'EN31']) s), 1::bigint);
SELECT pg_temp.eq('P04', '… and that grade is EN31', grade_by_spelling('en 31'), pg_temp.g('EN31'));
SELECT pg_temp.refused('P04', 'A grade''s own code is always one of its spellings', $q$DELETE FROM grade_alias WHERE alias_key = 'EN31'$q$, 'own code');
SELECT pg_temp.refused('P04', 'A spelling is not changed in place', $q$UPDATE grade_alias SET grade_id = pg_temp.g('P20') WHERE alias_key = '535A99'$q$, 'not changed');
SELECT pg_temp.act('DEMO PR Sales');
SELECT pg_temp.refused('P04', 'Sales cannot remove an alias', $q$DELETE FROM grade_alias WHERE alias_key = '535A99'$q$, 'permission to remove');
SELECT pg_temp.act('DEMO PR Owner');
SELECT pg_temp.refused('P03', 'A grade''s code never changes', $q$UPDATE grade SET code = 'EN 31 X' WHERE code = 'EN31'$q$, 'code never changes');
SELECT pg_temp.refused('P03', 'A deactivated grade needs a reason', $q$UPDATE grade SET is_active = false WHERE code = 'D2'$q$, 'grade_inactive_reason');
SELECT pg_temp.refused('P07', 'A material in use keeps its density', $q$UPDATE material SET default_density = 7.80 WHERE code = 'ALLOY'$q$, 'density stays');

-- ---------- P04, P05 equivalent grades ----------
SELECT pg_temp.act('DEMO PR Stores');
SELECT pg_temp.refused('P04', 'Stores cannot propose equivalent grades', $q$INSERT INTO grade_equivalent (grade_a, grade_b, proposed_by) VALUES (least(pg_temp.g('P20'), pg_temp.g('DEMO 2311')), greatest(pg_temp.g('P20'), pg_temp.g('DEMO 2311')), pg_temp.uid('DEMO PR Stores'))$q$, 'permission to propose');
SELECT pg_temp.act('DEMO PR Sales');
SELECT pg_temp.ok('P04', 'Sales proposes P20 = DEMO 2311 (same DIN 1.2311)', $q$INSERT INTO grade_equivalent (grade_a, grade_b, proposed_by, note) VALUES (least(pg_temp.g('P20'), pg_temp.g('DEMO 2311')), greatest(pg_temp.g('P20'), pg_temp.g('DEMO 2311')), pg_temp.uid('DEMO PR Sales'), 'DEMO mill certificate')$q$);
CREATE FUNCTION pg_temp.eqv() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.grade_equivalent WHERE note = 'DEMO mill certificate' AND status <> 'rejected' $$;
SELECT pg_temp.eq('P04', 'Two grades with the same DIN number are equivalent "by DIN"', (SELECT basis FROM grade_equivalent WHERE id = pg_temp.eqv()), 'din');
SELECT pg_temp.refused('P04', 'The same pair cannot be proposed twice', $q$INSERT INTO grade_equivalent (grade_a, grade_b, proposed_by) VALUES (least(pg_temp.g('P20'), pg_temp.g('DEMO 2311')), greatest(pg_temp.g('P20'), pg_temp.g('DEMO 2311')), pg_temp.uid('DEMO PR Sales'))$q$, 'grade_equivalent_pair_uq');
SELECT pg_temp.refused('P04', 'Sales cannot approve an equivalence', $q$SELECT require_reviewed('grade_equivalent', pg_temp.eqv(), review_version('grade_equivalent', pg_temp.eqv()));
     UPDATE grade_equivalent SET status = 'approved', decided_by = pg_temp.uid('DEMO PR Sales'), decided_at = now() WHERE id = pg_temp.eqv()$q$, 'permission to approve');
SELECT pg_temp.eq('P05', 'Before approval, P20 is offered only as itself', (SELECT count(*) FROM grades_equivalent_to(pg_temp.g('P20'))), 1::bigint);
SELECT pg_temp.act('DEMO PR Owner');
SELECT pg_temp.refused('2B2-REVIEW', 'P04 — An equivalence is not approved without saying which version was reviewed',
  $q$UPDATE grade_equivalent SET status = 'approved', decided_by = pg_temp.uid('DEMO PR Owner'), decided_at = now() WHERE id = pg_temp.eqv()$q$, 'which version was reviewed');
CREATE TEMP TABLE seen AS SELECT review_version('grade_equivalent', pg_temp.eqv()) AS v;
UPDATE grade SET description = 'DEMO changed after the Owner opened it' WHERE code = 'DEMO 2311';
SELECT pg_temp.refused('2B2-REVIEW', 'P04 — … nor with the version from before one of the two grades was changed',
  $q$SELECT require_reviewed('grade_equivalent', pg_temp.eqv(), (SELECT v FROM seen));
     UPDATE grade_equivalent SET status = 'approved', decided_by = pg_temp.uid('DEMO PR Owner'), decided_at = now() WHERE id = pg_temp.eqv()$q$, 'This was changed after you opened it');
SELECT pg_temp.ok('P04', 'An Owner approves the equivalence on the version reviewed',
  $q$SELECT require_reviewed('grade_equivalent', pg_temp.eqv(), review_version('grade_equivalent', pg_temp.eqv()));
     UPDATE grade_equivalent SET status = 'approved', decided_by = pg_temp.uid('DEMO PR Owner'), decided_at = now() WHERE id = pg_temp.eqv()$q$);
SELECT pg_temp.eq('P05', 'Approved: P20 or DEMO 2311 may be offered for P20 (never another grade)', (SELECT string_agg(g.code, ',' ORDER BY g.code) FROM grades_equivalent_to(pg_temp.g('P20')) x JOIN grade g ON g.id = x), 'DEMO 2311,P20');
SELECT pg_temp.refused('P04', 'An approved equivalence is not approved again or changed', $q$SELECT require_reviewed('grade_equivalent', pg_temp.eqv(), review_version('grade_equivalent', pg_temp.eqv()));
     UPDATE grade_equivalent SET status = 'rejected' WHERE id = pg_temp.eqv()$q$, 'approved or rejected once');
SELECT pg_temp.refused('P04', 'Withdrawing needs a reason', $q$SELECT require_reviewed('grade_equivalent', pg_temp.eqv(), review_version('grade_equivalent', pg_temp.eqv()));
     UPDATE grade_equivalent SET status = 'withdrawn', withdrawn_by = pg_temp.uid('DEMO PR Owner'), withdrawn_at = now() WHERE id = pg_temp.eqv()$q$, 'grade_equivalent_withdrawn');
SELECT pg_temp.ok('P04', 'An Owner withdraws it with a reason, on the version reviewed', $q$SELECT require_reviewed('grade_equivalent', pg_temp.eqv(), review_version('grade_equivalent', pg_temp.eqv()));
     UPDATE grade_equivalent SET status = 'withdrawn', withdrawn_by = pg_temp.uid('DEMO PR Owner'), withdrawn_at = now(), withdraw_reason = 'DEMO wrong certificate' WHERE id = pg_temp.eqv()$q$);
SELECT pg_temp.eq('P05', 'Withdrawn: P20 is offered only as itself again', (SELECT count(*) FROM grades_equivalent_to(pg_temp.g('P20'))), 1::bigint);
SELECT pg_temp.refused('P04', 'Equivalences are never deleted', $q$DELETE FROM grade_equivalent$q$, 'never deleted');
SELECT pg_temp.act('DEMO PR Head');
INSERT INTO role_permission (role_id, permission_key) SELECT id, 'grade.manage' FROM role WHERE key = 'accounts_head';
INSERT INTO grade_equivalent (grade_a, grade_b, proposed_by, note) VALUES (least(pg_temp.g('D2'), pg_temp.g('P20')), greatest(pg_temp.g('D2'), pg_temp.g('P20')), pg_temp.uid('DEMO PR Head'), 'DEMO chosen pair');
SELECT pg_temp.eq('P04', 'A chosen pair of different DIN numbers is "chosen"', (SELECT basis FROM grade_equivalent WHERE note = 'DEMO chosen pair'), 'chosen');
SELECT pg_temp.refused('P04', 'Someone who is not an Owner does not decide their own proposal',
  $q$SELECT require_reviewed('grade_equivalent', id, review_version('grade_equivalent', id)) FROM grade_equivalent WHERE note = 'DEMO chosen pair';
     UPDATE grade_equivalent SET status = 'approved', decided_by = pg_temp.uid('DEMO PR Head'), decided_at = now() WHERE note = 'DEMO chosen pair'$q$, 'someone other than the person who proposed');
DELETE FROM role_permission WHERE permission_key = 'grade.manage' AND role_id = (SELECT id FROM role WHERE key = 'accounts_head');

-- ---------- P06 the twelve shapes and worked examples (P08: kg to 3 decimals) ----------
SELECT pg_temp.eq('P06', 'Fifteen shapes, each with its own formula (the three structural sections since 025)',
  (SELECT string_agg(code || ' ' || formula, '; ' ORDER BY sort_order) FROM shape),
  'ROUND π/4 × D² × L; FLAT W × T × L; SQUARE S² × L; HEX 0.866 × AF² × L; PLATE T × W × L; BLOCK W × T × L; RING π/4 × (OD² − ID²) × H; CIRCLE π/4 × D² × T; ROUND_PIPE π × (OD − t) × t × L; SEAMLESS_TUBE π × (OD − t) × t × L; SQUARE_PIPE (S² − (S − 2t)²) × L; RECT_PIPE (W × H − (W − 2t) × (H − 2t)) × L; CHANNEL kg per metre × L; ANGLE kg per metre × L; BEAM kg per metre × L');
SELECT pg_temp.eq('P06', 'Round: EN31 Ø50 × 1 m at 7.85 = 15.413 kg', pg_temp.w('ROUND', '{"dia": 50}', 1000, 7.85), 15.413);
SELECT pg_temp.eq('P06', 'Flat: P20 100 × 50 × 1 m at 7.85 = 39.250 kg', pg_temp.w('FLAT', '{"width": 100, "thickness": 50}', 1000, 7.85), 39.250);
SELECT pg_temp.eq('P06', 'Hex: AF 20 × 1 m at 7.85 = 2.719 kg (0.866 × AF², kept exactly)', pg_temp.w('HEX', '{"af": 20}', 1000, 7.85), 2.719);
SELECT pg_temp.eq('P07', 'Round: Inconel Ø40 × 1 m at 8.19 = 10.292 kg', pg_temp.w('ROUND', '{"dia": 40}', 1000, 8.19), 10.292);
SELECT pg_temp.eq('P06', 'Square: 50 × 1 m at 7.85 = 19.625 kg', pg_temp.w('SQUARE', '{"side": 50}', 1000, 7.85), 19.625);
SELECT pg_temp.eq('P06', 'Plate: T 20, a piece of 1000 × 2000 at 7.85 = 314.000 kg', pg_temp.w('PLATE', '{"thickness": 20, "width": 1000, "length": 2000}', NULL, 7.85), 314.000);
SELECT pg_temp.eq('P06', 'Block: 200 × 100 × 1 m at 7.85 = 157.000 kg (owner, 28 Oct 2026: its length is per piece, like a flat bar)', pg_temp.w('BLOCK', '{"width": 200, "thickness": 100}', 1000, 7.85), 157.000);
SELECT pg_temp.eq('P06', 'Block: a piece 200 × 100 × 50 at 7.85 = 7.850 kg', pg_temp.w('BLOCK', '{"width": 200, "thickness": 100}', 50, 7.85), 7.850);
SELECT pg_temp.eq('P06', 'Ring: OD 200 × ID 100 × H 50 at 7.85 = 9.248 kg', pg_temp.w('RING', '{"od": 200, "id": 100, "height": 50}', NULL, 7.85), 9.248);
SELECT pg_temp.eq('P06', 'Circle: Ø300 × 25 at 7.85 = 13.872 kg', pg_temp.w('CIRCLE', '{"dia": 300, "thickness": 25}', NULL, 7.85), 13.872);
SELECT pg_temp.eq('P06', 'Round pipe: OD 60.3 × wall 3.91 × 1 m at 7.85 = 5.437 kg', pg_temp.w('ROUND_PIPE', '{"od": 60.3, "wall": 3.91}', 1000, 7.85), 5.437);
SELECT pg_temp.eq('P06', 'Seamless tube: stainless OD 50 × wall 5 × 1 m at 7.90 = 5.584 kg', pg_temp.w('SEAMLESS_TUBE', '{"od": 50, "wall": 5}', 1000, 7.90), 5.584);
SELECT pg_temp.eq('P06', 'Square pipe: 50 × wall 3 × 1 m at 7.85 = 4.427 kg', pg_temp.w('SQUARE_PIPE', '{"side": 50, "wall": 3}', 1000, 7.85), 4.427);
SELECT pg_temp.eq('P06', 'Rectangle pipe: 80 × 40 × wall 4 × 1 m at 7.85 = 7.034 kg', pg_temp.w('RECT_PIPE', '{"width": 80, "height": 40, "wall": 4}', 1000, 7.85), 7.034);
SELECT pg_temp.eq('P08', 'Every weight is exact numeric with 3 decimals (never floating point)', pg_typeof(pg_temp.w('ROUND', '{"dia": 50}', 1000, 7.85))::text || ':' || scale(pg_temp.w('ROUND', '{"dia": 50}', 1000, 7.85)), 'numeric:3');
SELECT pg_temp.eq('P08', 'No weight function uses floating point (pi(), ^, ::float)',
  (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'erp' AND p.proname IN ('shape_volume_mm3', 'shape_weight_kg', 'calc_weight_kg', 'product_piece_weight_kg', 'exact_pi')
      AND (p.prosrc ~ '(^|[^_])pi\(\)' OR p.prosrc ~ '\^' OR p.prosrc ~* '::(float|double|real)')), 0::bigint);

-- ---------- impossible sizes, in plain words ----------
SELECT pg_temp.eq('P06', 'Ring: ID ≥ OD is refused', size_problem('RING', '{"od": 100, "id": 100, "height": 20}')->>'message', 'The inner diameter ID must be smaller than the outer diameter OD.');
SELECT pg_temp.eq('P06', 'Round pipe: a wall of half the OD or more is refused', size_problem('ROUND_PIPE', '{"od": 60, "wall": 30}')->>'message', 'The wall thickness t must be less than half the outer diameter OD.');
SELECT pg_temp.eq('P06', 'Seamless tube: the same rule', size_problem('SEAMLESS_TUBE', '{"od": 60, "wall": 31}')->>'dim', 'wall');
SELECT pg_temp.eq('P06', 'Square pipe: a wall of half the side is refused', size_problem('SQUARE_PIPE', '{"side": 50, "wall": 25}')->>'message', 'The wall thickness t must be less than half the side S.');
SELECT pg_temp.eq('P06', 'Rectangle pipe: a wall of half the smaller side is refused', size_problem('RECT_PIPE', '{"width": 80, "height": 40, "wall": 20}')->>'message', 'The wall thickness t must be less than half the smaller side (width W or height H).');
SELECT pg_temp.eq('P06', 'A round bar has no width', size_problem('ROUND', '{"dia": 50, "width": 10}')->>'message', 'A round bar has no width W.');
SELECT pg_temp.eq('P06', 'A missing size is named', size_problem('FLAT', '{"width": 100}')->>'message', 'Enter the thickness T in mm.');
SELECT pg_temp.eq('P06', 'A size of 0 is refused', size_problem('SQUARE', '{"side": 0}')->>'message', 'The side S must be more than 0 mm.');
SELECT pg_temp.eq('P06', 'A plate is identified by its thickness: its width and length are per piece (owner, 28 Oct 2026)', size_problem('PLATE', '{"thickness": 20, "width": 1000}')->>'message', 'A plate has no width W.');
SELECT pg_temp.eq('P06', '… and the weight preview of a plate needs the piece''s width and length', size_problem('PLATE', '{"thickness": 20, "width": 1000}', true)->>'message', 'Enter the length L in mm.');
SELECT pg_temp.eq('P06', 'A good size has no problem', size_problem('RECT_PIPE', '{"width": 80, "height": 40, "wall": 4}'), NULL::jsonb);

-- ---------- P02, P06–P14 products ----------
SELECT pg_temp.act('DEMO PR Stores');
SELECT pg_temp.refused('P11', 'Stores cannot add a product', $q$INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) VALUES (pg_temp.g('EN31'), 'ROUND', 50, pg_temp.hsn('7228'))$q$, 'permission to add a product');
SELECT pg_temp.act('DEMO PR Sales');
SELECT pg_temp.refused('P09', 'A bar without a mill length is refused', $q$INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) VALUES (pg_temp.g('EN31'), 'ROUND', 50, pg_temp.hsn('7228'))$q$, 'at least one mill length');
SELECT pg_temp.ok('P02', 'Sales adds EN31 Round Ø50 with mill lengths 5500 (default) and 6000',
  $q$WITH p AS (INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, created_by) VALUES (pg_temp.g('EN31'), 'ROUND', 50, pg_temp.hsn('7228'), pg_temp.uid('DEMO PR Sales')) RETURNING id)
     INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, s, l FROM p, (VALUES (1, 5500), (2, 6000)) v(s, l)$q$);
SELECT pg_temp.eq('P02', 'The product is named grade + shape + size', (SELECT erp.product_label(id) FROM product ORDER BY id DESC LIMIT 1), 'EN31 Round Ø50');
SELECT pg_temp.refused('P02', 'The same grade + shape + size again (50.00) is refused', $q$WITH p AS (INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) VALUES (grade_by_spelling('EN-31'), 'ROUND', 50.00, pg_temp.hsn('7228')) RETURNING id)
     INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM p$q$, 'product_grade_size_uq');
SELECT pg_temp.refused('P06', 'An impossible size is refused by the database too', $q$INSERT INTO product (grade_id, shape_code, od_mm, id_mm, height_mm, hsn_id) VALUES (pg_temp.g('EN31'), 'RING', 100, 120, 30, pg_temp.hsn('7228'))$q$, 'inner diameter ID must be smaller');
SELECT pg_temp.refused('G05', 'A product with a provisional HSN is refused', $q$INSERT INTO product (grade_id, shape_code, width_mm, thickness_mm, hsn_id) VALUES (pg_temp.g('P20'), 'BLOCK', 200, 100, pg_temp.hsn('7226'))$q$, 'verified, active HSN');
SELECT pg_temp.refused('G05', 'A product with a SAC code is refused', $q$INSERT INTO product (grade_id, shape_code, width_mm, thickness_mm, hsn_id) VALUES (pg_temp.g('P20'), 'BLOCK', 200, 100, pg_temp.hsn('996511'))$q$, 'verified, active HSN');
SELECT pg_temp.refused('P06', 'A block is the grade + width × thickness: its length is per piece, not part of the product', $q$INSERT INTO product (grade_id, shape_code, width_mm, thickness_mm, length_mm, hsn_id) VALUES (pg_temp.g('P20'), 'BLOCK', 200, 100, 50, pg_temp.hsn('7224'))$q$, 'A block has no length L');
SELECT pg_temp.ok('P10', 'P20 Block 200 × 100, bought in kg and sold by the piece, needs no mill length (they are optional for a block)',
  $q$INSERT INTO product (grade_id, shape_code, width_mm, thickness_mm, hsn_id, buy_unit, sell_unit) VALUES (pg_temp.g('P20'), 'BLOCK', 200, 100, pg_temp.hsn('7224'), 'kg', 'pcs')$q$);
SELECT pg_temp.eq('P06', 'A block piece of 50 mm weighs 7.850 kg', calc_weight_kg(pg_temp.p('P20 Block 200 × 100'), 50), 7.850);
SELECT pg_temp.eq('P06', '… and the block weighs 157.000 kg per metre', calc_weight_kg(pg_temp.p('P20 Block 200 × 100'), 1000), 157.000);
SELECT pg_temp.eq('P08', '4 pieces of 50 mm weigh 31.400 kg', calc_weight_kg(pg_temp.p('P20 Block 200 × 100'), 50, 4), 31.400);
SELECT pg_temp.ok('P09', 'A block may have mill lengths (a long block bought by length)', $q$INSERT INTO product_mill_length (product_id, seq, length_mm) VALUES (pg_temp.p('P20 Block 200 × 100'), 1, 3000)$q$);
SELECT pg_temp.ok('P09', '… and may have none again', $q$DELETE FROM product_mill_length WHERE product_id = pg_temp.p('P20 Block 200 × 100')$q$);
SELECT pg_temp.refused('CT12', 'Nesting is refused on a block', $q$UPDATE product SET nesting = true WHERE id = pg_temp.p('P20 Block 200 × 100')$q$, 'Nesting is only for plate');
SELECT pg_temp.ok('CT12', 'A D2 plate 20 thick with Nesting ticked saves (plates only; owner, 28 Oct 2026)',
  $q$INSERT INTO product (grade_id, shape_code, thickness_mm, hsn_id, nesting) VALUES (pg_temp.g('D2'), 'PLATE', 20, pg_temp.hsn('7224'), true)$q$);
SELECT pg_temp.eq('P06', 'A plate piece of 1000 × 2000 weighs 314.000 kg', product_piece_weight_kg(pg_temp.p('D2 Plate 20 thick'), '{"width": 1000, "length": 2000}'), 314.000);
SELECT pg_temp.eq('P06', 'A plate''s weight needs the piece size', calc_weight_kg(pg_temp.p('D2 Plate 20 thick'), 1000), NULL::numeric);
SELECT pg_temp.eq('P13', 'The reorder unit is fixed by the shape: mm for bars, pipes and blocks; pieces for rings and circles; kg for plates',
  (SELECT string_agg(code || '=' || reorder_unit, ',' ORDER BY sort_order) FROM shape),
  'ROUND=mm,FLAT=mm,SQUARE=mm,HEX=mm,PLATE=kg,BLOCK=mm,RING=pcs,CIRCLE=pcs,ROUND_PIPE=mm,SEAMLESS_TUBE=mm,SQUARE_PIPE=mm,RECT_PIPE=mm,CHANNEL=mm,ANGLE=mm,BEAM=mm');
SELECT pg_temp.refused('P13', 'A reorder level in mm is refused for a plate (kg)', $q$UPDATE product SET reorder_basis = 'mm', reorder_level = 5000 WHERE id = pg_temp.p('D2 Plate 20 thick')$q$, 'The reorder level of a plate is in kg');
SELECT pg_temp.refused('P13', 'A reorder level in kg is refused for a bar (mm)', $q$UPDATE product SET reorder_basis = 'kg', reorder_level = 500 WHERE id = pg_temp.p('EN31 Round Ø50')$q$, 'The reorder level of a round bar is in mm');
SELECT pg_temp.refused('P13', 'A reorder level in mm is a whole number', $q$UPDATE product SET reorder_basis = 'mm', reorder_level = 5000.5 WHERE id = pg_temp.p('EN31 Round Ø50')$q$, 'product_reorder_whole');
SELECT pg_temp.ok('P13', 'A reorder level of 500.125 kg saves for a plate (3 decimals)', $q$UPDATE product SET reorder_basis = 'kg', reorder_level = 500.125 WHERE id = pg_temp.p('D2 Plate 20 thick')$q$);
SELECT pg_temp.ok('P13', 'A reorder level of 30000 mm saves for a bar', $q$UPDATE product SET reorder_basis = 'mm', reorder_level = 30000 WHERE id = pg_temp.p('EN31 Round Ø50')$q$);
SELECT pg_temp.ok('P13', 'A reorder level of 3000 mm saves for a block', $q$UPDATE product SET reorder_basis = 'mm', reorder_level = 3000 WHERE id = pg_temp.p('P20 Block 200 × 100')$q$);
SELECT pg_temp.ok('P13', 'A ring with a reorder level of 4 pieces saves',
  $q$INSERT INTO product (grade_id, shape_code, od_mm, id_mm, height_mm, hsn_id, reorder_basis, reorder_level) VALUES (pg_temp.g('EN31'), 'RING', 200, 100, 50, pg_temp.hsn('7228'), 'pcs', 4)$q$);
SELECT pg_temp.refused('P13', 'A reorder level in pieces is a whole number', $q$UPDATE product SET reorder_level = 4.5 WHERE id = pg_temp.p('EN31 Ring OD 200 × ID 100 × H 50')$q$, 'product_reorder_whole');
SELECT pg_temp.refused('P09', 'A ring has no mill length', $q$INSERT INTO product_mill_length (product_id, seq, length_mm) VALUES (pg_temp.p('EN31 Ring OD 200 × ID 100 × H 50'), 1, 3000)$q$, 'Only bars, pipes and blocks');
SELECT pg_temp.ok('P13', 'Removing a reorder level clears both the unit and the level', $q$UPDATE product SET reorder_basis = NULL, reorder_level = NULL WHERE id = pg_temp.p('P20 Block 200 × 100')$q$);
SELECT pg_temp.refused('P07', 'An "other" material without a density is refused', $q$WITH p AS (INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) VALUES (pg_temp.g('INCONEL 718'), 'ROUND', 40, pg_temp.hsn('7228')) RETURNING id)
     INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 3000 FROM p$q$, 'Enter the density');
SELECT pg_temp.ok('P07', 'Inconel 718 Round Ø40 with density 8.19 saves', $q$WITH p AS (INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, density) VALUES (pg_temp.g('INCONEL 718'), 'ROUND', 40, pg_temp.hsn('7228'), 8.19) RETURNING id)
     INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 3000 FROM p$q$);
SELECT pg_temp.eq('P07', 'Inconel Ø40 × 1 m = 10.292 kg with its own density', calc_weight_kg(pg_temp.p('INCONEL 718 Round Ø40'), 1000), 10.292);
SELECT pg_temp.eq('P06', 'EN31 Ø50 × 1 m = 15.413 kg with the material''s density', calc_weight_kg(pg_temp.p('EN31 Round Ø50'), 1000), 15.413);
SELECT pg_temp.refused('P07', 'A density equal to the material''s default is left empty', $q$UPDATE product SET density = 7.85 WHERE id = pg_temp.p('EN31 Round Ø50')$q$, 'Leave the density empty');
SELECT pg_temp.refused('P02', 'A product''s size never changes', $q$UPDATE product SET dia_mm = 55 WHERE id = pg_temp.p('EN31 Round Ø50')$q$, 'grade, shape and size never change');
SELECT pg_temp.refused('P09', 'The last mill length of a bar cannot be removed', $q$DELETE FROM product_mill_length WHERE product_id = pg_temp.p('INCONEL 718 Round Ø40')$q$, 'at least one mill length');
SELECT pg_temp.refused('P12', 'A product is deactivated only with a reason', $q$UPDATE product SET is_active = false WHERE id = pg_temp.p('EN31 Round Ø50')$q$, 'product_inactive_reason');
SELECT pg_temp.refused('P12', 'Products are never deleted', $q$DELETE FROM product WHERE id = pg_temp.p('D2 Plate 20 thick')$q$, 'never deleted');
SELECT pg_temp.eq('P11', 'The Owner is alerted to every new product, named as on screen',
  (SELECT string_agg(message, ' | ' ORDER BY id) FROM owner_alert WHERE kind = 'new_product' AND message LIKE '%DEMO PR Sales'),
  (SELECT string_agg('New product ' || code || ': ' || product_label(id) || ' — added by DEMO PR Sales', ' | ' ORDER BY id) FROM product));
SELECT pg_temp.act('DEMO PR Stores');
SELECT pg_temp.refused('P12', 'Stores cannot change a product', $q$UPDATE product SET reorder_level = 600 WHERE id = pg_temp.p('D2 Plate 20 thick')$q$, 'permission to change a product');
SELECT pg_temp.act('DEMO PR Sales');

-- ---------- P14 the Tally stock item link ----------
SELECT pg_temp.refused('P14', 'Linking a stock item with another HSN is refused', $q$INSERT INTO product_tally_item VALUES (1, pg_temp.p('EN31 Round Ø50'), (SELECT id FROM tally_stock_item WHERE name = 'DEMO Blocks 7224'))$q$, 'match the product''s HSN and unit');
SELECT pg_temp.refused('P14', 'Linking a stock item with another unit is refused', $q$INSERT INTO product_tally_item VALUES (1, pg_temp.p('EN31 Round Ø50'), (SELECT id FROM tally_stock_item WHERE name = 'DEMO Bars by piece'))$q$, 'match the product''s HSN and unit');
SELECT pg_temp.ok('P14', 'Linking the matching stock item saves', $q$INSERT INTO product_tally_item VALUES (1, pg_temp.p('EN31 Round Ø50'), (SELECT id FROM tally_stock_item WHERE name = 'DEMO Alloy Bars 7228'))$q$);
SELECT pg_temp.refused('P14', 'Changing a linked product''s HSN alone is refused', $q$UPDATE product SET hsn_id = pg_temp.hsn('7224') WHERE id = pg_temp.p('EN31 Round Ø50')$q$, 'link a matching stock item');
SELECT pg_temp.ok('P14', '… but the HSN and a matching stock item change together in one save', $q$UPDATE product SET hsn_id = pg_temp.hsn('7224') WHERE id = pg_temp.p('EN31 Round Ø50');
     UPDATE product_tally_item SET stock_item_id = (SELECT id FROM tally_stock_item WHERE name = 'DEMO Blocks 7224') WHERE product_id = pg_temp.p('EN31 Round Ø50')$q$);
SELECT pg_temp.act('');
UPDATE tally_stock_item SET is_active = false, status_reason = 'DEMO old item' WHERE name = 'DEMO Alloy Bars 7228';
SELECT pg_temp.act('DEMO PR Sales');
SELECT pg_temp.refused('P14', 'A deactivated stock item cannot be linked', $q$UPDATE product_tally_item SET stock_item_id = (SELECT id FROM tally_stock_item WHERE name = 'DEMO Alloy Bars 7228') WHERE product_id = pg_temp.p('EN31 Round Ø50')$q$, 'deactivated');

-- ---------- RM02 minimum usable length ----------
SELECT pg_temp.refused('RM02', 'Sales cannot set the minimum usable length', $q$UPDATE shape SET min_usable_mm = 100 WHERE code = 'ROUND'$q$, 'permission to set the minimum usable length');
SELECT pg_temp.act('DEMO PR Owner');
SELECT pg_temp.ok('RM02', 'An Owner sets 100 mm for rounds', $q$UPDATE shape SET min_usable_mm = 100 WHERE code = 'ROUND'$q$);
SELECT pg_temp.refused('RM02', 'A shape''s formula never changes on screen', $q$UPDATE shape SET formula = 'D × L' WHERE code = 'ROUND'$q$, 'come with the system');
SELECT pg_temp.refused('RM02', 'A minimum of 0 mm is refused', $q$UPDATE shape SET min_usable_mm = 0 WHERE code = 'FLAT'$q$, 'shape_min_usable_mm_check');
SELECT pg_temp.ok('RM02', 'An Owner sets a plate''s minimum usable size: width 100 × length 100 mm (owner, 28 Oct 2026)', $q$UPDATE shape SET min_usable_width_mm = 100, min_usable_mm = 100 WHERE code = 'PLATE'$q$);
SELECT pg_temp.refused('RM02', 'Only plates have a minimum width', $q$UPDATE shape SET min_usable_width_mm = 100 WHERE code = 'ROUND'$q$, 'shape_min_width_plates');

-- ---------- C16 import and Undo of grades and products ----------
INSERT INTO import_batch (kind, source, file_name, rows_in_file, imported, already_existed, problems, created_by)
VALUES ('grade', 'excel', 'DEMO-grades.xlsx', 1, 1, 0, 0, pg_temp.uid('DEMO PR Owner')), ('product', 'excel', 'DEMO-products.xlsx', 1, 1, 0, 0, pg_temp.uid('DEMO PR Owner'));
CREATE FUNCTION pg_temp.b(f text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.import_batch WHERE file_name = f $$;
INSERT INTO grade (code, material_code, created_by, import_batch_id) VALUES ('DEMO H13', 'TOOL', pg_temp.uid('DEMO PR Owner'), pg_temp.b('DEMO-grades.xlsx'));
INSERT INTO grade_alias (alias_key, alias, grade_id, import_batch_id) VALUES ('DEMOH13X', 'DEMO-H13-X', pg_temp.g('DEMO H13'), pg_temp.b('DEMO-grades.xlsx'));
WITH p AS (INSERT INTO product (grade_id, shape_code, side_mm, wall_mm, hsn_id, import_batch_id) VALUES (pg_temp.g('P20'), 'SQUARE_PIPE', 50, 3, pg_temp.hsn('7228'), pg_temp.b('DEMO-products.xlsx')) RETURNING id)
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 6000 FROM p;
CREATE TEMP TABLE seen_batch AS SELECT review_version('import_batch', pg_temp.b('DEMO-products.xlsx')) AS v;
INSERT INTO product_mill_length (product_id, seq, length_mm) VALUES (pg_temp.p('P20 Square pipe 50 × 3 wall'), 2, 3000);
SELECT pg_temp.refused('2B2-REVIEW', 'C16 — Undo of a product import is refused when a mill length was added after it was opened',
  $q$SELECT erp.require_reviewed('import_batch', pg_temp.b('DEMO-products.xlsx'), (SELECT v FROM seen_batch))$q$, 'This was changed after you opened it');
SELECT pg_temp.ok('C16', 'An Owner undoes the product import: the product and its mill lengths go',
  $q$SELECT erp.require_reviewed('import_batch', pg_temp.b('DEMO-products.xlsx'), erp.review_version('import_batch', pg_temp.b('DEMO-products.xlsx')));
     SELECT erp.undo_import_batch(pg_temp.b('DEMO-products.xlsx'), pg_temp.uid('DEMO PR Owner'), 'DEMO wrong file')$q$);
SELECT pg_temp.eq('C16', '… nothing of it is left', (SELECT count(*) FROM product WHERE import_batch_id = pg_temp.b('DEMO-products.xlsx')), 0::bigint);
INSERT INTO grade_alias (alias_key, alias, grade_id) VALUES ('DEMOH13BYHAND', 'DEMO H13 by hand', pg_temp.g('DEMO H13'));
SELECT pg_temp.eq('C16', 'A grade import is not undone once a spelling was added by hand (it would be lost)', import_batch_in_use(pg_temp.b('DEMO-grades.xlsx')), 'a spelling was added to DEMO H13 after the import');
DELETE FROM grade_alias WHERE alias_key = 'DEMOH13BYHAND';
SELECT pg_temp.eq('C16', 'Without it, the grade import could be undone', import_batch_in_use(pg_temp.b('DEMO-grades.xlsx')), NULL::text);
SELECT pg_temp.act('DEMO PR Sales');
WITH p AS (INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) VALUES (pg_temp.g('DEMO H13'), 'ROUND', 80, pg_temp.hsn('7228')) RETURNING id)
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 6000 FROM p;
SELECT pg_temp.act('DEMO PR Owner');
SELECT pg_temp.eq('C16', 'A grade import whose grade has a product is in use', import_batch_in_use(pg_temp.b('DEMO-grades.xlsx')), 'one of its records is already used (product)');

-- ---------- demo lock ----------
SELECT pg_temp.eq('Demo lock', 'A DEMO material is found by the demo lock', (SELECT count(*) FROM demo_rows() WHERE kind = 'material'), 1::bigint);
SELECT pg_temp.eq('Roles', 'grade.manage is held by the Owner role only (owner, 28 Oct 2026)', (SELECT string_agg(r.key, ',') FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE rp.permission_key = 'grade.manage'), 'owner');

-- ---------- summary ----------
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;

ROLLBACK;
