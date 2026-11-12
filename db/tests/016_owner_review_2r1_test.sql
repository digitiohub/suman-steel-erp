-- Tests for db/schema/016_owner_review_2r1.sql (step 2r1) — every test names the rule it proves.
-- Run with db/tests/run.sh. Invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;
CREATE FUNCTION pg_temp.refused(rule text, name text, q text, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    RAISE EXCEPTION 'NO_ERROR';
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail)
    VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0, CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;
CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

-- ---------- fixtures (setup, nobody acting) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO R1 Owner'), ('DEMO R1 Owner Two'), ('DEMO R1 Purchase');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE WHEN u.full_name LIKE '%Owner%' THEN 'owner' ELSE 'purchase' END WHERE u.full_name LIKE 'DEMO R1 %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.acct(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor_bank_account WHERE account_number = n $$;
SELECT pg_temp.act('');
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('DEMO R1 Steel Traders', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27');
INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO R1 Dies', true, '27');
INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) SELECT id, 1, 'DEMO R1 Dies — Main', 'credit', 30 FROM customer WHERE legal_name = 'DEMO R1 Dies';
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode)
SELECT id, k, true, 'DEMO Plot 1', 'Pune', '27', '411026' FROM customer_site, unnest(ARRAY['billing', 'delivery']) k WHERE plant_name = 'DEMO R1 Dies — Main';
CREATE FUNCTION pg_temp.v() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = 'DEMO R1 Steel Traders' $$;

-- ---------- contact purposes ----------
SELECT pg_temp.ok('2R1-C13', 'A customer contact may be for Invoice & DC and for Outstanding & Ledger at once',
  $q$INSERT INTO contact (customer_site_id, name, mobile, for_invoice_dc, for_outstanding) SELECT id, 'DEMO Both', '9000000011', true, true FROM customer_site WHERE plant_name = 'DEMO R1 Dies — Main'$q$);
SELECT pg_temp.ok('2R1-C13', 'A contact may have neither purpose',
  $q$INSERT INTO contact (customer_site_id, name, mobile) SELECT id, 'DEMO Neither', '9000000012' FROM customer_site WHERE plant_name = 'DEMO R1 Dies — Main'$q$);
SELECT pg_temp.refused('2R1-C13', 'A vendor contact has no customer purposes (the owner decides about vendor ticks)',
  $q$INSERT INTO contact (vendor_id, name, mobile, for_invoice_dc) VALUES (pg_temp.v(), 'DEMO Vendor', '9000000013', true)$q$, 'contact_purposes_customer_only');

-- ---------- bank accounts ----------
SELECT pg_temp.act('DEMO R1 Purchase');
SELECT pg_temp.refused('2R1-V08', 'A pending account is never the default (owner, 13 Nov 2026; migration 019)',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, is_default)
     VALUES (pg_temp.v(), 'DEMO R1 Steel Traders', '111122223333', 'HDFC0001234', 'DEMO Bank', 'DEMO Branch', pg_temp.uid('DEMO R1 Purchase'), true)$q$, 'can become the default after approval');
SELECT pg_temp.ok('2R1-V08', 'An account entered on the vendor form starts pending, not the default',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by)
     VALUES (pg_temp.v(), 'DEMO R1 Steel Traders', '111122223333', 'HDFC0001234', 'DEMO Bank', 'DEMO Branch', pg_temp.uid('DEMO R1 Purchase'))$q$);
SELECT pg_temp.refused('2R1-V08', 'It cannot be made the default by a later change either (UPDATE)',
  $q$UPDATE vendor_bank_account SET is_default = true WHERE account_number = '111122223333'$q$, 'can become the default after approval');
SELECT pg_temp.refused('2R1-V08', 'A new account cannot start approved', $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, status, decided_by, decided_at)
     VALUES (pg_temp.v(), 'X', '999988887777', 'HDFC0001234', 'DEMO Bank', 'DEMO Branch', pg_temp.uid('DEMO R1 Purchase'), 'approved', pg_temp.uid('DEMO R1 Owner'), now())$q$, 'pending approval');
