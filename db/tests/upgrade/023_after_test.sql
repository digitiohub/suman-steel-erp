-- After migration 023 (the Tally link): the earlier Tally ledgers and vendor link are untouched, the connection starts
-- switched off on TEST, and the Owner can choose an earlier ledger as the purchase ledger.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The connection starts switched off, on TEST, not proven', (SELECT (enabled, mode, proven_at IS NULL)::text FROM tally_connection WHERE company_id = 1), '(f,test,t)');
SELECT pg_temp.eq('Nothing is queued: no bill had been posted', (SELECT count(*) FROM tally_voucher), 0::bigint);
SELECT pg_temp.eq('The vendor is still linked to its Tally ledger', (SELECT l.name FROM vendor_ledger vl JOIN tally_ledger l ON l.id = vl.ledger_id JOIN vendor v ON v.id = vl.vendor_id WHERE v.legal_name = 'DEMO Upgrade23 Alloys'), 'DEMO Upgrade23 Alloys A/c');
UPDATE tally_connection SET tally_company_name = 'DEMO Test Copy', purchase_ledger_id = (SELECT id FROM tally_ledger WHERE name = 'DEMO Upgrade23 Purchase');
SELECT pg_temp.eq('An earlier ledger can be chosen as the purchase ledger', (SELECT l.name FROM tally_connection c JOIN tally_ledger l ON l.id = c.purchase_ledger_id), 'DEMO Upgrade23 Purchase');
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 023 failed'; END IF; END $$;
