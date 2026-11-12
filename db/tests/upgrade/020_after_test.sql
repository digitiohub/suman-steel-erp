-- After migration 020 (Phase 3b1): the Owner's earlier Purchase settings are kept and get the 2% weight tolerance;
-- the existing Owner and Stores users hold the new permissions their roles carry; the order sent and the draft
-- written before are still open for receipt, with nothing received and no stock yet.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The Owner''s over-receipt limits are kept; the weight tolerance starts at 2%',
  (SELECT over_receipt_staff_pct || '/' || over_receipt_owner_pct || '/' || weight_tolerance_pct FROM purchase_settings), '3.00/8.00/2.00');
SELECT pg_temp.eq('The existing Owner holds the three new permissions',
  (SELECT count(*) FROM app_user u WHERE u.full_name = 'DEMO Upgrade20 Owner' AND user_may(u.id, 'purchase.weight.approve') AND user_may(u.id, 'stock.opening.approve') AND user_may(u.id, 'stock.rack.manage')), 1::bigint);
SELECT pg_temp.eq('The existing Stores user keeps the rack list but approves neither weights nor opening stock',
  (SELECT user_may(u.id, 'stock.rack.manage') AND NOT user_may(u.id, 'purchase.weight.approve') AND NOT user_may(u.id, 'stock.opening.approve') FROM app_user u WHERE u.full_name = 'DEMO Upgrade20 Stores'), true);
SELECT pg_temp.eq('The older orders are still open for receipt: sent and draft, nothing received',
  (SELECT string_agg(o.status || ':' || l.received_qty, ',' ORDER BY o.note DESC) FROM purchase_order o JOIN purchase_order_line l ON l.po_id = o.id WHERE o.note LIKE 'DEMO U20 %'), 'sent:0.000,draft:0.000');
SELECT pg_temp.eq('No stock, racks or GRNs appear from nowhere', (SELECT (SELECT count(*) FROM stock_piece) + (SELECT count(*) FROM rack) + (SELECT count(*) FROM grn)), 0::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 020 failed'; END IF; END $$;
