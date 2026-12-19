-- After migration 043 (branches): every rack of before stands in the main godown, and the bar on it is still found, free
-- and of the same weight.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('There is one main godown', (SELECT count(*) FROM branch WHERE is_main), 1::bigint);
SELECT pg_temp.eq('Both earlier racks stand in it', (SELECT count(*) FROM rack WHERE code LIKE 'U43-%' AND branch_id = main_branch()), 2::bigint);
SELECT pg_temp.eq('The bar is in its branch, free to use', (SELECT piece_branch(id) = main_branch() AND piece_free(id) FROM stock_piece), true);
SELECT pg_temp.eq('Its weight is unchanged', (SELECT sum(weight_kg) FROM stock_balance WHERE location = 'main'), 15.413);
SELECT pg_temp.eq('No earlier movement belongs to a transfer', (SELECT count(*) FROM stock_movement WHERE branch_transfer_id IS NOT NULL), 0::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 043 failed'; END IF; END $$;
