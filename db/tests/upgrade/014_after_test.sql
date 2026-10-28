-- Upgrade test for db/schema/014_products.sql, on the demo data of db/tests/upgrade/014_before.sql (grades,
-- spellings and products written before 014). The server side (screens, imports) is server/test/upgrade/.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off
CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

SELECT pg_temp.eq('P04', 'Upgrade — every grade created before 014 has its own code as a spelling',
  (SELECT string_agg(g.code || '=' || ga.alias, ',' ORDER BY g.code) FROM grade g JOIN grade_alias ga ON ga.grade_id = g.id AND ga.is_code),
  'D2=D2,EN24=EN24,EN31=EN31,P-20=P-20');
SELECT pg_temp.eq('P04', 'Upgrade — an older grade is found by its code and by each of its older spellings',
  (SELECT string_agg(coalesce((SELECT code FROM grade WHERE id = grade_by_spelling(s)), '—'), ',' ORDER BY o)
     FROM unnest(ARRAY['en-31', '535A-99', 'P 20', 'p-20', '1.2311', 'd2', 'EN 24']) WITH ORDINALITY AS u(s, o)),
  'EN31,EN31,P-20,P-20,P-20,D2,EN24');
SELECT pg_temp.eq('P04', 'Upgrade — older spellings are kept as written, and are not taken for a grade''s own code',
  (SELECT string_agg(alias || ':' || is_code, ',' ORDER BY alias) FROM grade_alias WHERE NOT is_code), '1.2311:false,535A99:false');
SELECT pg_temp.eq('P04', 'Upgrade — one row per spelling: the old alias "P20" became P-20''s own-code row, nothing was dropped',
  (SELECT count(*) FROM grade_alias), 6::bigint);
SELECT pg_temp.eq('P12', 'Upgrade — a grade and a product made inactive before 014 say that no reason was recorded then',
  (SELECT string_agg(status_reason, ' | ') FROM (SELECT status_reason FROM grade WHERE NOT is_active UNION ALL SELECT status_reason FROM product WHERE NOT is_active) x),
  'Made inactive before update 014; no reason was recorded then | Made inactive before update 014; no reason was recorded then');
SELECT pg_temp.eq('P06', 'Upgrade — older products keep their code and size, and weigh the same (EN31 Ø50 × 1 m = 15.413 kg)',
  (SELECT string_agg(code || ' ' || product_label(id), ', ' ORDER BY code) || ' / ' || (SELECT calc_weight_kg(id, 1000, 1) FROM product WHERE product_label(id) = 'EN31 Round Ø50') FROM product),
  'P-00001 D2 Square 40, P-00002 EN24 Round Ø80, P-00003 EN31 Round Ø50, P-00004 P-20 Flat 200 × 100 / 15.413');
SELECT pg_temp.eq('P13', 'Upgrade — older reorder levels in mm are kept, now to 3 decimals',
  (SELECT string_agg(product_label(id) || '=' || reorder_level || ' ' || reorder_basis, ', ' ORDER BY id) FROM product WHERE reorder_level IS NOT NULL),
  'EN31 Round Ø50=30000.000 mm, P-20 Flat 200 × 100=2000.000 mm');
SELECT pg_temp.eq('P09 / P14', 'Upgrade — older mill lengths and Tally link stay with their product',
  (SELECT string_agg(m.length_mm::text, ',' ORDER BY m.seq) || ' / ' || (SELECT s.name FROM product_tally_item pt JOIN tally_stock_item s ON s.id = pt.stock_item_id)
     FROM product_mill_length m), '6000,5500 / DEMO Old Alloy Bars 7228');

