-- Realistic demo data as the version before migration 048 (what a Tally voucher carries) wrote it: one transporter's bill payable,
-- one waiting for the Owner and one cancelled; none of them was ever queued for Tally. Used by db/tests/upgrade/048_after_test.sql.
-- Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade48 Owner');
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO Upgrade48 Roadways', ARRAY[list_entry_id('vendor_type', 'Transporter')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 30);
INSERT INTO transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, created_by)
SELECT 1, v.id, x.no, DATE '2026-11-20', 'LR-' || x.no, 2000, 5, u.id FROM vendor v, app_user u, (VALUES ('U48-1'), ('U48-2'), ('U48-3')) x(no)
 WHERE v.legal_name = 'DEMO Upgrade48 Roadways' AND u.full_name = 'DEMO Upgrade48 Owner';
SET session_replication_role = replica;   -- as posted before: the approval was set by the server
UPDATE transporter_bill SET approval = 'pending' WHERE bill_no = 'U48-2';
UPDATE transporter_bill SET status = 'cancelled', status_reason = 'DEMO entered twice' WHERE bill_no = 'U48-3';
SET session_replication_role = DEFAULT;
COMMIT;
