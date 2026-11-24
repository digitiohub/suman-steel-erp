-- After migration 021 (Phase 3b2): what 020 wrote is still found and used. The posted GRN, its bars and their
-- movements are unchanged and its challan stays taken; the cancelled draft's challan stays free; the bars received
-- against the order that required an MTC are still "MTC pending"; the existing Stores user may now mark QC and
-- release (owner, 17 Nov 2026); a bar of the old GRN can be put on hold and rejected, and the order then shows
-- arrived − rejected (N06); the MTC of the old heat clears "MTC pending"; the reorder proposal reads Main stock.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The GRN posted before is still Posted, with its number, its 2 bars in Main stock and 3 receipt/opening movements in all',
  (SELECT status || ' ' || number FROM grn WHERE note = 'DEMO U21 GRN') || ' ' || (SELECT count(*) FROM stock_balance WHERE location = 'main') || ' ' || (SELECT count(*) FROM stock_movement),
  'posted GRN/26-27/0001 3 3');
SELECT pg_temp.eq('Its challan stays taken (N02); the cancelled draft''s challan stays free',
  (SELECT string_agg(challan_no, ',' ORDER BY challan_no) FROM grn WHERE status NOT IN ('cancelled', 'reversed')), 'DEMO U21 CH 1');
SELECT pg_temp.eq('The order still shows 2 of 4 bars received, Partially received',
  (SELECT o.status || ' ' || l.received_qty FROM purchase_order o JOIN purchase_order_line l ON l.po_id = o.id WHERE o.note = 'DEMO U21 SENT'), 'partially_received 2.000');
SELECT pg_temp.eq('The two bars received against the order requiring an MTC are still "MTC pending"; the opening bar is not',
  (SELECT string_agg(source || ':' || mtc_pending, ',' ORDER BY number) FROM stock_piece), 'grn:true,grn:true,opening:false');
SELECT pg_temp.eq('The existing Stores user may now mark QC and release (owner, 17 Nov 2026)',
  (SELECT user_may(id, 'qc.mark') AND user_may(id, 'qc.release') FROM app_user WHERE full_name = 'DEMO Upgrade21 Stores'), true);

-- Stores puts the first old bar on hold, then rejects it (N06: the order shows 2 arrived − 1 rejected = 1).
SELECT set_config('erp.user_id', (SELECT id::text FROM app_user WHERE full_name = 'DEMO Upgrade21 Stores'), false);
DO $$
DECLARE pid bigint := (SELECT id FROM erp.stock_piece WHERE source = 'grn' ORDER BY number LIMIT 1);
        uid bigint := (SELECT id FROM erp.app_user WHERE full_name = 'DEMO Upgrade21 Stores');
BEGIN
  PERFORM erp.require_reviewed('stock_piece', pid, erp.review_version('stock_piece', pid));
  PERFORM erp.qc_apply(pid, 'hold', 'DEMO crack seen after the update', uid, DATE '2026-11-17');
  PERFORM erp.require_reviewed('stock_piece', pid, erp.review_version('stock_piece', pid));
  PERFORM erp.qc_apply(pid, 'reject', 'DEMO crack confirmed', uid, DATE '2026-11-17');
END $$;
SELECT pg_temp.eq('N06 — The old bar is rejected; the order shows 1 received (2 arrived − 1 rejected) and stays Partially received',
  (SELECT o.status || ' ' || l.received_qty FROM purchase_order o JOIN purchase_order_line l ON l.po_id = o.id WHERE o.note = 'DEMO U21 SENT'), 'partially_received 1.000');

-- The MTC of the old heat H 7720 is attached to the bar still in stock.
INSERT INTO mtc_document (company_id, heat_no, file_name, content_type, content, uploaded_by)
SELECT 1, 'H7720', 'DEMO-mtc-H7720.pdf', 'application/pdf', '\x255044462d312e340a'::bytea, id FROM app_user WHERE full_name = 'DEMO Upgrade21 Stores';
SELECT mtc_attach((SELECT id FROM mtc_document), ARRAY(SELECT id FROM stock_piece WHERE source = 'grn' AND erp.piece_location(id) = 'main'), (SELECT id FROM app_user WHERE full_name = 'DEMO Upgrade21 Stores'));
SELECT pg_temp.eq('O08 — The MTC of heat H 7720 clears "MTC pending" on the old bar in stock only',
  (SELECT string_agg(source || ':' || mtc_pending, ',' ORDER BY number) FROM stock_piece), 'grn:true,grn:false,opening:false');
SELECT pg_temp.eq('P13 — The reorder stock of EN31 Ø50 is Main stock and QC hold (none held): the old bar 5500 + the opening bar 3000 = 8500 mm',
  trim_scale(reorder_stock((SELECT id FROM product)))::text, '8500');
-- O11 (Codex P1, 24 Nov 2026): the second old bar is rejected too (net received 0, the order back to Sent); the
-- database itself refuses to cancel the order, because its GRN is posted and not reversed.
DO $$
DECLARE pid bigint := (SELECT sp.id FROM erp.stock_piece sp WHERE sp.source = 'grn' AND erp.piece_location(sp.id) = 'main' ORDER BY number LIMIT 1);
        uid bigint := (SELECT id FROM erp.app_user WHERE full_name = 'DEMO Upgrade21 Stores');
BEGIN
  PERFORM erp.require_reviewed('stock_piece', pid, erp.review_version('stock_piece', pid));
  PERFORM erp.qc_apply(pid, 'reject', 'DEMO second crack', uid, DATE '2026-11-17');
END $$;
SELECT pg_temp.eq('O11 — Every old bar rejected: the order shows 0 received and is Sent again',
  (SELECT o.status || ' ' || l.received_qty FROM purchase_order o JOIN purchase_order_line l ON l.po_id = o.id WHERE o.note = 'DEMO U21 SENT'), 'sent 0.000');
SELECT set_config('erp.user_id', (SELECT id::text FROM app_user WHERE full_name = 'DEMO Upgrade21 Owner'), false);
DO $$
BEGIN
  UPDATE erp.purchase_order SET status = 'cancelled', status_reason = 'DEMO try' WHERE note = 'DEMO U21 SENT';
  INSERT INTO r VALUES ('O11 — The database refuses to cancel an order with a posted GRN, even at 0 received', false, 'was accepted');
EXCEPTION WHEN OTHERS THEN
  INSERT INTO r VALUES ('O11 — The database refuses to cancel an order with a posted GRN, even at 0 received',
    SQLERRM = 'A GRN has been posted against this order: it cannot be cancelled. If the vendor will not send the rest, close the order instead (O11)', SQLERRM);
END $$;
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 021 failed'; END IF; END $$;
