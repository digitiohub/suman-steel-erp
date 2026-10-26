-- Tests for db/schema/013_reviewed_version.sql — every approval confirms exactly what the approver saw.
-- Run with db/tests/run.sh. Uses invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off
ALTER TABLE vendor_bank_account ALTER COLUMN bank_name SET DEFAULT 'DEMO Bank', ALTER COLUMN branch SET DEFAULT 'DEMO Branch';

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

CREATE FUNCTION pg_temp.mk_gstin(p14 text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE cs text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; s int := 0; p int;
BEGIN
  FOR i IN 1..14 LOOP
    p := (strpos(cs, substr(p14, i, 1)) - 1) * (CASE WHEN i % 2 = 1 THEN 1 ELSE 2 END);
    s := s + p / 36 + p % 36;
  END LOOP;
  RETURN p14 || substr(cs, ((36 - s % 36) % 36) + 1, 1);
END $$;

-- Run SQL, then force deferred checks; record pass/fail. Each test starts with nothing marked as reviewed.
CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM set_config('erp.reviewed', '', true);
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

-- Refused, and for the reason given (so a test never passes because of some other refusal).
CREATE FUNCTION pg_temp.refused(rule text, name text, q text, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    PERFORM set_config('erp.reviewed', '', true);
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    RAISE EXCEPTION 'NO_ERROR';
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail)
    VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0,
            CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail)
  VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

SET CONSTRAINTS ALL DEFERRED;

-- ---------- fixtures (demo), entered as setup (nobody acting) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO RV Owner'), ('DEMO RV Sales');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO RV Owner' THEN 'owner' ELSE 'sales' END
 WHERE u.full_name LIKE 'DEMO RV %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
-- What the screen got when it opened the record.
CREATE TEMP TABLE seen (kind text, id bigint, version text, PRIMARY KEY (kind, id));
CREATE FUNCTION pg_temp.open(k text, i bigint) RETURNS void LANGUAGE sql AS $$
  INSERT INTO seen VALUES (k, i, erp.review_version(k, i)) ON CONFLICT (kind, id) DO UPDATE SET version = EXCLUDED.version
$$;
CREATE FUNCTION pg_temp.v(k text, i bigint) RETURNS text LANGUAGE sql AS $$ SELECT version FROM seen WHERE kind = k AND id = i $$;
SELECT pg_temp.act('');

INSERT INTO import_batch (kind, source, file_name, rows_in_file, imported, already_existed, problems, created_by)
VALUES ('customer', 'excel', 'DEMO-rv.xlsx', 1, 1, 0, 0, pg_temp.uid('DEMO RV Owner'));
CREATE FUNCTION pg_temp.batch() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.import_batch WHERE file_name = 'DEMO-rv.xlsx' $$;
INSERT INTO customer (legal_name, gstin, pan, state_code, import_batch_id) VALUES ('DEMO RV Dies', pg_temp.mk_gstin('27AARCD0001A1Z'), 'AARCD0001A', '27', pg_temp.batch());
INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, import_batch_id)
SELECT id, 1, 'DEMO RV Dies — Main', 'credit', 30, pg_temp.batch() FROM customer WHERE legal_name = 'DEMO RV Dies';
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode, import_batch_id)
SELECT id, 'billing', true, 'Plot 9', 'Pune', '27', '411026', pg_temp.batch() FROM customer_site WHERE plant_name = 'DEMO RV Dies — Main';
CREATE FUNCTION pg_temp.site() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.customer_site WHERE plant_name = 'DEMO RV Dies — Main' $$;
INSERT INTO change_request (entity, entity_id, kind, proposed, reason, requested_by)
VALUES ('customer_site', pg_temp.site(), 'credit_terms', '{"creditBasis":"credit","creditDays":45}', 'DEMO customer asked', pg_temp.uid('DEMO RV Sales'));
CREATE FUNCTION pg_temp.cr() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.change_request WHERE reason = 'DEMO customer asked' $$;

INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code)
VALUES ('DEMO RV Roadways', ARRAY[list_entry_id('vendor_type','Transporter')], pg_temp.mk_gstin('27AARCR0001A1Z'), 'AARCR0001A', '27');
INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, requested_by)
SELECT id, 'DEMO RV Roadways', '000555666777', 'HDFC0000555', pg_temp.uid('DEMO RV Sales') FROM vendor WHERE legal_name = 'DEMO RV Roadways';
CREATE FUNCTION pg_temp.bank() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor_bank_account WHERE account_number = '000555666777' $$;
INSERT INTO freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective)
SELECT id, 'Bhiwandi', 'Nashik', 'per_kg', 2.75, daterange('2026-10-01', '2027-04-01') FROM vendor WHERE legal_name = 'DEMO RV Roadways';
CREATE FUNCTION pg_temp.fc() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.freight_contract WHERE from_city = 'Bhiwandi' $$;

INSERT INTO hsn_code (code, kind, description) VALUES ('7210', 'HSN', 'DEMO Coated flat-rolled');
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange('2017-07-01', NULL), pg_temp.uid('DEMO RV Owner'), now() FROM hsn_code WHERE code = '7210';
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('996512', 'SAC', 'DEMO Courier', 'verified', pg_temp.uid('DEMO RV Owner'), now());
INSERT INTO charge (code, name, sac_id, applies_to) SELECT 'CUR', 'DEMO Courier', id, 'purchase' FROM hsn_code WHERE code = '996512';
CREATE FUNCTION pg_temp.hsn() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.hsn_code WHERE code = '7210' $$;
CREATE FUNCTION pg_temp.chg() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.charge WHERE code = 'CUR' $$;

INSERT INTO tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO RV IGST In', 'Duties & Taxes'), (1, 'DEMO RV IGST In 2', 'Duties & Taxes');
INSERT INTO import_batch (kind, source, file_name, rows_in_file, imported, already_existed, problems, created_by)
VALUES ('tally_ledger', 'tally_xml', 'DEMO-rv-ledgers.xml', 1, 1, 0, 0, pg_temp.uid('DEMO RV Owner'));
CREATE FUNCTION pg_temp.lbatch() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.import_batch WHERE file_name = 'DEMO-rv-ledgers.xml' $$;
INSERT INTO tally_ledger (company_id, name, tally_group, import_batch_id) VALUES (1, 'DEMO RV Courier', 'Indirect Expenses', pg_temp.lbatch());
INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) SELECT 1, 'IGST_INPUT', id FROM tally_ledger WHERE name = 'DEMO RV IGST In';
CREATE FUNCTION pg_temp.map() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.tax_ledger_map WHERE tax_head = 'IGST_INPUT' AND gst_rate IS NULL $$;

-- ---------- the version ----------
SELECT pg_temp.act('DEMO RV Owner');
SELECT pg_temp.eq('2B1-REVIEW', 'A record starts at version 1', (SELECT row_version FROM charge WHERE code = 'CUR'), 1::bigint);
UPDATE charge SET name = 'DEMO Courier charges' WHERE code = 'CUR';
SELECT pg_temp.eq('2B1-REVIEW', 'Every change raises the version by one', (SELECT row_version FROM charge WHERE code = 'CUR'), 2::bigint);
SELECT pg_temp.eq('2B1-REVIEW', 'The History never shows the version (it is internal)',
  (SELECT count(*) FROM activity_log WHERE table_name = 'charge' AND changes ? 'row_version'), 0::bigint);
SELECT pg_temp.eq('2B1-REVIEW', '… and still shows what was changed',
  (SELECT changes->'name'->>'new' FROM activity_log WHERE table_name = 'charge' AND action = 'update' ORDER BY id DESC LIMIT 1), 'DEMO Courier charges');
SELECT pg_temp.refused('2B1-REVIEW', 'An unknown kind of approval is refused', $q$SELECT erp.review_version('anything', 1)$q$, 'unknown kind');

