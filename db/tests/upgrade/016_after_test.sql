-- Upgrade test for db/schema/016 (step 2r1): a database built up to 015 with the demo data of 016_before.sql, then upgraded.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

SELECT pg_temp.eq('2R1-C13', 'Upgrade: an older contact keeps its details and has no purposes ticked (the warning asks for them)',
  (SELECT name || '/' || for_invoice_dc || '/' || for_outstanding || '/' || is_primary FROM contact WHERE name = 'DEMO Old Contact'), 'DEMO Old Contact/false/false/true');
SELECT pg_temp.eq('2R1-V08', 'Upgrade: a vendor''s approved account becomes its default (not the rejected or the pending one)',
  (SELECT string_agg(b.account_number || ':' || b.status || ':' || b.is_default, ' ' ORDER BY b.account_number) FROM vendor_bank_account b JOIN vendor v ON v.id = b.vendor_id WHERE v.legal_name = 'DEMO Upgrade Mills A'),
  '100000000001:rejected:false 100000000002:approved:true 100000000003:pending:false');
-- Owner, 13 Nov 2026 (migration 019): a pending account is never the default; it becomes the default when approved.
SELECT pg_temp.eq('2R1-V08', 'Upgrade: a vendor with only a pending account has no default until an Owner approves it',
  (SELECT is_default FROM vendor_bank_account WHERE account_number = '200000000001'), false);
UPDATE vendor_bank_account SET status = 'approved', decided_by = (SELECT id FROM app_user WHERE full_name = 'DEMO Upgrade Owner'), decided_at = now()
 WHERE account_number = '200000000001';
SELECT pg_temp.eq('2R1-V08', 'Upgrade: once approved, that account becomes the vendor''s default',
  (SELECT is_default FROM vendor_bank_account WHERE account_number = '200000000001'), true);
SELECT pg_temp.eq('2R1-V08', 'Upgrade: a retired account is never the default',
  (SELECT is_default FROM vendor_bank_account WHERE account_number = '300000000001'), false);
SELECT pg_temp.eq('2R1-V08', 'Upgrade: approval and payment use read the same as before (approved yes, pending no)',
  (SELECT bank_account_usable_for_payment(id) FROM vendor_bank_account WHERE account_number = '100000000002')::text || '/' ||
  (SELECT bank_account_usable_for_payment(id) FROM vendor_bank_account WHERE account_number = '100000000003')::text, 'true/false');
SELECT pg_temp.eq('C16', 'Upgrade: older bank accounts belong to no import batch',
  (SELECT count(*) FROM vendor_bank_account WHERE import_batch_id IS NOT NULL), 0::bigint);

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE f int;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok) INTO f FROM t_result;
  IF f > 0 THEN RAISE EXCEPTION '% upgrade test(s) failed', f; END IF;
END $$;
ROLLBACK;
