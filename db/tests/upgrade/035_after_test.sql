-- After migration 035 (product conversion): the earlier adjustment is unchanged, and the remnant (value not yet known, so the loss waits) can now be converted
-- to the product it really is, with its weight difference; the bar's own record changes only that way.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The earlier adjustment is unchanged', (SELECT (kind, status, weight_kg, new_product_id IS NULL)::text FROM stock_adjustment), '(loss,pending,-0.250,t)');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT grade_id, 'ROUND', 52, hsn_id FROM product WHERE id = (SELECT product_id FROM stock_piece WHERE source = 'remnant');
INSERT INTO stock_adjustment (company_id, piece_id, kind, location, pieces, weight_kg, reason, status, entered_by, old_product_id, new_product_id)
SELECT 1, sp.id, 'convert', 'main', 0, 0.300, 'DEMO really Ø52', 'pending', 1, sp.product_id, (SELECT id FROM product WHERE dia_mm = 52) FROM stock_piece sp WHERE sp.source = 'remnant';
SELECT pg_temp.eq('The remnant is now the Ø52 product', (SELECT p.dia_mm FROM stock_piece sp JOIN product p ON p.id = sp.product_id WHERE sp.source = 'remnant'), 52::numeric);
SELECT pg_temp.eq('Its weight carries the difference', (SELECT sum(b.weight_kg) FROM stock_balance b JOIN stock_piece sp ON sp.id = b.piece_id WHERE sp.source = 'remnant'), 6.370::numeric);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 035 failed'; END IF; END $$;