-- ---------- what each approval looks at ----------
SELECT pg_temp.open('change_request', pg_temp.cr());
UPDATE customer_site SET plant_name = 'DEMO RV Dies — Main' WHERE id = pg_temp.site();   -- the same value, saved again
SELECT pg_temp.eq('2B1-REVIEW', 'A credit-terms request: a change to its plant (even saved unchanged) gives a new version',
  erp.review_version('change_request', pg_temp.cr()) = pg_temp.v('change_request', pg_temp.cr()), false);
SELECT pg_temp.open('hsn_code', pg_temp.hsn());
SELECT pg_temp.act('DEMO RV Sales');
INSERT INTO hsn_rate (hsn_id, gst_rate, effective) SELECT pg_temp.hsn(), 12, daterange('2025-09-22', NULL);
SELECT pg_temp.act('DEMO RV Owner');
SELECT pg_temp.eq('2B1-REVIEW', 'An HSN code: a rate line proposed after it was opened gives a new version',
  erp.review_version('hsn_code', pg_temp.hsn()) = pg_temp.v('hsn_code', pg_temp.hsn()), false);
SELECT pg_temp.open('import_batch', pg_temp.batch());
UPDATE address SET line1 = 'Plot 9A' WHERE customer_site_id = pg_temp.site();
SELECT pg_temp.eq('2B1-REVIEW', 'An import: one of its records edited after the list was opened gives a new version',
  erp.review_version('import_batch', pg_temp.batch()) = pg_temp.v('import_batch', pg_temp.batch()), false);

-- ---------- require_reviewed ----------
SELECT pg_temp.refused('2B1-REVIEW', 'An old version is refused in plain words',
  $q$SELECT erp.require_reviewed('import_batch', pg_temp.batch(), pg_temp.v('import_batch', pg_temp.batch()))$q$,
  'This was changed after you opened it — please review again.');
SELECT pg_temp.refused('2B1-REVIEW', 'No version at all is refused', $q$SELECT erp.require_reviewed('charge', pg_temp.chg(), NULL)$q$, 'This was changed after you opened it');
SELECT pg_temp.refused('2B1-REVIEW', 'A record that does not exist is refused', $q$SELECT erp.require_reviewed('charge', -1, '1')$q$, 'This was changed after you opened it');
SELECT pg_temp.ok('2B1-REVIEW', 'The current version is accepted', $q$SELECT erp.require_reviewed('charge', pg_temp.chg(), erp.review_version('charge', pg_temp.chg()))$q$);

-- ---------- every approval says which version was reviewed (second line of defence) ----------
SELECT pg_temp.refused('2B1-REVIEW', 'G12 — A GST ledger is not confirmed without the version reviewed',
  $q$UPDATE tax_ledger_map SET confirmed_by = pg_temp.uid('DEMO RV Owner'), confirmed_at = now() WHERE id = pg_temp.map()$q$, 'which version was reviewed');
SELECT pg_temp.open('gst_ledger', pg_temp.map());
UPDATE tax_ledger_map SET ledger_id = (SELECT id FROM tally_ledger WHERE name = 'DEMO RV IGST In 2') WHERE id = pg_temp.map();
SELECT pg_temp.refused('2B1-REVIEW', 'G12 — Another ledger picked after the screen was opened: confirming what was seen is refused',
  $q$SELECT erp.require_reviewed('gst_ledger', pg_temp.map(), pg_temp.v('gst_ledger', pg_temp.map()));
     UPDATE tax_ledger_map SET confirmed_by = pg_temp.uid('DEMO RV Owner'), confirmed_at = now() WHERE id = pg_temp.map()$q$, 'This was changed after you opened it');
SELECT pg_temp.ok('2B1-REVIEW', 'G12 — Confirmed with the version reviewed',
  $q$SELECT erp.require_reviewed('gst_ledger', pg_temp.map(), erp.review_version('gst_ledger', pg_temp.map()));
     UPDATE tax_ledger_map SET confirmed_by = pg_temp.uid('DEMO RV Owner'), confirmed_at = now() WHERE id = pg_temp.map()$q$);

