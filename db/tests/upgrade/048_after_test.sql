-- After migration 048 (what a Tally voucher carries): the payable transporter bill of before waits for Tally once, the one still to
-- be approved and the cancelled one do not.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('Only the payable bill waits for Tally, with its GST', (SELECT string_agg(b.bill_no || ' ' || v.status || ' ' || v.amount || ' ' || v.change_no, ', ')
  FROM tally_voucher v JOIN transporter_bill b ON b.id = v.source_id WHERE v.source_type = 'transporter_bill'), 'U48-1 pending 2100.00 0');
SELECT pg_temp.eq('The bills themselves are unchanged', (SELECT string_agg(bill_no || ' ' || status || ' ' || approval, ', ' ORDER BY bill_no) FROM transporter_bill),
  'U48-1 posted not_needed, U48-2 posted pending, U48-3 cancelled not_needed');
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 048 failed'; END IF; END $$;
