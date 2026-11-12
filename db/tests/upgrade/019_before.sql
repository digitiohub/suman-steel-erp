-- Realistic demo data as the version before migration 019 wrote it: a vendor whose approved bank account (the
-- default) has a replacement waiting for an Owner's approval. Invented demo data only; setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade19 Owner'), ('DEMO Upgrade19 Purchase');
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code)
VALUES ('DEMO Upgrade19 Mills', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27');
INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, status, decided_by, decided_at, is_default)
SELECT v.id, v.legal_name, '190011112222', 'HDFC0001234', 'DEMO Bank', 'DEMO Branch', p.id, 'approved', o.id, now(), true
  FROM vendor v, app_user p, app_user o WHERE v.legal_name = 'DEMO Upgrade19 Mills' AND p.full_name = 'DEMO Upgrade19 Purchase' AND o.full_name = 'DEMO Upgrade19 Owner';
INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, replaces_id)
SELECT v.id, v.legal_name, '190099993333', 'HDFC0001234', 'DEMO Bank', 'DEMO Branch', p.id, b.id
  FROM vendor v JOIN vendor_bank_account b ON b.vendor_id = v.id, app_user p WHERE v.legal_name = 'DEMO Upgrade19 Mills' AND p.full_name = 'DEMO Upgrade19 Purchase';
-- A vendor whose only account is pending, marked default by 016's backfill (as the previous version left it).
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code)
VALUES ('DEMO Upgrade19 Pending Only', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27');
INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, is_default)
SELECT v.id, v.legal_name, '191155556666', 'SBIN0001234', 'DEMO Bank', 'DEMO Branch', p.id, true
  FROM vendor v, app_user p WHERE v.legal_name = 'DEMO Upgrade19 Pending Only' AND p.full_name = 'DEMO Upgrade19 Purchase';
COMMIT;
