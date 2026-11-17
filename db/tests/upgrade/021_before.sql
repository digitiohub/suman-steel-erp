-- Realistic demo data as the version before migration 021 (Phase 3b1, migration 020) wrote it: an Owner and a Stores
-- user, a supplier, a product with its mill length and reorder level, a rack, an order (MTC required) confirmed and
-- sent, a GRN posted against it with two measured bars ("MTC pending"), a draft GRN cancelled with its challan free
-- again, and an approved opening-stock batch. Used by db/tests/upgrade/021_after_test.sql and
-- server/test/upgrade/021_qc_mtc_reversal.test.ts. Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade21 Owner'), ('DEMO Upgrade21 Stores');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO Upgrade21 Owner' THEN 'owner' ELSE 'stores_dispatch' END
 WHERE u.full_name LIKE 'DEMO Upgrade21 %';
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
SELECT '7228', 'HSN', 'DEMO Bars and rods of alloy steel', 'verified', u.id, now() FROM app_user u WHERE u.full_name = 'DEMO Upgrade21 Owner';
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), u.id, now() FROM hsn_code h, app_user u WHERE h.code = '7228' AND u.full_name = 'DEMO Upgrade21 Owner';
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO bearing steel (before 021)');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level)
SELECT g.id, 'ROUND', 50, h.id, 'mm', 30000 FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO Upgrade21 Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45);
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack 1', 'DEMO Warehouse A');

-- An order for 4 bars (MTC required), confirmed and sent.
INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note, mtc_required)
SELECT c.id, v.id, DATE '2026-11-15', DATE '2026-11-18', 45, 'paid', u.id, false, 'DEMO U21 SENT', true
  FROM company c, vendor v, app_user u WHERE v.legal_name = 'DEMO Upgrade21 Alloys' AND u.full_name = 'DEMO Upgrade21 Owner';
INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, rate, rate_basis, hsn_id, hsn_rate_id, gst_rate)
SELECT o.id, 1, p.id, 4, 'bar', 339.096, 8100, 'per_bar', p.hsn_id, gst_rate_line_on(p.hsn_id, DATE '2026-11-15'), 18 FROM purchase_order o, product p WHERE o.note = 'DEMO U21 SENT';
WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-11-15'))
UPDATE purchase_order SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_by = created_by, confirmed_at = now() FROM n WHERE note = 'DEMO U21 SENT';
INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by) SELECT o.id, 0, 'whatsapp', now(), o.created_by FROM purchase_order o WHERE o.note = 'DEMO U21 SENT';
UPDATE purchase_order SET status = 'sent', sent_at = now(), sent_by = created_by, sent_via = 'whatsapp' WHERE note = 'DEMO U21 SENT';

-- A GRN of 2 of the 4 bars, posted as 020 posts it.
INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, note, created_by)
SELECT 1, DATE '2026-11-16', v.id, 'DEMO U21 CH 1', DATE '2026-11-16', 'DEMO U21 GRN', u.id FROM vendor v, app_user u WHERE v.legal_name = 'DEMO Upgrade21 Alloys' AND u.full_name = 'DEMO Upgrade21 Stores';
INSERT INTO grn_line (grn_id, line_no, po_line_id, product_id, unit, rate_basis, rate, location, split_mode, actual_weight_kg, vendor_weight_kg, heat_no)
SELECT g.id, 1, l.id, l.product_id, 'bar', 'per_bar', 8100, 'main', 'length', 169.548, 169.548, 'H 7720'
  FROM grn g, purchase_order_line l JOIN purchase_order o ON o.id = l.po_id WHERE g.note = 'DEMO U21 GRN' AND o.note = 'DEMO U21 SENT';
SELECT issue_bar_number(DATE '2026-11-16', u.id, g.id, NULL) FROM grn g, app_user u, generate_series(1, 2) WHERE g.note = 'DEMO U21 GRN' AND u.full_name = 'DEMO Upgrade21 Stores';
INSERT INTO grn_piece (grn_line_id, seq, bar_number, pieces, length_mm, rack_id)
SELECT l.id, row_number() OVER (ORDER BY b.number), b.number, 1, 5500, (SELECT id FROM rack) FROM grn_line l JOIN grn g ON g.id = l.grn_id JOIN bar_number b ON b.grn_id = g.id WHERE g.note = 'DEMO U21 GRN';
SELECT set_config('erp.grn_post', (SELECT id::text FROM grn WHERE note = 'DEMO U21 GRN'), true);
WITH n AS (SELECT * FROM next_document_number('grn', 'grn', DATE '2026-11-16'))
UPDATE grn SET status = 'posted', number = n.formatted, document_number_id = n.id, grn_date = DATE '2026-11-16', posted_by = created_by, posted_at = now(),
               submitted_by = created_by, submitted_at = now() FROM n WHERE note = 'DEMO U21 GRN';
SELECT grn_write_stock(id, created_by, DATE '2026-11-16') FROM grn WHERE note = 'DEMO U21 GRN';
SELECT set_config('erp.grn_post', '', true);

-- A draft GRN cancelled with a reason (its challan is free again).
INSERT INTO grn (company_id, grn_date, vendor_id, challan_no, challan_date, note, created_by)
SELECT 1, DATE '2026-11-16', v.id, 'DEMO U21 CH 2', DATE '2026-11-16', 'DEMO U21 CANCELLED', u.id FROM vendor v, app_user u WHERE v.legal_name = 'DEMO Upgrade21 Alloys' AND u.full_name = 'DEMO Upgrade21 Stores';
UPDATE grn SET status = 'cancelled', status_reason = 'DEMO entered twice' WHERE note = 'DEMO U21 CANCELLED';

-- An approved opening-stock batch of one bar of 3000 mm (rate pending).
INSERT INTO opening_stock_batch (company_id, created_by, note) SELECT 1, id, 'DEMO U21 OPENING' FROM app_user WHERE full_name = 'DEMO Upgrade21 Stores';
INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, rack_id, heat_no)
SELECT b.id, 1, p.id, 1, 3000, 46.240, (SELECT id FROM rack), 'H 7720' FROM opening_stock_batch b, product p WHERE b.note = 'DEMO U21 OPENING';
SELECT set_config('erp.opening_approve', (SELECT id::text FROM opening_stock_batch WHERE note = 'DEMO U21 OPENING'), true);
UPDATE opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now() WHERE note = 'DEMO U21 OPENING';
SELECT opening_write_stock(id, created_by, DATE '2026-11-16') FROM opening_stock_batch WHERE note = 'DEMO U21 OPENING';
SELECT set_config('erp.opening_approve', '', true);
COMMIT;
