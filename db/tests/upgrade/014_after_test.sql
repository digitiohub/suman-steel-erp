-- Upgrade test for db/schema/014_products.sql: grades created before 014 (db/tests/upgrade/014_before.sql).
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
  'D2=D2,EN31=EN31,P-20=P-20');
SELECT pg_temp.eq('P04', 'Upgrade — an older grade is found by its code and by any spelling of it',
  (SELECT string_agg(coalesce((SELECT code FROM grade WHERE id = grade_by_spelling(s)), '—'), ',' ORDER BY o) FROM unnest(ARRAY['en-31', 'P 20', 'd2']) WITH ORDINALITY AS u(s, o)),
  'EN31,P-20,D2');
SELECT pg_temp.eq('P04', 'Upgrade — an older alias keeps its spelling, and is not taken for the grade''s own code',
  (SELECT string_agg(alias || ':' || is_code, ',') FROM grade_alias WHERE alias_key = '1.2311'), '1.2311:false');
SELECT pg_temp.eq('P04', 'Upgrade — one spelling row per spelling (the alias "P20" became P-20''s own code)',
  (SELECT count(*) FROM grade_alias), 4::bigint);

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;
ROLLBACK;
