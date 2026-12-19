-- Realistic demo data as the version before migration 037 (invoice discount and Tally reversals) wrote it: a vendor's expense bill,
-- entered, submitted and posted, its Purchase voucher queued for Tally. Used by db/tests/upgrade/037_after_test.sql.
-- Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade33 Owner'), ('DEMO Upgrade33 Accounts');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
SELECT '998719', 'SAC', 'DEMO Upgrade33 Repairs', 'verified', id, now() FROM app_user WHERE full_name = 'DEMO Upgrade33 Owner';
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), u.id, now() FROM hsn_code h, app_user u WHERE h.description = 'DEMO Upgrade33 Repairs' AND u.full_name = 'DEMO Upgrade33 Owner';
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO Upgrade33 Workshop', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 30);
INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
SELECT 1, 'expense', v.id, 'U33-REP-1', DATE '2026-11-20', DATE '2026-11-20', DATE '2026-12-20', '27', 'DEMO U33 BILL', u.id
  FROM vendor v, app_user u WHERE v.legal_name = 'DEMO Upgrade33 Workshop' AND u.full_name = 'DEMO Upgrade33 Owner';
INSERT INTO purchase_bill_line (bill_id, line_no, description, hsn_id, unit, quantity, rate_basis, rate)
SELECT b.id, 1, 'DEMO repair of the bandsaw', h.id, 'nos', 1, 'per_service', 10000 FROM purchase_bill b, hsn_code h WHERE b.remarks = 'DEMO U33 BILL' AND h.description = 'DEMO Upgrade33 Repairs';
UPDATE purchase_bill SET status = 'submitted', submitted_by = created_by, submitted_at = now() WHERE remarks = 'DEMO U33 BILL';
WITH n AS (SELECT * FROM next_document_number('purchase_bill', 'purchase_bill', DATE '2026-11-20'))
UPDATE purchase_bill SET status = 'posted', number = n.formatted, document_number_id = n.id, posted_by = (SELECT id FROM app_user WHERE full_name = 'DEMO Upgrade33 Accounts'), posted_at = now() FROM n WHERE remarks = 'DEMO U33 BILL';
COMMIT;
