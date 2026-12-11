-- After migration 029 (stock control): the bars received before keep their stock, can be moved to another rack, counted
-- and adjusted.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('Their stock is unchanged: three bars in Main', (SELECT sum(pieces) FROM stock_balance WHERE location = 'main'), 3::bigint);
SELECT pg_temp.eq('Every company has its stock settings', (SELECT count(*) FROM stock_settings), (SELECT count(*) FROM company));
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-Z/R09/C9', 'DEMO Upgrade29 new rack', 'DEMO');
SELECT rack_move_do((SELECT min(id) FROM stock_piece), (SELECT id FROM rack WHERE code = 'W-Z/R09/C9'), 'DEMO', (SELECT min(id) FROM app_user));
SELECT pg_temp.eq('An earlier bar is moved to a new rack', (SELECT r.code FROM stock_balance b JOIN rack r ON r.id = b.rack_id WHERE b.piece_id = (SELECT min(id) FROM stock_piece)), 'W-Z/R09/C9');
CREATE TEMP TABLE c AS SELECT stock_count_start(NULL, 'DEMO', (SELECT min(id) FROM app_user)) AS id;
SELECT pg_temp.eq('A count lists the earlier bars', (SELECT count(*) FROM stock_count_line l, c WHERE l.count_id = c.id), 3::bigint);
INSERT INTO stock_adjustment (company_id, piece_id, kind, location, weight_kg, reason, status, entered_by)
SELECT 1, max(id), 'loss', 'main', -1, 'DEMO rust', 'pending', (SELECT min(id) FROM app_user) FROM stock_piece;
SELECT pg_temp.eq('An earlier bar is adjusted', (SELECT weight_kg FROM stock_balance WHERE piece_id = (SELECT max(id) FROM stock_piece) AND location = 'main'),
                  (SELECT weight_kg FROM stock_piece WHERE id = (SELECT max(id) FROM stock_piece)) - 1);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 029 failed'; END IF; END $$;
