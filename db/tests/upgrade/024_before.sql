-- Realistic demo data as the version before migration 024 (sales settings and enquiries) wrote it: the Owner's own
-- additions to the editable lists, one deactivated, and a customer using one. Used by 024_after_test.sql.
-- Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO list_entry (list, name, sort_order) VALUES ('customer_category', 'DEMO Upgrade24 Toolroom', 90);
INSERT INTO list_entry (list, name, sort_order, is_active, status_reason) VALUES ('vehicle_type', 'DEMO Upgrade24 Trailer', 91, false, 'DEMO sold');
WITH c AS (INSERT INTO customer (legal_name, is_unregistered, state_code, category_id)
             SELECT 'DEMO Upgrade24 Moulds', true, '27', id FROM list_entry WHERE name = 'DEMO Upgrade24 Toolroom' RETURNING id),
     s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 1, 'DEMO Vasai', 'advance' FROM c RETURNING id)
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO Gala 4', 'Vasai', '27', '401208' FROM s;
COMMIT;
