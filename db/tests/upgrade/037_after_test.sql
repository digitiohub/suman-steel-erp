-- After migration 037 (invoice discount and Tally reversals): the purchase voucher queued before is unchanged; a reversal
-- can be queued beside it.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The earlier purchase voucher is still waiting, unchanged', (SELECT (voucher_type, status, amount)::text FROM tally_voucher WHERE source_type = 'purchase_bill'), '(Purchase,pending,11800.00)');
SELECT set_config('erp.tally_queueing', 'on', false);
INSERT INTO tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount) VALUES (1, 'receipt_cancel', 1, 'Journal', 'X-REV', DATE '2026-12-01', 'DEMO', 100);
SELECT pg_temp.eq('A reversal can be queued beside it', (SELECT count(*) FROM tally_voucher), 2::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 037 failed'; END IF; END $$;
