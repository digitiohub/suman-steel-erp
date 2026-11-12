-- Realistic demo data as the version before migration 015 (purchase requisitions and orders) wrote it: vendors,
-- products, HSN rates and a charge an approver had already looked at. Used by db/tests/upgrade/015_after_test.sql
-- and server/test/upgrade/015_purchase.test.ts. Invented demo data only; entered as setup (nobody acting).
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade Owner');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
SELECT '7228', 'HSN', 'DEMO Bars and rods of alloy steel', 'verified', u.id, now() FROM app_user u WHERE u.full_name = 'DEMO Upgrade Owner';
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), u.id, now() FROM hsn_code h, app_user u WHERE h.code = '7228' AND u.full_name = 'DEMO Upgrade Owner';
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO bearing steel (before 015)');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level)
SELECT g.id, 'ROUND', 50, h.id, 'mm', 30000 FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
-- A supplier in Maharashtra and a transporter, as step 2a2 wrote them (types from the editable list).
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO Upgrade Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45),
       ('DEMO Upgrade Roadways', ARRAY[list_entry_id('vendor_type', 'Transporter')], '27AALFK9107G1Z5', 'AALFK9107G', '27', 30);
-- The version an approver may have open on screen while the update runs (013): it must stay the same.
CREATE TABLE public.upgrade_015_seen AS SELECT 'hsn_code'::text AS kind, h.id, erp.review_version('hsn_code', h.id) AS v FROM erp.hsn_code h;