SELECT pg_temp.eq('P04 / P05', 'Upgrade — an equivalence approved before 014 stays approved, by the same Owner, dated when it was approved',
  (SELECT string_agg(ga.code || ' = ' || gb.code || ' ' || e.status || ' by ' || u.full_name
                     || CASE WHEN e.decided_at = (SELECT min(l.at) FROM activity_log l WHERE l.table_name = 'grade_equivalent' AND l.record_id = e.grade_a || ':' || e.grade_b)
                             THEN ' on its logged date' ELSE ' on ' || e.decided_at END, ', ')
     FROM grade_equivalent e JOIN grade ga ON ga.id = e.grade_a JOIN grade gb ON gb.id = e.grade_b JOIN app_user u ON u.id = e.decided_by),
  'P-20 = D2 approved by DEMO Upgrade Owner on its logged date');
SELECT pg_temp.eq('P05', 'Upgrade — an equivalence approved before 014 is used when cutting (grades_equivalent_to)',
  (SELECT string_agg(g.code, ',' ORDER BY g.code) FROM grades_equivalent_to(grade_by_spelling('P20')) x JOIN grade g ON g.id = x), 'D2,P-20');

SELECT pg_temp.eq('P03', 'Upgrade — an older grade and spelling keep the date they were added (from the activity log), not the upgrade time',
  (SELECT count(*) FROM grade g WHERE g.created_at = (SELECT min(l.at) FROM activity_log l WHERE l.table_name = 'grade' AND l.action = 'insert' AND l.record_id = g.id::text))
  || '/' || (SELECT count(*) FROM grade_alias ga WHERE ga.created_at = (SELECT min(l.at) FROM activity_log l WHERE l.table_name = 'grade_alias' AND l.action = 'insert'
                                                                          AND l.record_id = ga.alias_key AND l.changes->'grade_id'->>'new' = ga.grade_id::text)), '4/3');
SELECT pg_temp.eq('P07', 'Upgrade — the seeded "Other" material gets its clearer name; materials seeded before the activity log have no made-up date',
  (SELECT name || ' / ' || coalesce(created_at::text, 'no date') FROM material WHERE code = 'OTHER'), 'Other (Inconel, Monel, titanium …) / no date');

-- A product can be added for an older grade, by any of its spellings; the same size again is refused.
INSERT INTO user_role (user_id, role_id) SELECT u.id, r.id FROM app_user u, role r WHERE u.full_name = 'DEMO Upgrade Owner' AND r.key = 'owner';
SELECT set_config('erp.user_id', (SELECT id::text FROM app_user WHERE full_name = 'DEMO Upgrade Owner'), true);
DO $$
BEGIN
  WITH p AS (INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id)
             VALUES (erp.grade_by_spelling('535A-99'), 'ROUND', 60, (SELECT id FROM erp.hsn_code WHERE code = '7228')) RETURNING id)
  INSERT INTO erp.product_mill_length (product_id, seq, length_mm) SELECT id, 1, 6000 FROM p;
  SET CONSTRAINTS ALL IMMEDIATE;
  INSERT INTO t_result (rule, name, ok) VALUES ('P02', 'Upgrade — a new product is added for an older grade by its older spelling (535A-99 → EN31 Ø60)', true);
EXCEPTION WHEN OTHERS THEN
  INSERT INTO t_result (rule, name, ok, detail) VALUES ('P02', 'Upgrade — a new product is added for an older grade by its older spelling (535A-99 → EN31 Ø60)', false, SQLERRM);
END $$;
DO $$
BEGIN
  INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id)
  VALUES (erp.grade_by_spelling('EN-31'), 'ROUND', 50.00, (SELECT id FROM erp.hsn_code WHERE code = '7228'));
  INSERT INTO t_result (rule, name, ok, detail) VALUES ('P02', 'Upgrade — the older product EN31 Ø50 typed as "EN-31", 50.00 is refused', false, 'was accepted');
EXCEPTION WHEN unique_violation THEN
  INSERT INTO t_result (rule, name, ok) VALUES ('P02', 'Upgrade — the older product EN31 Ø50 typed as "EN-31", 50.00 is refused', true);
END $$;

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;
ROLLBACK;
