-- Realistic demo data as the version before migration 022 (purchase bill) wrote it: the owner had already changed the
-- purchase settings, and an earlier vendor with a posted-style GRN history exists. Used by
-- db/tests/upgrade/022_after_test.sql. Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
UPDATE purchase_settings SET po_approval_limit = 250000.00, over_receipt_staff_pct = 3.00 WHERE company_id = 1;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO Upgrade22 Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45);
COMMIT;
