-- Tests for db/schema/025_structural_shapes.sql (Phase 4a1): Channel, Angle and Beam with a typed weight per metre.
-- Invented demo data only; the weights per metre are demo figures. Everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off
CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE q;
  INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
EXCEPTION WHEN OTHERS THEN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
END $$;
CREATE FUNCTION pg_temp.refused(rule text, name text, q text, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE q;
  RAISE EXCEPTION 'NO_ERROR';
EXCEPTION WHEN OTHERS THEN
  INSERT INTO t_result (rule, name, ok, detail)
  VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0, CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
END $$;
CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
INSERT INTO app_user (full_name) VALUES ('DEMO ST Purchase');
INSERT INTO user_role (user_id, role_id) SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = 'purchase' WHERE u.full_name = 'DEMO ST Purchase';
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7216', 'HSN', 'DEMO Sections', 'verified', (SELECT id FROM app_user WHERE full_name = 'DEMO ST Purchase'), now());
INSERT INTO grade (code, material_code, description) VALUES ('DEMOE250', 'MILD', 'DEMO Structural');
CREATE FUNCTION pg_temp.g() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.grade WHERE code = 'DEMOE250' $$;
CREATE FUNCTION pg_temp.h() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.hsn_code WHERE code = '7216' $$;
CREATE FUNCTION pg_temp.p(s text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE grade_id = pg_temp.g() AND shape_code = s $$;

SELECT set_config('erp.user_id', (SELECT id::text FROM app_user WHERE full_name = 'DEMO ST Purchase'), false);
SELECT pg_temp.ok('QM-STRUCT', 'Purchase adds a channel with its weight per metre', $q$INSERT INTO erp.product (grade_id, shape_code, height_mm, kg_per_m, hsn_id) VALUES (pg_temp.g(), 'CHANNEL', 100, 9.560, pg_temp.h())$q$);
SELECT pg_temp.ok('QM-STRUCT', 'An angle', $q$INSERT INTO erp.product (grade_id, shape_code, width_mm, height_mm, thickness_mm, kg_per_m, hsn_id) VALUES (pg_temp.g(), 'ANGLE', 50, 50, 6, 4.500, pg_temp.h())$q$);
SELECT pg_temp.refused('QM-STRUCT', 'A beam without its weight per metre is refused', $q$INSERT INTO erp.product (grade_id, shape_code, height_mm, hsn_id) VALUES (pg_temp.g(), 'BEAM', 200, pg_temp.h())$q$, 'Enter the weight per metre in kg');
SELECT pg_temp.refused('QM-STRUCT', 'A round bar never has a weight per metre', $q$INSERT INTO erp.product (grade_id, shape_code, dia_mm, kg_per_m, hsn_id) VALUES (pg_temp.g(), 'ROUND', 50, 15, pg_temp.h())$q$, 'has no weight per metre');
SELECT pg_temp.refused('QM-STRUCT', 'An angle thicker than its leg is impossible', $q$INSERT INTO erp.product (grade_id, shape_code, width_mm, height_mm, thickness_mm, kg_per_m, hsn_id) VALUES (pg_temp.g(), 'ANGLE', 50, 50, 50, 4.500, pg_temp.h())$q$, 'less than the smaller leg');
SELECT pg_temp.refused('P02', 'The same section twice is refused, whatever its weight per metre', $q$INSERT INTO erp.product (grade_id, shape_code, height_mm, kg_per_m, hsn_id) VALUES (pg_temp.g(), 'CHANNEL', 100, 9.200, pg_temp.h())$q$, 'product_grade_size_uq');
SELECT pg_temp.eq('QM-STRUCT', 'The names on screen', product_label(pg_temp.p('CHANNEL')) || ' | ' || product_label(pg_temp.p('ANGLE')), 'DEMOE250 Channel ISMC 100 | DEMOE250 Angle ISA 50 × 50 × 6');
SELECT pg_temp.eq('QM-STRUCT', 'Weight = kg per metre × length: 9.560 × 6 m × 3 = 172.080 kg', calc_weight_kg(pg_temp.p('CHANNEL'), 6000, 3), 172.080);
SELECT pg_temp.eq('QM-STRUCT', 'The order line, the goods receipt and the form give the same weight',
  line_weight_kg(pg_temp.p('CHANNEL'), 'pcs', 3, 6000)::text || ' ' || piece_calc_weight_kg(pg_temp.p('CHANNEL'), 3, 6000, NULL)::text || ' ' || shape_weight_kg('CHANNEL', '{"height": 100, "kgm": 9.560}', 18000, NULL)::text, '172.080 172.080 172.080');
SELECT pg_temp.ok('QM-STRUCT', 'A wrong weight per metre is corrected on the product', $q$UPDATE erp.product SET kg_per_m = 9.600 WHERE id = pg_temp.p('CHANNEL')$q$);
SELECT pg_temp.eq('QM-STRUCT', 'The correction is in the activity log', (SELECT count(*) FROM activity_log WHERE table_name = 'product' AND record_id = pg_temp.p('CHANNEL')::text AND changes ? 'kg_per_m' AND action = 'update'), 1::bigint);
SELECT pg_temp.refused('P02', 'The section itself never changes', $q$UPDATE erp.product SET height_mm = 125 WHERE id = pg_temp.p('CHANNEL')$q$, 'never change');

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, CASE WHEN ok THEN '' ELSE detail END AS detail FROM t_result ORDER BY n;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM t_result WHERE NOT ok) THEN RAISE EXCEPTION '025 structural shapes tests failed'; END IF; END $$;
ROLLBACK;
