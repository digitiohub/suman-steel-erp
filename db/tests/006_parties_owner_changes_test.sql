-- Tests for db/schema/006_parties_owner_changes.sql (owner, 24 Oct 2026) — every test names the rule it proves.
-- Run with db/tests/run.sh. Uses invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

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


CREATE FUNCTION pg_temp.new_customer(n text, g text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE cid bigint; sid bigint;
BEGIN
  INSERT INTO erp.customer (legal_name, gstin, pan, state_code) VALUES (n, g, substr(g, 3, 10), left(g, 2)) RETURNING id INTO cid;
  INSERT INTO erp.customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) VALUES (cid, 1, n, 'credit', 30) RETURNING id INTO sid;
  INSERT INTO erp.address (customer_site_id, kind, is_default, line1, city, state_code, pincode) VALUES (sid, 'billing', true, 'Plot 1', 'Pune', left(g, 2), '411026');
  RETURN cid;
END $$;
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.new_customer('DEMO Old Name Dies', pg_temp.mk_gstin('27AAOCD0001A1Z'));
SELECT pg_temp.new_customer('DEMO New Name Dies', pg_temp.mk_gstin('27AANCD0002A1Z'));
SELECT pg_temp.new_customer('DEMO Typo Dies', pg_temp.mk_gstin('27AATCD0003A1Z'));
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, status, status_reason)
VALUES ('DEMO Sleeping Mills', ARRAY[list_entry_id('vendor_type','Supplier')], pg_temp.mk_gstin('27AASCM0004A1Z'), 'AASCM0004A', '27', 'inactive', 'no orders');
SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
CREATE FUNCTION pg_temp.cid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.customer WHERE legal_name = n $$;

-- ---------- Permissions, owner 24 Oct 2026 ----------
SELECT pg_temp.eq('V08', 'The Accounts head no longer approves vendor bank accounts (Owners only)',
  user_may(pg_temp.uid('DEMO Accounts Head'), 'vendor.bank.approve'), false);
SELECT pg_temp.eq('V06', 'Owners and the Accounts head hold master.approve; Sales does not',
  user_may(pg_temp.uid('DEMO Owner'), 'master.approve') AND user_may(pg_temp.uid('DEMO Accounts Head'), 'master.approve') AND NOT user_may(pg_temp.uid('DEMO Sales'), 'master.approve'), true);

-- ---------- V06: a vendor made active again needs the Owner or the Accounts head ----------
SELECT pg_temp.fails('V06', 'Sales cannot make an inactive vendor active again',
  $q$UPDATE vendor SET status = 'active', status_reason = NULL WHERE legal_name = 'DEMO Sleeping Mills'$q$);
