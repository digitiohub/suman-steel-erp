-- After migration 031 (receipts and payments): the bill posted before still owes its whole total, is on the due list,
-- and a payment against it lowers what it owes only once it is marked paid (W12).
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The earlier bill still owes its whole total', (SELECT bill_balance(id) FROM purchase_bill WHERE remarks = 'DEMO U27 BILL'), 11800.00::numeric);
SELECT pg_temp.eq('It is on the due list', (SELECT balance FROM payable_due WHERE number = (SELECT number FROM purchase_bill WHERE remarks = 'DEMO U27 BILL')), 11800.00::numeric);
SELECT pg_temp.eq('Every company has its money settings', (SELECT count(*) FROM money_settings), (SELECT count(*) FROM company));
INSERT INTO vendor_payment (company_id, vendor_id, payment_date, amount, mode, created_by, note)
SELECT 1, vendor_id, DATE '2026-12-01', 5000, 'cash', created_by, 'DEMO U27 PAY' FROM purchase_bill WHERE remarks = 'DEMO U27 BILL';
INSERT INTO vendor_payment_allocation (payment_id, bill_id, amount) SELECT p.id, b.id, 5000 FROM vendor_payment p, purchase_bill b WHERE p.note = 'DEMO U27 PAY' AND b.remarks = 'DEMO U27 BILL';
UPDATE vendor_payment SET status = 'approved', number = 'VP/T/1' WHERE note = 'DEMO U27 PAY';
SELECT pg_temp.eq('An approved payment does not yet lower what the earlier bill owes', (SELECT bill_balance(id) FROM purchase_bill WHERE remarks = 'DEMO U27 BILL'), 11800.00::numeric);
UPDATE vendor_payment SET status = 'paid' WHERE note = 'DEMO U27 PAY';
SELECT pg_temp.eq('Marked paid, it does', (SELECT bill_balance(id) FROM purchase_bill WHERE remarks = 'DEMO U27 BILL'), 6800.00::numeric);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 031 failed'; END IF; END $$;
