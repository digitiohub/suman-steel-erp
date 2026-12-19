-- After migration 029 (cutting): the bars received before keep their numbers, which are still bar numbers given once;
-- their stock is unchanged and they can be cut; the opening bar's pending rate can still be filled in once.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('Every earlier piece keeps its bar number as its key', (SELECT count(*) FROM stock_piece WHERE bar_ref = number), (SELECT count(*) FROM stock_piece));
SELECT pg_temp.eq('Their stock is unchanged: three bars in Main', (SELECT sum(pieces) FROM stock_balance WHERE location = 'main'), 3::bigint);
SELECT pg_temp.eq('An earlier bar is free to be cut (not held, not planned)', (SELECT bool_and(piece_free(id)) FROM stock_piece), true);
SELECT pg_temp.eq('Each is its own first bar (no parent)', (SELECT bool_and(piece_root(id) = id) FROM stock_piece), true);
SELECT set_config('erp.opening_value', (SELECT id::text FROM opening_stock_batch WHERE note = 'DEMO U25 OPENING'), false);
UPDATE stock_piece SET rate = 90.00, rate_basis = 'per_kg', value = 4161.60 WHERE source = 'opening';
SELECT pg_temp.eq('The opening bar''s pending rate is still filled in once', (SELECT value FROM stock_piece WHERE source = 'opening'), 4161.60::numeric);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 029 failed'; END IF; END $$;
