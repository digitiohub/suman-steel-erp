-- Tests for db/schema/005_parties.sql — every test names the rule it proves.
-- Run with db/tests/run.sh. Uses invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

-- Bank name and branch (required since 010) do not matter to these older tests: a demo default, rolled back with the rest.
ALTER TABLE vendor_bank_account ALTER COLUMN bank_name SET DEFAULT 'DEMO Bank', ALTER COLUMN branch SET DEFAULT 'DEMO Branch';

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

-- Build a valid demo GSTIN from its first 14 characters.
CREATE FUNCTION pg_temp.mk_gstin(p14 text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE cs text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; s int := 0; p int;
BEGIN
  FOR i IN 1..14 LOOP
    p := (strpos(cs, substr(p14, i, 1)) - 1) * (CASE WHEN i % 2 = 1 THEN 1 ELSE 2 END);
    s := s + p / 36 + p % 36;
  END LOOP;
  RETURN p14 || substr(cs, ((36 - s % 36) % 36) + 1, 1);
END $$;

-- Run SQL, then force deferred checks; record pass/fail.
CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
  END;
END $$;

CREATE FUNCTION pg_temp.fails(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    RAISE EXCEPTION 'NO_ERROR';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'NO_ERROR' THEN
      INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'was accepted but should be refused');
    ELSE
      INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, true, SQLERRM);
    END IF;
  END;
END $$;

CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail)
  VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

SET CONSTRAINTS ALL DEFERRED;

-- As the screens do (013): an approval says which version was reviewed. Here every record of the kind is
-- marked as reviewed at its current version, so each test below is refused (or not) for its own reason.
CREATE FUNCTION pg_temp.seen_all(k text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE i bigint;
BEGIN
  FOR i IN EXECUTE format('SELECT id FROM erp.%I', CASE k WHEN 'gst_ledger' THEN 'tax_ledger_map' WHEN 'bank_account' THEN 'vendor_bank_account' ELSE k END) LOOP
    PERFORM erp.require_reviewed(k, i, erp.review_version(k, i));
  END LOOP;
END $$;

-- ---------- fixtures (demo) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO Owner'), ('DEMO Accounts Head'), ('DEMO Sales');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO Owner' THEN 'owner' WHEN 'DEMO Accounts Head' THEN 'accounts_head' ELSE 'sales' END
 WHERE u.full_name LIKE 'DEMO %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
-- Act as a person, as the server does with withActor().
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;

-- One customer and one vendor entered by hand, and one import batch of each.
SELECT pg_temp.act('DEMO Sales');
WITH c AS (INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('DEMO Hand Dies', pg_temp.mk_gstin('27AAHCD0001A1Z'), 'AAHCD0001A', '27') RETURNING id),
     s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) SELECT id, 1, 'DEMO Hand Dies — Main', 'credit', 30 FROM c RETURNING id)
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'Plot 1', 'Pune', '27', '411026' FROM s;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('DEMO Hand Mills', ARRAY[list_entry_id('vendor_type','Supplier')], pg_temp.mk_gstin('27AAHCM0001A1Z'), 'AAHCM0001A', '27');

SELECT pg_temp.act('DEMO Accounts Head');
INSERT INTO import_batch (kind, source, file_name, rows_in_file, imported, already_existed, problems, created_by)
VALUES ('customer', 'excel', 'customers.xlsx', 2, 2, 0, 0, pg_temp.uid('DEMO Accounts Head')),
       ('vendor', 'tally_xml', 'Master.xml', 1, 1, 0, 0, pg_temp.uid('DEMO Accounts Head'));
CREATE FUNCTION pg_temp.batch(k text) RETURNS bigint LANGUAGE sql AS $$ SELECT max(id) FROM erp.import_batch WHERE kind = k $$;
WITH c AS (INSERT INTO customer (legal_name, gstin, pan, state_code, import_batch_id) VALUES ('DEMO Imported Dies', pg_temp.mk_gstin('27AAICD0001A1Z'), 'AAICD0001A', '27', pg_temp.batch('customer')) RETURNING id),
     s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, import_batch_id) SELECT id, 1, 'DEMO Imported Dies — Main', 'credit', 45, pg_temp.batch('customer') FROM c RETURNING id),
     a AS (INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode, import_batch_id) SELECT id, 'billing', true, 'Gala 4', 'Thane', '27', '400601', pg_temp.batch('customer') FROM s RETURNING customer_site_id)
