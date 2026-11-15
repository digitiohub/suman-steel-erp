-- After migration 020 (Phase 3b1): the Owner's earlier Purchase settings are kept and get the weight tolerances
-- (2% against the vendor's weight, 2% against the calculated weight) and the 5% upper limit (defaults confirmed by the owner, 18 Nov 2026); the
-- existing Owner, Accounts head and Stores users hold the new permissions their roles carry (owner, 13 Nov 2026);
-- the order sent and the draft written before are still open for receipt, with nothing received or closed, no stock
-- and no bar numbers yet.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The Owner''s over-receipt limits are kept; the weight tolerances start at 2% and 2%, the upper limit at 5%',
  (SELECT over_receipt_staff_pct || '/' || over_receipt_owner_pct || '/' || weight_tolerance_pct || '/' || calc_tolerance_pct || '/' || weight_limit_pct FROM purchase_settings), '3.00/8.00/2.00/2.00/5.00');
SELECT pg_temp.eq('The existing Owner holds the five new permissions',
  (SELECT count(*) FROM app_user u WHERE u.full_name = 'DEMO Upgrade20 Owner' AND user_may(u.id, 'grn.weight.post_with_difference') AND user_may(u.id, 'grn.weight.review')
      AND user_may(u.id, 'opening_stock.approve') AND user_may(u.id, 'opening_stock.value.approve') AND user_may(u.id, 'stock.rack.manage')), 1::bigint);
SELECT pg_temp.eq('The existing Stores user keeps the rack list, posts a weight difference and approves the physical opening stock — but reviews no weights and values no stock',
  (SELECT user_may(u.id, 'stock.rack.manage') AND user_may(u.id, 'grn.weight.post_with_difference') AND user_may(u.id, 'opening_stock.approve')
      AND NOT user_may(u.id, 'grn.weight.review') AND NOT user_may(u.id, 'opening_stock.value.approve') FROM app_user u WHERE u.full_name = 'DEMO Upgrade20 Stores'), true);
SELECT pg_temp.eq('The older order lines have no balance closed',
  (SELECT count(*) FROM purchase_order_line l JOIN purchase_order o ON o.id = l.po_id WHERE o.note LIKE 'DEMO U20 %' AND (l.closed_qty <> 0 OR l.closed_at IS NOT NULL)), 0::bigint);
SELECT pg_temp.eq('The older orders are still open for receipt: sent and draft, nothing received',
  (SELECT string_agg(o.status || ':' || l.received_qty, ',' ORDER BY o.note DESC) FROM purchase_order o JOIN purchase_order_line l ON l.po_id = o.id WHERE o.note LIKE 'DEMO U20 %'), 'sent:0.000,draft:0.000');
SELECT pg_temp.eq('No stock, racks, GRNs or bar numbers appear from nowhere',
  (SELECT (SELECT count(*) FROM stock_piece) + (SELECT count(*) FROM rack) + (SELECT count(*) FROM grn) + (SELECT count(*) FROM bar_number) + (SELECT count(*) FROM bar_number_day)), 0::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 020 failed'; END IF; END $$;
