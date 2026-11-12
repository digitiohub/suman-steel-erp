-- Realistic demo data as the version before migration 016 (step 2r1) wrote it: customer contacts with no purposes,
-- vendors with bank accounts in every status (no default yet), and a vendor import batch. Used by
-- db/tests/upgrade/016_after_test.sql. Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade Owner'), ('DEMO Upgrade Purchase');
INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO Upgrade Dies', true, '27');
INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) SELECT id, 1, 'DEMO Upgrade Dies — Main', 'credit', 30 FROM customer;
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode)
SELECT id, k, true, 'DEMO Plot 1', 'Pune', '27', '411026' FROM customer_site, unnest(ARRAY['billing', 'delivery']) k;
INSERT INTO contact (customer_site_id, name, mobile, is_primary) SELECT id, 'DEMO Old Contact', '9000000091', true FROM customer_site;
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code)
VALUES ('DEMO Upgrade Mills A', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27'),
       ('DEMO Upgrade Mills B', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27'),
       ('DEMO Upgrade Mills C', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27');
-- A: a rejected account, then an approved one, then a pending one → the approved one becomes the default.
-- B: only a pending account → it becomes the default. C: only a retired account → no default.
INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, status, decided_by, decided_at, decision_note)
SELECT v.id, v.legal_name, x.num, 'HDFC0001234', 'DEMO Bank', 'DEMO Branch', (SELECT id FROM app_user WHERE full_name = 'DEMO Upgrade Purchase'),
       x.status, CASE WHEN x.status <> 'pending' THEN (SELECT id FROM app_user WHERE full_name = 'DEMO Upgrade Owner') END,
       CASE WHEN x.status <> 'pending' THEN now() END, CASE WHEN x.status = 'rejected' THEN 'DEMO wrong name' END
  FROM (VALUES ('DEMO Upgrade Mills A', '100000000001', 'rejected'), ('DEMO Upgrade Mills A', '100000000002', 'approved'), ('DEMO Upgrade Mills A', '100000000003', 'pending'),
               ('DEMO Upgrade Mills B', '200000000001', 'pending'), ('DEMO Upgrade Mills C', '300000000001', 'approved')) x(vname, num, status)
  JOIN vendor v ON v.legal_name = x.vname ORDER BY x.num;
UPDATE vendor_bank_account SET status = 'retired', retired_by = decided_by, retired_at = now(), retire_reason = 'DEMO account closed' WHERE account_number = '300000000001';
COMMIT;