INSERT INTO contact (customer_site_id, name, mobile, import_batch_id) SELECT customer_site_id, 'DEMO Buyer', '9000000001', pg_temp.batch('customer') FROM a;
-- A second plant imported under the customer entered by hand.
WITH s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, import_batch_id)
           SELECT id, 2, 'DEMO Hand Dies — Chakan', 'advance', pg_temp.batch('customer') FROM customer WHERE legal_name = 'DEMO Hand Dies' RETURNING id)
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode, import_batch_id) SELECT id, 'billing', true, 'Chakan MIDC', 'Pune', '27', '410501', pg_temp.batch('customer') FROM s;
INSERT INTO tally_ledger (company_id, name, tally_group, import_batch_id) VALUES (1, 'DEMO Imported Dies', 'Sundry Debtors', pg_temp.batch('customer'));
INSERT INTO customer_ledger (company_id, customer_id, ledger_id)
SELECT 1, c.id, t.id FROM customer c, tally_ledger t WHERE c.legal_name = 'DEMO Imported Dies' AND t.name = 'DEMO Imported Dies';
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, import_batch_id) VALUES ('DEMO Imported Roadways', ARRAY[list_entry_id('vendor_type','Transporter')], pg_temp.mk_gstin('27AAICR0001A1Z'), 'AAICR0001A', '27', pg_temp.batch('vendor'));
SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

-- ---------- C07 / C08 / C09 / C11: the database repeats the server's checks ----------
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('C07', 'Sales may block a customer with a reason',
  $q$UPDATE customer SET status = 'blocked', status_reason = 'cheque bounced 12 Oct' WHERE legal_name = 'DEMO Hand Dies'$q$);