SELECT pg_temp.ok('V06', 'Sales may ask for it (a change request)',
  $q$INSERT INTO change_request (entity, entity_id, kind, proposed, reason, requested_by)
     SELECT 'vendor', id, 'reactivate', '{"status":"active"}', 'orders again', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Sleeping Mills'$q$);
SELECT pg_temp.fails('V06', 'Sales cannot approve a vendor change request',
  $q$SELECT pg_temp.seen_all('change_request'); UPDATE change_request SET status = 'approved', decided_by = pg_temp.uid('DEMO Sales'), decided_at = now() WHERE reason = 'orders again'$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.ok('V06', 'The Accounts head approves and the vendor is active again',
  $q$SELECT pg_temp.seen_all('change_request'); UPDATE change_request SET status = 'approved', decided_by = pg_temp.uid('DEMO Accounts Head'), decided_at = now() WHERE reason = 'orders again';
     UPDATE vendor SET status = 'active', status_reason = NULL WHERE legal_name = 'DEMO Sleeping Mills'$q$);

-- ---------- 2A-REPL: GSTIN typing mistake ----------
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.fails('2A-REPL', 'A GSTIN cannot be changed by a plain update',
  $q$UPDATE customer SET gstin = pg_temp.mk_gstin('27AATCD0003B1Z'), pan = 'AATCD0003B' WHERE legal_name = 'DEMO Typo Dies'$q$);
SELECT pg_temp.fails('2A-REPL', 'Sales cannot correct a GSTIN even with the correction marked',
  format($q$SELECT set_config('erp.gstin_correction', 'customer:%s', true);
            UPDATE customer SET gstin = pg_temp.mk_gstin('27AATCD0003B1Z'), pan = 'AATCD0003B' WHERE legal_name = 'DEMO Typo Dies'$q$, pg_temp.cid('DEMO Typo Dies')));
SELECT pg_temp.act('DEMO Accounts Head');
CREATE TABLE erp.test_document (id int PRIMARY KEY, customer_id bigint REFERENCES erp.customer);
INSERT INTO erp.test_document VALUES (1, pg_temp.cid('DEMO Typo Dies'));
SELECT pg_temp.eq('2A-REPL', 'A party used on a document is reported as used',
  party_in_use('customer', pg_temp.cid('DEMO Typo Dies')), 'it is already used on a document (test document)');
SELECT pg_temp.fails('2A-REPL', 'After the party is used on a document, its GSTIN is never corrected',
  format($q$SELECT set_config('erp.gstin_correction', 'customer:%s', true);
            UPDATE customer SET gstin = pg_temp.mk_gstin('27AATCD0003B1Z'), pan = 'AATCD0003B' WHERE legal_name = 'DEMO Typo Dies'$q$, pg_temp.cid('DEMO Typo Dies')));
TRUNCATE erp.test_document;
SELECT pg_temp.ok('2A-REPL', 'Before first use the Accounts head corrects the GSTIN',
  format($q$SELECT set_config('erp.gstin_correction', 'customer:%s', true);
            UPDATE customer SET gstin = pg_temp.mk_gstin('27AATCD0003B1Z'), pan = 'AATCD0003B' WHERE legal_name = 'DEMO Typo Dies'$q$, pg_temp.cid('DEMO Typo Dies')));
SELECT set_config('erp.gstin_correction', '', false);
SELECT pg_temp.fails('2A-REPL', 'Registered cannot be turned into unregistered by a correction',
  format($q$SELECT set_config('erp.gstin_correction', 'customer:%s', true);
            UPDATE customer SET gstin = NULL, pan = NULL, is_unregistered = true WHERE legal_name = 'DEMO Typo Dies'$q$, pg_temp.cid('DEMO Typo Dies')));
SELECT set_config('erp.gstin_correction', '', false);

-- ---------- 2A-REPL: Replaced by ----------
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.fails('2A-REPL', 'A party that is still active cannot carry a "Replaced by" link',
  $q$UPDATE customer SET replaced_by_id = pg_temp.cid('DEMO New Name Dies') WHERE legal_name = 'DEMO Old Name Dies'$q$);
SELECT pg_temp.fails('2A-REPL', 'A party cannot replace itself',
  $q$UPDATE customer SET status = 'inactive', status_reason = 'x', replaced_by_id = id WHERE legal_name = 'DEMO Old Name Dies'$q$);
-- Owner, 24 Oct 2026 (second answer): only an Owner or the Accounts head (master.approve) marks "Replaced by".
SELECT pg_temp.fails('2A-REPL', 'Sales cannot mark a party "Replaced by"',
  $q$UPDATE customer SET status = 'inactive', status_reason = 'GSTIN changed', replaced_by_id = pg_temp.cid('DEMO New Name Dies') WHERE legal_name = 'DEMO Old Name Dies'$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.ok('2A-REPL', 'Replace: the Accounts head marks the old party "Replaced by"; it becomes inactive with the link',
  $q$UPDATE customer SET status = 'inactive', status_reason = 'GSTIN changed', replaced_by_id = pg_temp.cid('DEMO New Name Dies') WHERE legal_name = 'DEMO Old Name Dies'$q$);
SELECT pg_temp.eq('2A-REPL', 'The new party shows which one it replaces',
  (SELECT legal_name FROM customer WHERE replaced_by_id = pg_temp.cid('DEMO New Name Dies')), 'DEMO Old Name Dies');
SELECT pg_temp.fails('2A-REPL', 'The link is set once and never changed',
  $q$UPDATE customer SET replaced_by_id = pg_temp.cid('DEMO Typo Dies') WHERE legal_name = 'DEMO Old Name Dies'$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.fails('2A-REPL', 'A replaced party is never made active again, not even by an Owner',
  $q$UPDATE customer SET status = 'active', status_reason = NULL WHERE legal_name = 'DEMO Old Name Dies'$q$);
SELECT pg_temp.fails('2A-REPL', 'An inactive party cannot be the replacement',
  $q$UPDATE customer SET status = 'inactive', status_reason = 'x', replaced_by_id = pg_temp.cid('DEMO Old Name Dies') WHERE legal_name = 'DEMO Typo Dies'$q$);
SELECT pg_temp.eq('2A-REPL', 'New documents may use only active parties that are not replaced',
  party_usable_for_new_document('customer', pg_temp.cid('DEMO Old Name Dies')) || '/' || party_usable_for_new_document('customer', pg_temp.cid('DEMO New Name Dies')), 'false/true');

-- ---------- C06 / V04: names compared the owner's way ----------
SELECT pg_temp.eq('C06', 'Names are compared without case, spaces, punctuation, Pvt, Ltd, Private, Limited, LLP or M/s',
  name_key('M/s. Shree Ganesh Tools Pvt. Ltd.') = name_key('shree ganesh tools') AND name_key('DEMO Kolhapur Forgings LLP') = name_key('Demo Kolhapur-Forgings Private Limited'), true);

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
