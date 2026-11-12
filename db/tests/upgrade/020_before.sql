-- Realistic demo data as the version before migration 020 (Phase 3b1) wrote it: an Owner and a Stores user, a
-- supplier, a product with its mill length, the Purchase settings as an Owner left them, an order confirmed and sent,
-- and a draft order without rates. Used by db/tests/upgrade/020_after_test.sql and server/test/upgrade/020_grn_stock.test.ts.
-- Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade20 Owner'), ('DEMO Upgrade20 Stores');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO Upgrade20 Owner' THEN 'owner' ELSE 'stores_dispatch' END
 WHERE u.full_name LIKE 'DEMO Upgrade20 %';
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
SELECT '7228', 'HSN', 'DEMO Bars and rods of alloy steel', 'verified', u.id, now() FROM app_user u WHERE u.full_name = 'DEMO Upgrade20 Owner';
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), u.id, now() FROM hsn_code h, app_user u WHERE h.code = '7228' AND u.full_name = 'DEMO Upgrade20 Owner';
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO bearing steel (before 020)');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO Upgrade20 Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45);
-- The Owner's over-receipt limits (O14), set before the weight tolerance existed.
UPDATE purchase_settings SET over_receipt_staff_pct = 3, over_receipt_owner_pct = 8;
-- An order confirmed and sent, and a draft without rates (both as 015–019 wrote them).
INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note)
SELECT c.id, v.id, current_date, current_date + 3, 45, 'paid', u.id, false, n
  FROM company c, vendor v, app_user u, (VALUES ('DEMO U20 SENT'), ('DEMO U20 DRAFT')) AS x(n)
 WHERE v.legal_name = 'DEMO Upgrade20 Alloys' AND u.full_name = 'DEMO Upgrade20 Owner';
INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, rate, rate_basis, hsn_id, hsn_rate_id, gst_rate)
SELECT o.id, 1, p.id, 500, 'kg', 500, 95.50, 'per_kg', p.hsn_id, gst_rate_line_on(p.hsn_id, current_date), 18 FROM purchase_order o, product p WHERE o.note = 'DEMO U20 SENT';
INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, hsn_id)
SELECT o.id, 1, p.id, 200, 'kg', 200, p.hsn_id FROM purchase_order o, product p WHERE o.note = 'DEMO U20 DRAFT';
WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', current_date))
UPDATE purchase_order SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_by = created_by, confirmed_at = now() FROM n WHERE note = 'DEMO U20 SENT';
INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by)
SELECT o.id, 0, 'whatsapp', now(), o.created_by FROM purchase_order o WHERE o.note = 'DEMO U20 SENT';
UPDATE purchase_order SET status = 'sent', sent_at = now(), sent_by = created_by, sent_via = 'whatsapp' WHERE note = 'DEMO U20 SENT';
COMMIT;
