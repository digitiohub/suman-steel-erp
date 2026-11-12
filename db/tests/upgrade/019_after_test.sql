-- After migration 019: the older pending replacement is still found; it cannot be made the default before approval;
-- the older approved account stays the default until the replacement is approved, which then moves the default.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The older approved account is still the default', (SELECT is_default FROM vendor_bank_account WHERE account_number = '190011112222'), true);
DO $$
BEGIN
  BEGIN
    UPDATE vendor_bank_account SET is_default = false WHERE account_number = '190011112222';
    UPDATE vendor_bank_account SET is_default = true WHERE account_number = '190099993333';
    INSERT INTO r VALUES ('The older pending replacement cannot be made the default', false, 'was accepted');
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO r VALUES ('The older pending replacement cannot be made the default', position('can become the default after approval' IN SQLERRM) > 0, SQLERRM);
  END;
END $$;
SELECT pg_temp.eq('… and nothing changed', (SELECT is_default FROM vendor_bank_account WHERE account_number = '190011112222'), true);
UPDATE vendor_bank_account SET status = 'approved', decided_by = (SELECT id FROM app_user WHERE full_name = 'DEMO Upgrade19 Owner'), decided_at = now()
 WHERE account_number = '190099993333';
SELECT pg_temp.eq('Approving the older replacement makes it the default and retires the old account',
  (SELECT string_agg(account_number || ':' || status || ':' || is_default, ' ' ORDER BY account_number) FROM vendor_bank_account WHERE account_number LIKE '1900%'),
  '190011112222:retired:false 190099993333:approved:true');
SELECT pg_temp.eq('The older pending account marked default (016 backfill) is no longer the default',
  (SELECT is_default FROM vendor_bank_account WHERE account_number = '191155556666'), false);
UPDATE vendor_bank_account SET status = 'approved', decided_by = (SELECT id FROM app_user WHERE full_name = 'DEMO Upgrade19 Owner'), decided_at = now()
 WHERE account_number = '191155556666';
SELECT pg_temp.eq('… and becomes the default the moment an Owner approves it', (SELECT is_default FROM vendor_bank_account WHERE account_number = '191155556666'), true);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 019 failed'; END IF; END $$;