SELECT pg_temp.eq('2R1-V08', 'Payment use is blocked while the account is pending', bank_account_usable_for_payment(pg_temp.acct('111122223333')), false);
SELECT pg_temp.refused('2R1-V08', 'Purchase cannot approve (vendor.bank.approve, Owners)',
  $q$SELECT require_reviewed('bank_account', pg_temp.acct('111122223333'), review_version('bank_account', pg_temp.acct('111122223333')));
     UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO R1 Purchase'), decided_at = now() WHERE account_number = '111122223333'$q$, 'permission to approve');
SELECT pg_temp.act('DEMO R1 Owner');
SELECT pg_temp.ok('2R1-V08', 'An Owner approves it; then it can be used for payment',
  $q$SELECT require_reviewed('bank_account', pg_temp.acct('111122223333'), review_version('bank_account', pg_temp.acct('111122223333')));
     UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO R1 Owner'), decided_at = now() WHERE account_number = '111122223333'$q$);
SELECT pg_temp.eq('2R1-V08', 'Approved: usable for payment', bank_account_usable_for_payment(pg_temp.acct('111122223333')), true);
SELECT pg_temp.eq('2R1-V08', 'The vendor had no default: the approved account becomes the default', (SELECT is_default FROM vendor_bank_account WHERE account_number = '111122223333'), true);
SELECT pg_temp.act('DEMO R1 Purchase');
SELECT pg_temp.refused('2R1-V08', 'An approved account''s number is never edited', $q$UPDATE vendor_bank_account SET account_number = '111122224444' WHERE account_number = '111122223333'$q$, 'never edited');
SELECT pg_temp.refused('2R1-V08', 'A replacement is never the default before it is approved',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, replaces_id, is_default)
     VALUES (pg_temp.v(), 'DEMO R1 Steel Traders', '111122224444', 'ICIC0001234', 'DEMO Bank 2', 'DEMO Branch', pg_temp.uid('DEMO R1 Purchase'), pg_temp.acct('111122223333'), true)$q$, 'can become the default after approval');
SELECT pg_temp.ok('2R1-V08', 'A changed number or IFSC is a new pending account that replaces the approved one',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by, replaces_id)
     VALUES (pg_temp.v(), 'DEMO R1 Steel Traders', '111122224444', 'ICIC0001234', 'DEMO Bank 2', 'DEMO Branch', pg_temp.uid('DEMO R1 Purchase'), pg_temp.acct('111122223333'))$q$);
SELECT pg_temp.eq('2R1-V08', 'Until it is approved the old account stays approved and the default (payments go on to it)',
  (SELECT status || '/' || is_default FROM vendor_bank_account WHERE account_number = '111122223333'), 'approved/true');
SELECT pg_temp.act('DEMO R1 Owner Two');
SELECT pg_temp.ok('2R1-V08', 'Another Owner approves the replacement',
  $q$SELECT require_reviewed('bank_account', pg_temp.acct('111122224444'), review_version('bank_account', pg_temp.acct('111122224444')));
     UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO R1 Owner Two'), decided_at = now() WHERE account_number = '111122224444'$q$);
SELECT pg_temp.eq('2R1-V08', 'The replaced account is retired with the reason, and the new one is the default',
  (SELECT string_agg(account_number || ':' || status || ':' || is_default, ' ' ORDER BY id) FROM vendor_bank_account WHERE vendor_id = pg_temp.v()), '111122223333:retired:false 111122224444:approved:true');
SELECT pg_temp.eq('2R1-V08', 'The retired account cannot be used for payment', bank_account_usable_for_payment(pg_temp.acct('111122223333')), false);
SELECT pg_temp.act('DEMO R1 Owner');
SELECT pg_temp.ok('2R1-V08', 'An account an Owner entered …',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, bank_name, branch, requested_by)
     VALUES (pg_temp.v(), 'DEMO R1 Steel Traders', '555566667777', 'SBIN0001234', 'DEMO Bank 3', 'DEMO Branch', pg_temp.uid('DEMO R1 Owner'))$q$);
SELECT pg_temp.refused('2R1-V08', '… is never approved by that same Owner (a different Owner approves)',
  $q$SELECT require_reviewed('bank_account', pg_temp.acct('555566667777'), review_version('bank_account', pg_temp.acct('555566667777')));
     UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO R1 Owner'), decided_at = now() WHERE account_number = '555566667777'$q$, 'bank_maker_checker');

-- ---------- summary ----------
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE f int;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok) INTO f FROM t_result;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;
ROLLBACK;
