-- Realistic demo data as the version before migration 024 (quotations and sales orders) wrote it: a customer with a
-- plant on 30 days' credit, its billing address, and an active product. Used by 024_after_test.sql.
-- Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade24 Owner');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) SELECT '7228', 'HSN', 'DEMO Upgrade24 Bars', 'verified', id, now() FROM app_user WHERE full_name = 'DEMO Upgrade24 Owner';
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), (SELECT id FROM app_user WHERE full_name = 'DEMO Upgrade24 Owner'), now() FROM hsn_code WHERE description = 'DEMO Upgrade24 Bars';
INSERT INTO grade (code, material_code, description) VALUES ('UP24', 'TOOL', 'DEMO Upgrade24 grade');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 60, h.id FROM grade g, hsn_code h WHERE g.code = 'UP24' AND h.description = 'DEMO Upgrade24 Bars';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT p.id, 1, 6000 FROM product p JOIN grade g ON g.id = p.grade_id WHERE g.code = 'UP24';
INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO Upgrade24 Dies', true, '27');
INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, credit_limit) SELECT id, 1, 'Main', 'credit', 30, 500000 FROM customer WHERE legal_name = 'DEMO Upgrade24 Dies';
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode)
SELECT s.id, 'billing', true, 'DEMO Plot 24', 'Pune', '27', '411001' FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Upgrade24 Dies';
COMMIT;
