-- After migration 034 (complaints): the bars received before keep their places and words; the new place "Returned — QC"
-- is named; the twelve resolution cases are there.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('Their stock is unchanged: three bars in Main', (SELECT sum(pieces) FROM stock_balance WHERE location = 'main'), 3::bigint);
SELECT pg_temp.eq('Earlier places keep their words', (SELECT stock_location_label('main') || ' / ' || stock_location_label('rejected')), 'Main stock / Rejected — return to vendor');
SELECT pg_temp.eq('The new place is named', stock_location_label('returned_qc'), 'Returned — QC');
SELECT pg_temp.eq('The twelve resolution cases are there', (SELECT count(*) FROM complaint_case), 12::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 034 failed'; END IF; END $$;