SELECT pg_temp.fails('C07', 'Sales cannot make a blocked customer active again (Owner or Accounts head approves)',
  $q$UPDATE customer SET status = 'active', status_reason = NULL WHERE legal_name = 'DEMO Hand Dies'$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.ok('C07', 'The Accounts head makes it active again',
  $q$UPDATE customer SET status = 'active', status_reason = NULL WHERE legal_name = 'DEMO Hand Dies'$q$);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('C08', 'Sales may put a credit hold with a reason',
  $q$UPDATE customer SET credit_hold = true, credit_hold_reason = 'over 90 days' WHERE legal_name = 'DEMO Hand Dies'$q$);
SELECT pg_temp.fails('C08', 'Sales cannot release a credit hold',
  $q$UPDATE customer SET credit_hold = false, credit_hold_reason = NULL WHERE legal_name = 'DEMO Hand Dies'$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.ok('C08', 'The Accounts head releases the credit hold (customer.credit.override, owner 24 Oct 2026)',
  $q$UPDATE customer SET credit_hold = false, credit_hold_reason = NULL WHERE legal_name = 'DEMO Hand Dies'$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.fails('C09', 'The Accounts head cannot set "No limit" (Owner only)',
  $q$UPDATE customer_site SET no_limit = true, credit_limit = NULL, no_limit_approved_by = pg_temp.uid('DEMO Accounts Head') WHERE plant_name = 'DEMO Hand Dies — Main'$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.fails('C09', '"No limit" recorded as approved by someone who is not an Owner is refused',
  $q$UPDATE customer_site SET no_limit = true, credit_limit = NULL, no_limit_approved_by = pg_temp.uid('DEMO Sales') WHERE plant_name = 'DEMO Hand Dies — Main'$q$);
SELECT pg_temp.ok('C09', 'An Owner sets "No limit"',
  $q$UPDATE customer_site SET no_limit = true, credit_limit = NULL, no_limit_approved_by = pg_temp.uid('DEMO Owner') WHERE plant_name = 'DEMO Hand Dies — Main'$q$);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.fails('C11', 'Sales cannot change credit days directly',
  $q$UPDATE customer_site SET credit_days = 90 WHERE plant_name = 'DEMO Hand Dies — Main'$q$);
SELECT pg_temp.ok('C11', 'Sales may ask for a change (a change request)',
  $q$INSERT INTO change_request (entity, entity_id, kind, proposed, reason, requested_by)
     SELECT 'customer_site', id, 'credit_terms', '{"creditDays": 60}', 'customer asked', pg_temp.uid('DEMO Sales') FROM customer_site WHERE plant_name = 'DEMO Hand Dies — Main'$q$);
SELECT pg_temp.fails('C11', 'Sales cannot approve a change request',
  $q$SELECT pg_temp.seen_all('change_request'); UPDATE change_request SET status = 'approved', decided_by = pg_temp.uid('DEMO Sales'), decided_at = now() WHERE reason = 'customer asked'$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.fails('C11', 'The approver must be the person recorded as deciding',
  $q$SELECT pg_temp.seen_all('change_request'); UPDATE change_request SET status = 'approved', decided_by = pg_temp.uid('DEMO Owner'), decided_at = now() WHERE reason = 'customer asked'$q$);
SELECT pg_temp.ok('C11', 'The Accounts head approves and the new days apply',
  $q$SELECT pg_temp.seen_all('change_request'); UPDATE change_request SET status = 'approved', decided_by = pg_temp.uid('DEMO Accounts Head'), decided_at = now() WHERE reason = 'customer asked';
     UPDATE customer_site SET credit_days = 60 WHERE plant_name = 'DEMO Hand Dies — Main'$q$);
SELECT pg_temp.fails('C11', 'A decided change request cannot be decided again',
  $q$SELECT pg_temp.seen_all('change_request'); UPDATE change_request SET status = 'rejected' WHERE reason = 'customer asked'$q$);
SELECT pg_temp.fails('C06', 'A customer''s GSTIN is never changed (one customer is one GSTIN)',
  $q$UPDATE customer SET gstin = pg_temp.mk_gstin('27AAHCD0001A2Z') WHERE legal_name = 'DEMO Hand Dies'$q$);

-- ---------- V08: bank accounts ----------
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.fails('V08', 'A new bank account cannot be entered as already approved',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, status, requested_by, decided_by, decided_at)
     SELECT id, 'DEMO Hand Mills', '000123456789', 'HDFC0000123', 'approved', pg_temp.uid('DEMO Sales'), pg_temp.uid('DEMO Owner'), now() FROM vendor WHERE legal_name = 'DEMO Hand Mills'$q$);
SELECT pg_temp.ok('V08', 'A new bank account starts pending',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, requested_by)
     SELECT id, 'DEMO Hand Mills', '000123456789', 'HDFC0000123', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Hand Mills'$q$);
SELECT pg_temp.fails('V08', 'Sales cannot approve a bank account (vendor.bank.approve)',
  $q$SELECT pg_temp.seen_all('bank_account'); UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO Owner'), decided_at = now() WHERE account_number = '000123456789'$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.fails('V08', 'The Accounts head cannot approve a bank account (Owners only, 24 Oct 2026)',
  $q$SELECT pg_temp.seen_all('bank_account'); UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO Accounts Head'), decided_at = now() WHERE account_number = '000123456789'$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('V08', 'An Owner approves it',
  $q$SELECT pg_temp.seen_all('bank_account'); UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO Owner'), decided_at = now() WHERE account_number = '000123456789'$q$);
SELECT pg_temp.fails('V08', 'An account number is never edited (a changed account is a new account, pending again)',
  $q$UPDATE vendor_bank_account SET account_number = '000999999999' WHERE account_number = '000123456789'$q$);
SELECT pg_temp.fails('V08', 'Retiring an account needs a reason',
  $q$UPDATE vendor_bank_account SET status = 'retired', retired_by = pg_temp.uid('DEMO Accounts Head'), retired_at = now() WHERE account_number = '000123456789'$q$);
SELECT pg_temp.ok('V08', 'An approved account is retired with a reason',
  $q$UPDATE vendor_bank_account SET status = 'retired', retired_by = pg_temp.uid('DEMO Accounts Head'), retired_at = now(), retire_reason = 'vendor closed this account' WHERE account_number = '000123456789'$q$);
SELECT pg_temp.fails('V08', 'A retired account cannot be approved again',
  $q$SELECT pg_temp.seen_all('bank_account'); UPDATE vendor_bank_account SET status = 'approved', retired_by = NULL, retired_at = NULL, retire_reason = NULL WHERE account_number = '000123456789'$q$);
-- Review finding, 24 Oct 2026 (008): a rejected or retired account may be entered again as a new pending record.
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('V08', 'A retired or rejected account is entered again as a new record, pending a fresh approval; the old one keeps its history',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, requested_by)
     SELECT id, 'DEMO Hand Mills Pvt Ltd', '000123456789', 'HDFC0000123', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Hand Mills'$q$);
SELECT pg_temp.fails('V08', 'The same account cannot be pending or approved twice',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, requested_by)
     SELECT id, 'DEMO Hand Mills', '000123456789', 'HDFC0000123', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Hand Mills'$q$);
SELECT pg_temp.eq('V08', 'Both records are kept: the retired one and the new pending one',
  (SELECT string_agg(status, ',' ORDER BY id) FROM vendor_bank_account WHERE account_number = '000123456789'), 'retired,pending');
INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, requested_by)
SELECT id, 'DEMO Hnad Mills', '000222333444', 'HDFC0000222', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Hand Mills';
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.seen_all('bank_account'); UPDATE vendor_bank_account SET status = 'rejected', decided_by = pg_temp.uid('DEMO Owner'), decided_at = now(), decision_note = 'name misspelt' WHERE account_number = '000222333444';
SELECT pg_temp.fails('V08', 'A rejected account is never reopened or edited (it stays in history unchanged)',
  $q$UPDATE vendor_bank_account SET status = 'pending', decided_by = NULL, decided_at = NULL WHERE account_number = '000222333444'$q$);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('V08', 'After a rejection the corrected account is entered again as a new pending record',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, requested_by)
     SELECT id, 'DEMO Hand Mills', '000222333444', 'HDFC0000222', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Hand Mills'$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('V08', 'An Owner approves the resubmitted account',
  $q$SELECT pg_temp.seen_all('bank_account'); UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO Owner'), decided_at = now() WHERE account_number = '000222333444' AND status = 'pending'$q$);
SELECT pg_temp.eq('V08', 'History keeps the rejected entry unchanged next to the approved one',
  (SELECT string_agg(status || ':' || account_name, ',' ORDER BY id) FROM vendor_bank_account WHERE account_number = '000222333444'), 'rejected:DEMO Hnad Mills,approved:DEMO Hand Mills');

-- ---------- T06: freight contracts ----------
SELECT pg_temp.act('DEMO Accounts Head');
INSERT INTO freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective)
SELECT id, 'Mumbai', 'Pune', 'per_kg', 2.50, daterange('2026-10-01', '2027-04-01') FROM vendor WHERE legal_name = 'DEMO Imported Roadways';
SELECT pg_temp.fails('T06', 'Only an Owner finalizes a freight contract',
  $q$SELECT pg_temp.seen_all('freight_contract'); UPDATE freight_contract SET status = 'finalized', finalized_by = pg_temp.uid('DEMO Accounts Head'), finalized_at = now() WHERE from_city = 'Mumbai'$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('T06', 'An Owner finalizes it',
  $q$SELECT pg_temp.seen_all('freight_contract'); UPDATE freight_contract SET status = 'finalized', finalized_by = pg_temp.uid('DEMO Owner'), finalized_at = now() WHERE from_city = 'Mumbai'$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.fails('T06', 'Only an Owner reopens a finalized contract',
  $q$SELECT pg_temp.seen_all('freight_contract'); UPDATE freight_contract SET status = 'draft', finalized_by = NULL, finalized_at = NULL WHERE from_city = 'Mumbai'$q$);

-- ---------- Unregistered parties: one per name and state [PENDING Q-2a-1] ----------
SELECT pg_temp.ok('C04', 'An unregistered customer saves with its state',
  $q$WITH c AS (INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO Shree Tools', true, '27') RETURNING id),
          s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 1, 'DEMO Shree Tools', 'advance' FROM c RETURNING id)
     INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'Shop 2', 'Bhiwandi', '27', '421302' FROM s$q$);
-- (Owner 24 Oct 2026: the same unregistered party is name + state + city or PIN; the server checks it — see 006 and the server tests.)
SELECT pg_temp.ok('C16', 'The same name in another state is a different unregistered customer',
  $q$WITH c AS (INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO Shree Tools', true, '24') RETURNING id),
          s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 1, 'DEMO Shree Tools', 'advance' FROM c RETURNING id)
     INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'Shop 9', 'Surat', '24', '395003' FROM s$q$);

-- ---------- V04: a similar name shows a warning ----------
SELECT pg_temp.eq('V04', 'A similar vendor name is found (for the warning)',
  (SELECT legal_name FROM vendor WHERE erp.similarity(lower(legal_name), lower('Demo Hand Mill')) > 0.5 ORDER BY 1 LIMIT 1), 'DEMO Hand Mills');

-- ---------- C16 / V12: undoing an import ----------
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.fails('C15', 'Customers are still never deleted outside an import undo',
  $q$DELETE FROM customer WHERE legal_name = 'DEMO Hand Dies'$q$);
SELECT pg_temp.fails('C15', 'The undo setting does not allow deleting a record outside the batch',
  $q$SELECT set_config('erp.undo_batch', pg_temp.batch('customer')::text, true); DELETE FROM customer_site WHERE plant_name = 'DEMO Hand Dies — Main'$q$);
SELECT set_config('erp.undo_batch', '', false);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.fails('C16', 'Only an Owner undoes an import',
  $q$SELECT pg_temp.seen_all('import_batch'); SELECT undo_import_batch(pg_temp.batch('customer'), pg_temp.uid('DEMO Accounts Head'), 'wrong file')$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.fails('C16', 'Undoing an import needs a reason',
  $q$SELECT pg_temp.seen_all('import_batch'); SELECT undo_import_batch(pg_temp.batch('customer'), pg_temp.uid('DEMO Owner'), '  ')$q$);

-- A test-only document that uses an imported customer.
CREATE TABLE erp.test_document (id int PRIMARY KEY, customer_id bigint REFERENCES erp.customer);
INSERT INTO erp.test_document SELECT 1, id FROM customer WHERE legal_name = 'DEMO Imported Dies';
SELECT pg_temp.eq('C16', 'A batch whose customer is used on a document is reported as in use',
  import_batch_in_use(pg_temp.batch('customer')), 'one of its records is already used (test document)');
SELECT pg_temp.fails('C16', 'Undo is refused once a record of the import is used on a document',
  $q$SELECT pg_temp.seen_all('import_batch'); SELECT undo_import_batch(pg_temp.batch('customer'), pg_temp.uid('DEMO Owner'), 'wrong file')$q$);
TRUNCATE erp.test_document;
SELECT pg_temp.eq('C16', 'With the document gone, nothing is in use', import_batch_in_use(pg_temp.batch('customer')), NULL::text);
INSERT INTO contact (customer_site_id, name, mobile) SELECT id, 'DEMO Added By Hand', '9000000002' FROM customer_site WHERE plant_name = 'DEMO Imported Dies — Main';
SELECT pg_temp.eq('C16', 'A contact added by hand after the import blocks the undo (it would be lost)',
  import_batch_in_use(pg_temp.batch('customer')), 'an address or contact was added to one of its records after the import');
UPDATE contact SET import_batch_id = pg_temp.batch('customer') WHERE name = 'DEMO Added By Hand';  -- treated as imported for the rest of the test
SELECT set_config('erp.reason', 'Import undone: wrong file', false);
SELECT pg_temp.ok('C16', 'An Owner undoes an unused import',
  $q$SELECT pg_temp.seen_all('import_batch'); SELECT undo_import_batch(pg_temp.batch('customer'), pg_temp.uid('DEMO Owner'), 'wrong file')$q$);
SELECT set_config('erp.reason', '', false);
SELECT pg_temp.eq('C16', 'The imported customer, its plant, address, contact and ledger are removed',
  (SELECT count(*) FROM customer WHERE legal_name = 'DEMO Imported Dies') + (SELECT count(*) FROM contact WHERE name = 'DEMO Buyer')
  + (SELECT count(*) FROM tally_ledger WHERE name = 'DEMO Imported Dies') + (SELECT count(*) FROM address WHERE city = 'Thane'), 0::bigint);
SELECT pg_temp.eq('C16', 'A plant imported under a customer entered by hand is removed; the customer stays',
  (SELECT count(*) FROM customer_site WHERE plant_name = 'DEMO Hand Dies — Chakan') || '/' || (SELECT count(*) FROM customer WHERE legal_name = 'DEMO Hand Dies'), '0/1');
SELECT pg_temp.eq('C16', 'Each removal is in the activity log with the reason',
  (SELECT count(*) FROM activity_log WHERE action = 'delete' AND table_name = 'customer' AND reason = 'Import undone: wrong file'), 1::bigint);
SELECT pg_temp.eq('C16', 'The undo itself is recorded on the import batch, with who and why',
  (SELECT undone_by = pg_temp.uid('DEMO Owner') AND undo_reason = 'wrong file' FROM import_batch WHERE id = pg_temp.batch('customer')), true);
SELECT pg_temp.fails('C16', 'An import cannot be undone twice',
  $q$SELECT pg_temp.seen_all('import_batch'); SELECT undo_import_batch(pg_temp.batch('customer'), pg_temp.uid('DEMO Owner'), 'again')$q$);
SELECT pg_temp.fails('C16', 'An import batch record is never deleted',
  $q$DELETE FROM import_batch WHERE id = pg_temp.batch('customer')$q$);

-- The imported transporter already has a freight contract (above).
SELECT pg_temp.eq('V12', 'A vendor import whose transporter has a freight contract is in use',
  import_batch_in_use(pg_temp.batch('vendor')), 'one of its records is already used (freight contract)');
SELECT pg_temp.fails('V12', 'Undo of that vendor import is refused',
  $q$SELECT pg_temp.seen_all('import_batch'); SELECT undo_import_batch(pg_temp.batch('vendor'), pg_temp.uid('DEMO Owner'), 'wrong file')$q$);

-- A plant added by hand to an imported customer blocks the undo too.
INSERT INTO import_batch (kind, source, file_name, rows_in_file, imported, already_existed, problems, created_by)
VALUES ('customer', 'excel', 'more.xlsx', 1, 1, 0, 0, pg_temp.uid('DEMO Owner'));
WITH c AS (INSERT INTO customer (legal_name, gstin, pan, state_code, import_batch_id) VALUES ('DEMO Third Dies', pg_temp.mk_gstin('27AAICT0001A1Z'), 'AAICT0001A', '27', pg_temp.batch('customer')) RETURNING id),
     s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, import_batch_id) SELECT id, 1, 'DEMO Third Dies', 'advance', pg_temp.batch('customer') FROM c RETURNING id)
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'Unit 7', 'Nashik', '27', '422007' FROM s;
INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 2, 'DEMO Third Dies — Sinnar', 'advance' FROM customer WHERE legal_name = 'DEMO Third Dies';
SELECT pg_temp.eq('C16', 'A batch whose customer got a plant by hand afterwards is in use',
  import_batch_in_use(pg_temp.batch('customer')), 'DEMO Third Dies has a plant that was added after the import');

-- ---------- Demo data lock ----------
SELECT pg_temp.eq('Demo lock', 'Rows whose name starts with "DEMO " are listed for the lock',
  (SELECT count(*) > 0 FROM demo_rows() WHERE kind = 'customer') AND (SELECT count(*) > 0 FROM demo_rows() WHERE kind = 'vendor'), true);
SELECT pg_temp.eq('Demo lock', 'A real name is not listed',
  (SELECT count(*) FROM demo_rows() WHERE name NOT ILIKE 'DEMO %'), 0::bigint);

-- ---------- report ----------
\pset footer off
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result,
       left(coalesce(detail, ''), 110) AS detail
  FROM t_result ORDER BY n;

DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;

ROLLBACK;
