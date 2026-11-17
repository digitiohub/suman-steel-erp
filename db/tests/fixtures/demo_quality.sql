-- DEMO DATA ONLY — loaded by `npm run demo:load` after the stock, in the same transaction, never on a real server
-- (see docs/ops/demo_data.md). Phase 3b2: quality check per bar, a return challan, an MTC, a sample, a reversed GRN
-- and two proposed requisitions.
--
--   PO7: 4 bars of EN31 Ø50 from DEMO Gujarat Steel Mills, MTC required, received on GRN4 (heat DEMO-H6080):
--        bar 1 accepted, bar 2 on QC hold (surface crack), bar 3 rejected and sent back on RC/…/0001 (debit note),
--        bar 4 a sample for a customer trial. The order shows 3 received (4 arrived − 1 rejected, N06).
--   The MTC of heat DEMO-H6080 is attached: "MTC pending" is cleared on the three bars still in stock.
--   GRN1's second P20 flat bar is put on QC hold too (bar dimensions to re-check).
--   GRN5: 1 more P20 flat bar of PO2 entered twice by mistake, reversed (GRR/…/0001, entered as setup by the demo loader): the bar is out
--        of stock and PO2 is back to 200 kg received; the challan can be entered again.
--   Reorder levels on EN31 Hex AF 20 (12 000 mm) and the D2 ring (10 pieces): both below, so two more proposed
--   requisitions (the four products given a reorder level in 3a are below theirs too).
SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);
CREATE FUNCTION pg_temp.piece(k text, n int) RETURNS bigint LANGUAGE sql AS $$
  SELECT sp.id FROM erp.stock_piece sp JOIN erp.grn_line gl ON gl.id = sp.grn_line_id WHERE gl.grn_id = pg_temp.id(k) ORDER BY sp.number OFFSET n - 1 LIMIT 1 $$;
-- A QC decision as the server makes it: the bar reviewed as it is, then marked by its number.
CREATE FUNCTION pg_temp.qc(k text, n int, action text, reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_reviewed('stock_piece', pg_temp.piece(k, n), erp.review_version('stock_piece', pg_temp.piece(k, n)));
  PERFORM erp.qc_apply(pg_temp.piece(k, n), action, reason, pg_temp.loader(), current_date);
  PERFORM set_config('erp.reviewed', '', true);
END $$;

-- ---------- PO7 and GRN4: four bars, each checked by its number (Q08, N06, N07) ----------
SELECT pg_temp.po('PO7', 'DEMO Gujarat Steel Mills Pvt Ltd', 'paid', true, '[["EN31 Round Ø50", null, "4", "bar", "5500", "96.00", "per_kg"]]');
-- Ordered three weeks ago (so the "last order" shown on a new order stays the 3a demo's).
UPDATE purchase_order SET po_date = current_date - 21, delivery_date = current_date - 18 WHERE id = pg_temp.id('PO7');
SELECT pg_temp.confirm('PO7');
SELECT pg_temp.grn('GRN4', 'DEMO Gujarat Steel Mills Pvt Ltd', 'DEMO-GSM/1199', 'PO7', 339.100, 339.096, 'DEMO-H6080',
  '[["5500", "W-A/R01/C1"], ["5500", "W-A/R01/C1"], ["5500", "W-A/R01/C1"], ["5500", "W-A/R01/C1"]]');
SELECT pg_temp.post_grn('GRN4');
SELECT pg_temp.qc('GRN4', 1, 'accept', NULL);
SELECT pg_temp.qc('GRN4', 2, 'hold', 'DEMO surface crack near one end — to grind and re-check');
SELECT pg_temp.qc('GRN4', 3, 'reject', 'DEMO crack through the section');
SELECT pg_temp.qc('GRN4', 4, 'sample', 'DEMO sample for a customer trial');
SELECT pg_temp.qc('GRN1', 2, 'hold', 'DEMO width to re-check against the order');

-- ---------- Q10: the rejected bar goes back to the vendor on a return challan ----------
WITH d AS (SELECT * FROM erp.next_document_number('vendor_return', 'vendor_return', current_date, pg_temp.loader()))
INSERT INTO vendor_return (company_id, number, document_number_id, return_date, vendor_id, vehicle_no, lr_no, settlement, note, created_by)
SELECT (SELECT min(id) FROM company), d.formatted, d.id, current_date, pg_temp.ven('DEMO Gujarat Steel Mills Pvt Ltd'), 'GJ06DEMO7781', 'DEMO-LR-5512', 'debit_note',
       'DEMO cracked bar of GRN4', pg_temp.loader() FROM d;
SELECT erp.vendor_return_write(currval('erp.vendor_return_id_seq'), ARRAY[pg_temp.piece('GRN4', 3)], pg_temp.loader());

-- ---------- Q07, O08: the MTC of heat DEMO-H6080, linked to its bars still in stock ----------
INSERT INTO mtc_document (company_id, heat_no, file_name, content_type, content, note, uploaded_by)
VALUES ((SELECT min(id) FROM company), 'DEMO-H6080', 'DEMO-MTC-H6080.pdf', 'application/pdf', convert_to(E'%PDF-1.4\n% DEMO mill test certificate, heat DEMO-H6080\n', 'UTF8'),
        'DEMO certificate received by courier', pg_temp.loader());
SELECT erp.mtc_attach(currval('erp.mtc_document_id_seq'), ARRAY[pg_temp.piece('GRN4', 1), pg_temp.piece('GRN4', 2), pg_temp.piece('GRN4', 4)], pg_temp.loader());

-- ---------- N08: a GRN entered twice by mistake, reversed by the Owner ----------
SELECT pg_temp.grn('GRN5', 'DEMO Mumbai Alloys Pvt Ltd', 'DEMO-MA/1187-B', 'PO2', 39.250, 39.250, 'DEMO-H4471', '[["1000", "W-A/R02/C1"]]');
SELECT pg_temp.post_grn('GRN5');
INSERT INTO grn_reversal (company_id, grn_id, reason, requested_by)
VALUES ((SELECT min(id) FROM company), pg_temp.id('GRN5'), 'DEMO the same lorry was entered twice', pg_temp.loader());
SELECT erp.require_reviewed('grn_reversal', r.id, erp.review_version('grn_reversal', r.id)) FROM grn_reversal r WHERE r.grn_id = pg_temp.id('GRN5');
SELECT set_config('erp.grn_reverse', r.id::text, true) FROM grn_reversal r WHERE r.grn_id = pg_temp.id('GRN5');
WITH d AS (SELECT * FROM erp.next_document_number('grn_reversal', 'grn_reversal', current_date, pg_temp.loader()))
UPDATE grn_reversal r SET status = 'posted', number = d.formatted, document_number_id = d.id, reversal_date = current_date, decided_by = pg_temp.loader(), decided_at = now(),
       approved_version = erp.review_version('grn_reversal', r.id)
  FROM d WHERE r.grn_id = pg_temp.id('GRN5');
SELECT erp.grn_reverse_write(r.id, pg_temp.loader()) FROM grn_reversal r WHERE r.grn_id = pg_temp.id('GRN5');
SELECT set_config('erp.grn_reverse', '', true);
SELECT set_config('erp.reviewed', '', true);

-- ---------- P13: two products below their reorder level ----------
UPDATE product SET reorder_basis = 'mm', reorder_level = 12000 WHERE id = pg_temp.prod('EN31 Hex AF 20');
UPDATE product SET reorder_basis = 'pcs', reorder_level = 10 WHERE id = pg_temp.prod('D2 Ring OD 160 × ID 80 × H 40');

SELECT set_config('erp.reason', '', true);