SELECT pg_temp.refused('2B1-REVIEW', 'V08 — A bank account is not approved without the version reviewed',
  $q$UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO RV Owner'), decided_at = now() WHERE id = pg_temp.bank()$q$, 'which version was reviewed');
SELECT pg_temp.ok('2B1-REVIEW', 'V08 — Approved with the version reviewed',
  $q$SELECT erp.require_reviewed('bank_account', pg_temp.bank(), erp.review_version('bank_account', pg_temp.bank()));
     UPDATE vendor_bank_account SET status = 'approved', decided_by = pg_temp.uid('DEMO RV Owner'), decided_at = now() WHERE id = pg_temp.bank()$q$);

SELECT pg_temp.refused('2B1-REVIEW', 'C11 — A credit-terms request is not decided without the version reviewed',
  $q$UPDATE change_request SET status = 'rejected', decided_by = pg_temp.uid('DEMO RV Owner'), decided_at = now(), decision_note = 'DEMO' WHERE id = pg_temp.cr()$q$, 'which version was reviewed');
SELECT pg_temp.refused('2B1-REVIEW', 'C11 — … nor with the version from before its plant changed',
  $q$SELECT erp.require_reviewed('change_request', pg_temp.cr(), pg_temp.v('change_request', pg_temp.cr()))$q$, 'This was changed after you opened it');

SELECT pg_temp.refused('2B1-REVIEW', 'G08 — "Confirmed by the CA" is not recorded without the version reviewed',
  $q$UPDATE charge SET confirmed_by = pg_temp.uid('DEMO RV Owner'), confirmed_at = now(), ca_note = 'DEMO CA', ca_date = current_date WHERE id = pg_temp.chg()$q$, 'which version was reviewed');
SELECT pg_temp.ok('2B1-REVIEW', 'G08 — Recorded with the version reviewed',
  $q$SELECT erp.require_reviewed('charge', pg_temp.chg(), erp.review_version('charge', pg_temp.chg()));
     UPDATE charge SET confirmed_by = pg_temp.uid('DEMO RV Owner'), confirmed_at = now(), ca_note = 'DEMO CA', ca_date = current_date WHERE id = pg_temp.chg()$q$);
SELECT set_config('erp.reason', 'DEMO: the CA asked again', false);
SELECT pg_temp.refused('2B1-REVIEW', 'G08 — A confirmed charge is not reopened without the version reviewed',
  $q$UPDATE charge SET confirmed_by = NULL, confirmed_at = NULL, ca_note = NULL, ca_date = NULL WHERE id = pg_temp.chg()$q$, 'which version was reviewed');
SELECT set_config('erp.reason', '', false);

SELECT pg_temp.refused('2B1-REVIEW', 'G04 — An HSN code is not verified without the version reviewed',
  $q$UPDATE hsn_code SET status = 'verified', verified_by = pg_temp.uid('DEMO RV Owner'), verified_at = now() WHERE id = pg_temp.hsn()$q$, 'which version was reviewed');
SELECT pg_temp.refused('2B1-REVIEW', 'G04 — … nor with the version from before a rate line was proposed',
  $q$SELECT erp.require_reviewed('hsn_code', pg_temp.hsn(), pg_temp.v('hsn_code', pg_temp.hsn()))$q$, 'This was changed after you opened it');
SELECT set_config('erp.reason', 'DEMO: wrong date', false);
SELECT pg_temp.refused('2B1-REVIEW', 'G05 — A rate line is not withdrawn without the version reviewed',
  $q$UPDATE hsn_rate SET withdrawn_by = pg_temp.uid('DEMO RV Owner'), withdrawn_at = now(), withdraw_reason = 'DEMO: wrong date' WHERE hsn_id = pg_temp.hsn() AND gst_rate = 12$q$, 'which version was reviewed');
SELECT set_config('erp.reason', '', false);
-- Making the 12% proposal usable: the 18% line ends the day before, in the same transaction (as the server does).
SELECT pg_temp.refused('2B1-REVIEW', 'G05 — A rate line is not made usable without the version reviewed',
  $q$UPDATE hsn_rate SET effective = daterange('2017-07-01', '2025-09-22') WHERE hsn_id = pg_temp.hsn() AND gst_rate = 18;
     UPDATE hsn_rate SET approved_by = pg_temp.uid('DEMO RV Owner'), approved_at = now() WHERE hsn_id = pg_temp.hsn() AND gst_rate = 12$q$, 'which version was reviewed');
SELECT pg_temp.ok('2B1-REVIEW', 'G05 — Made usable with the version reviewed',
  $q$SELECT erp.require_reviewed('hsn_code', pg_temp.hsn(), erp.review_version('hsn_code', pg_temp.hsn()));
     UPDATE hsn_rate SET effective = daterange('2017-07-01', '2025-09-22') WHERE hsn_id = pg_temp.hsn() AND gst_rate = 18;
     UPDATE hsn_rate SET approved_by = pg_temp.uid('DEMO RV Owner'), approved_at = now() WHERE hsn_id = pg_temp.hsn() AND gst_rate = 12$q$);

SELECT pg_temp.refused('2B1-REVIEW', 'T06 — A freight contract is not finalized without the version reviewed',
  $q$UPDATE freight_contract SET status = 'finalized', finalized_by = pg_temp.uid('DEMO RV Owner'), finalized_at = now() WHERE id = pg_temp.fc()$q$, 'which version was reviewed');
SELECT pg_temp.ok('2B1-REVIEW', 'T06 — Finalized with the version reviewed',
  $q$SELECT erp.require_reviewed('freight_contract', pg_temp.fc(), erp.review_version('freight_contract', pg_temp.fc()));
     UPDATE freight_contract SET status = 'finalized', finalized_by = pg_temp.uid('DEMO RV Owner'), finalized_at = now() WHERE id = pg_temp.fc()$q$);
SELECT pg_temp.refused('2B1-REVIEW', 'T06 — A finalized freight contract is not reopened without the version reviewed (Codex P1)',
  $q$UPDATE freight_contract SET status = 'draft', finalized_by = NULL, finalized_at = NULL WHERE id = pg_temp.fc()$q$, 'which version was reviewed');
SELECT pg_temp.ok('2B1-REVIEW', 'T06 — Reopened with the version reviewed',
  $q$SELECT erp.require_reviewed('freight_contract', pg_temp.fc(), erp.review_version('freight_contract', pg_temp.fc()));
     UPDATE freight_contract SET status = 'draft', finalized_by = NULL, finalized_at = NULL WHERE id = pg_temp.fc()$q$);

SELECT pg_temp.refused('2B1-REVIEW', 'C16 — An import is not undone without the version reviewed',
  $q$SELECT erp.undo_import_batch(pg_temp.lbatch(), pg_temp.uid('DEMO RV Owner'), 'DEMO: wrong file')$q$, 'which version was reviewed');
SELECT pg_temp.open('import_batch', pg_temp.lbatch());
UPDATE tally_ledger SET tally_group = 'Direct Expenses' WHERE name = 'DEMO RV Courier';
SELECT pg_temp.refused('2B1-REVIEW', 'C16 — … nor with the version from before one of its ledgers was changed',
  $q$SELECT erp.require_reviewed('import_batch', pg_temp.lbatch(), pg_temp.v('import_batch', pg_temp.lbatch()));
     SELECT erp.undo_import_batch(pg_temp.lbatch(), pg_temp.uid('DEMO RV Owner'), 'DEMO: wrong file')$q$, 'This was changed after you opened it');
SELECT pg_temp.ok('2B1-REVIEW', 'C16 — Undone with the version reviewed',
  $q$SELECT erp.require_reviewed('import_batch', pg_temp.lbatch(), erp.review_version('import_batch', pg_temp.lbatch()));
     SELECT erp.undo_import_batch(pg_temp.lbatch(), pg_temp.uid('DEMO RV Owner'), 'DEMO: wrong file')$q$);

-- ---------- summary ----------
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;

ROLLBACK;
