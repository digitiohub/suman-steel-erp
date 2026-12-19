-- Realistic demo data as the version before migration 043 (branches) wrote it: two racks and a bar standing on one.
-- Used by db/tests/upgrade/043_after_test.sql. Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade43 Owner'), ('DEMO Upgrade43 Stores');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
SELECT '7228', 'HSN', 'DEMO Upgrade43 Bars', 'verified', id, now() FROM app_user WHERE full_name = 'DEMO Upgrade43 Owner';
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), u.id, now() FROM hsn_code h, app_user u WHERE h.description = 'DEMO Upgrade43 Bars' AND u.full_name = 'DEMO Upgrade43 Owner';
INSERT INTO grade (code, material_code, description) VALUES ('U43', 'ALLOY', 'DEMO Upgrade43');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h WHERE g.code = 'U43' AND h.description = 'DEMO Upgrade43 Bars';
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'U43-A', 'DEMO Rack A', 'DEMO Warehouse'), (1, 'U43-B', 'DEMO Rack B', 'DEMO Yard');
INSERT INTO opening_stock_batch (company_id, source, note, created_by) SELECT 1, 'screen', 'DEMO U43', id FROM app_user WHERE full_name = 'DEMO Upgrade43 Stores';
INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, location, rack_id)
SELECT b.id, 1, p.id, 1, 1000, 15.413, 'main', r.id FROM opening_stock_batch b, product p, rack r WHERE b.note = 'DEMO U43' AND r.code = 'U43-A';
SELECT set_config('erp.opening_approve', (SELECT id::text FROM opening_stock_batch WHERE note = 'DEMO U43'), false);
UPDATE opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now() WHERE note = 'DEMO U43';
SELECT opening_write_stock(id, created_by, current_date) FROM opening_stock_batch WHERE note = 'DEMO U43';
COMMIT;
