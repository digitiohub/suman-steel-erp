-- Realistic demo data as the version before migration 023 (the Tally link) wrote it: a vendor already linked to its Tally
-- ledger, a Tally ledger list loaded from an Excel import, and a confirmed GST ledger. Used by 023_after_test.sql.
-- Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO Upgrade23 Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45);
INSERT INTO tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO Upgrade23 Alloys A/c', 'Sundry Creditors'), (1, 'DEMO Upgrade23 Purchase', 'Purchase Accounts');
INSERT INTO vendor_ledger (company_id, vendor_id, ledger_id)
SELECT 1, v.id, l.id FROM vendor v, tally_ledger l WHERE v.legal_name = 'DEMO Upgrade23 Alloys' AND l.name = 'DEMO Upgrade23 Alloys A/c';
COMMIT;
