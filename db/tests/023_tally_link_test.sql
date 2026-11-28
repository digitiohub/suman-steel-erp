-- Tests for db/schema/023_tally_link.sql (Phase 6, first slice) — the Tally connection, connector keys, the voucher
-- queue, Tally balances. Rules TL01, TL02, TL03, TL07, TL11; Purchase B14, D04.
-- Invented demo data only; everything is rolled back.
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
    VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0,
            CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

-- A GSTIN with its correct check digit, from its first 14 characters (demo only).
CREATE FUNCTION pg_temp.gstin(p text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE cs constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; s int := 0; x int;
BEGIN
  FOR i IN 1..14 LOOP
    x := (strpos(cs, substr(p, i, 1)) - 1) * (CASE WHEN i % 2 = 1 THEN 1 ELSE 2 END);
    s := s + (x / 36) + (x % 36);
  END LOOP;
  RETURN p || substr(cs, ((36 - (s % 36)) % 36) + 1, 1);
END $$;


-- ---------- fixtures (demo), entered as setup (nobody acting) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO TL Owner'), ('DEMO TL Maker'), ('DEMO TL Approver'), ('DEMO TL Viewer');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO TL Owner' THEN 'owner' WHEN 'DEMO TL Maker' THEN 'purchase'
                                                      WHEN 'DEMO TL Approver' THEN 'accounts_head' ELSE 'view_only' END
 WHERE u.full_name LIKE 'DEMO TL %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.b(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.purchase_bill WHERE remarks = n $$;
SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('998719', 'SAC', 'DEMO Repairs', 'verified', pg_temp.uid('DEMO TL Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO TL Owner'), now() FROM hsn_code;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO TL Workshop', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AADCD1234E1Z'), 'AADCD1234E', '27', 30);
INSERT INTO tally_ledger (company_id, name, tally_group) VALUES (1, 'DEMO Purchase Account', 'Purchase Accounts'), (1, 'DEMO Purchase Returns', 'Purchase Accounts');

-- An expense bill, entered, submitted and posted by two people: the posting queues its Tally voucher.
SELECT pg_temp.act('DEMO TL Maker');
INSERT INTO purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, remarks, created_by)
SELECT 1, 'expense', v.id, 'TL-REP-1', today_ist(), today_ist(), today_ist() + 30, '27', 'TL1', pg_temp.uid('DEMO TL Maker') FROM vendor v WHERE v.legal_name = 'DEMO TL Workshop';
INSERT INTO purchase_bill_line (bill_id, line_no, description, hsn_id, unit, quantity, rate_basis, rate) SELECT pg_temp.b('TL1'), 1, 'DEMO repair', id, 'nos', 1, 'per_service', 10000 FROM hsn_code;
UPDATE purchase_bill SET status = 'submitted', submitted_by = pg_temp.uid('DEMO TL Maker'), submitted_at = now() WHERE remarks = 'TL1';

-- ---------- TL02: posting queues the voucher, in the same step ----------
SELECT pg_temp.act('DEMO TL Approver');
SELECT pg_temp.eq('TL02', 'Nothing is queued before the bill is posted', (SELECT count(*) FROM tally_voucher), 0::bigint);
SELECT pg_temp.ok('TL02', 'The Accounts head posts the bill', $q$SELECT bill_post(pg_temp.b('TL1'), false)$q$);
SELECT pg_temp.eq('TL02', 'Its Purchase voucher is queued with the bill''s number, party and total (₹11,800)',
  (SELECT voucher_type || ' ' || voucher_number || ' ' || party || ' ' || amount || ' ' || status FROM tally_voucher WHERE source_type = 'purchase_bill'),
  'Purchase PV/26-27/0001 DEMO TL Workshop 11800.00 pending');
SELECT pg_temp.refused('TL07', 'A voucher is never written straight into the queue', $q$INSERT INTO tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount) VALUES (1, 'purchase_bill', 999, 'Purchase', 'X', current_date, 'X', 1)$q$, 'queued only by posting');
SELECT pg_temp.refused('TL07', 'The same bill is never queued twice',
  $q$SELECT set_config('erp.tally_queueing', 'on', true); INSERT INTO tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount) SELECT 1, 'purchase_bill', source_id, 'Purchase', 'X', current_date, 'X', 1 FROM tally_voucher$q$, 'tally_voucher_once');
SELECT pg_temp.refused('TL02', 'What the voucher says never changes', $q$UPDATE tally_voucher SET amount = 1$q$, 'says what the document said');
SELECT pg_temp.refused('TL02', 'A voucher is never deleted', $q$DELETE FROM tally_voucher$q$, 'never deleted');

-- ---------- a debit note queues its own voucher ----------
SELECT pg_temp.act('DEMO TL Maker');
SELECT pg_temp.ok('D04', 'A debit note for ₹1,000 + GST is raised against the bill',
  $q$INSERT INTO purchase_debit_note (company_id, dn_date, vendor_id, kind, bill_id, reason, created_by, inter_state) SELECT 1, today_ist(), vendor_id, 'rate_difference', id, 'DEMO TL DN', pg_temp.uid('DEMO TL Maker'), false FROM purchase_bill WHERE remarks = 'TL1';
     INSERT INTO purchase_debit_note_line (note_id, line_no, line_kind, description, hsn_id, unit, quantity, rate_basis, rate, gst_rate) SELECT n.id, 1, 'charge', 'DEMO adjustment', h.id, 'nos', 1, 'per_service', 1000, 18 FROM purchase_debit_note n, hsn_code h WHERE n.reason = 'DEMO TL DN'$q$);
SELECT pg_temp.act('DEMO TL Approver');
SELECT pg_temp.ok('D04', 'A second person posts it', $q$SELECT debit_note_post(id) FROM purchase_debit_note WHERE reason = 'DEMO TL DN'$q$);
SELECT pg_temp.eq('TL02', 'A Debit Note voucher of ₹1,180 is queued', (SELECT voucher_type || ' ' || amount FROM tally_voucher WHERE source_type = 'purchase_debit_note'), 'Debit Note 1180.00');

-- ---------- TL07: the steps of a voucher ----------
SELECT pg_temp.act('');
SELECT pg_temp.ok('TL01', 'The connector claims the voucher (no person acts)', $q$UPDATE tally_voucher SET status = 'claimed', claimed_at = now(), attempts = attempts + 1, xml = '<ENVELOPE/>' WHERE source_type = 'purchase_bill'$q$);
SELECT pg_temp.refused('TL07', 'A voucher cannot jump from claimed to pending by hand without a person', $q$UPDATE tally_voucher SET status = 'sent' WHERE source_type = 'purchase_debit_note'$q$, 'pending voucher cannot become sent');
SELECT pg_temp.ok('TL01', 'Tally refuses it: the connector reports the error', $q$UPDATE tally_voucher SET status = 'failed', last_error = 'DEMO Ledger Purchase Account does not exist' WHERE source_type = 'purchase_bill'$q$);
SELECT pg_temp.act('DEMO TL Viewer');
SELECT pg_temp.refused('TL07', 'A view-only user cannot retry (tally.export)', $q$UPDATE tally_voucher SET status = 'pending' WHERE source_type = 'purchase_bill'$q$, 'retry or settle');
SELECT pg_temp.act('DEMO TL Maker');
SELECT pg_temp.ok('TL07', 'Purchase retries the failed voucher: it is pending again, its old error cleared', $q$UPDATE tally_voucher SET status = 'pending' WHERE source_type = 'purchase_bill'$q$);
SELECT pg_temp.eq('TL07', 'The attempt count is kept', (SELECT attempts::text || coalesce(last_error, '-') FROM tally_voucher WHERE source_type = 'purchase_bill'), '1-');
SELECT pg_temp.act('');
SELECT pg_temp.ok('TL07', 'Claimed again and Tally takes it', $q$UPDATE tally_voucher SET status = 'claimed', claimed_at = now(), attempts = attempts + 1, xml = '<ENVELOPE/>' WHERE source_type = 'purchase_bill'; UPDATE tally_voucher SET status = 'sent', sent_at = now(), sent_mode = 'test', tally_ref = 'DEMO-1' WHERE source_type = 'purchase_bill'$q$);
SELECT pg_temp.refused('TL07', 'A voucher Tally has taken never changes again', $q$UPDATE tally_voucher SET status = 'pending' WHERE source_type = 'purchase_bill'$q$, 'never changes');
SELECT pg_temp.refused('TL07', 'A voucher cannot be "sent" without saying which kind of Tally company took it', $q$UPDATE tally_voucher SET status = 'claimed', claimed_at = now() WHERE source_type = 'purchase_debit_note'; UPDATE tally_voucher SET status = 'sent', sent_at = now() WHERE source_type = 'purchase_debit_note'$q$, 'tally_voucher_sent');

-- ---------- TL03: the connection, proven on TEST first ----------
SELECT pg_temp.act('DEMO TL Approver');
SELECT pg_temp.refused('TL03', 'Only an Owner changes the Tally connection', $q$UPDATE tally_connection SET tally_company_name = 'DEMO Test Co'$q$, 'Only an Owner');
SELECT pg_temp.act('DEMO TL Owner');
SELECT pg_temp.ok('TL03', 'The Owner names the Tally company for the first time, switches the link on, and chooses the purchase ledgers',
  $q$UPDATE tally_connection SET tally_company_name = 'DEMO Suman Test Copy', enabled = true, purchase_ledger_id = (SELECT id FROM tally_ledger WHERE name = 'DEMO Purchase Account'), purchase_return_ledger_id = (SELECT id FROM tally_ledger WHERE name = 'DEMO Purchase Returns')$q$);
SELECT pg_temp.refused('TL03', 'It cannot go Live before it is proven on the TEST copy', $q$UPDATE tally_connection SET mode = 'live'$q$, 'tally_connection_live_needs_proof');
SELECT pg_temp.eq('TL03', 'Naming the company the first time does not switch the link off', (SELECT enabled FROM tally_connection), true);
SELECT pg_temp.ok('TL03', 'The Owner records the proof under his own name, then switches to Live', $q$UPDATE tally_connection SET proven_by = erp.actor_id(), proven_at = now(), proven_note = 'DEMO a month of vouchers matched the TEST copy'; UPDATE tally_connection SET mode = 'live'$q$);
SELECT pg_temp.ok('TL03', 'Pointing it at a different Tally company starts again on TEST, proof cleared, switched off',
  $q$UPDATE tally_connection SET tally_company_name = 'DEMO Another Company'$q$);
SELECT pg_temp.eq('TL03', 'Mode test, no proof, not enabled', (SELECT mode || ' ' || (proven_at IS NULL) || ' ' || enabled FROM tally_connection), 'test true false');
SELECT pg_temp.refused('TL03', 'The connection is never deleted', $q$DELETE FROM tally_connection$q$, 'never deleted');

-- ---------- TL01: connector keys ----------
SELECT pg_temp.act('DEMO TL Maker');
SELECT pg_temp.refused('TL01', 'Only an Owner issues a connector key', $q$INSERT INTO tally_connector_key (company_id, label, key_prefix, key_hash, created_by) VALUES (1, 'Office PC', 'tck_abcd', repeat('a', 64), pg_temp.uid('DEMO TL Maker'))$q$, 'Only an Owner');
SELECT pg_temp.act('DEMO TL Owner');
SELECT pg_temp.refused('TL01', 'A key is kept as a 64-character hash, never as the key itself', $q$INSERT INTO tally_connector_key (company_id, label, key_prefix, key_hash, created_by) VALUES (1, 'Office PC', 'tck_abcd', 'tck_plain_key_text', pg_temp.uid('DEMO TL Owner'))$q$, 'tally_connector_key_hash_check');
SELECT pg_temp.ok('TL01', 'The Owner issues a key for the office computer', $q$INSERT INTO tally_connector_key (company_id, label, key_prefix, key_hash, created_by) VALUES (1, 'Office PC', 'tck_abcd', repeat('a', 64), pg_temp.uid('DEMO TL Owner'))$q$);
SELECT pg_temp.refused('TL01', 'The same key cannot be issued twice', $q$INSERT INTO tally_connector_key (company_id, label, key_prefix, key_hash, created_by) VALUES (1, 'Second', 'tck_abcd', repeat('a', 64), pg_temp.uid('DEMO TL Owner'))$q$, 'tally_connector_key_hash_key');
SELECT pg_temp.refused('TL01', 'Revoking a key needs a reason', $q$UPDATE tally_connector_key SET revoked_by = erp.actor_id(), revoked_at = now()$q$, 'tally_connector_key_revoked');
SELECT pg_temp.ok('TL01', 'The Owner revokes it with a reason', $q$UPDATE tally_connector_key SET revoked_by = erp.actor_id(), revoked_at = now(), revoke_reason = 'DEMO computer replaced'$q$);
SELECT pg_temp.refused('TL01', 'A revoked key never changes', $q$UPDATE tally_connector_key SET label = 'x'$q$, 'only ever changes by being revoked');
SELECT pg_temp.refused('TL01', 'A key is never deleted', $q$DELETE FROM tally_connector_key$q$, 'never deleted');

-- ---------- TL11: what Tally reports ----------
SELECT pg_temp.act('');
SELECT pg_temp.ok('TL11', 'The connector reports its heartbeat and Tally''s balances', $q$INSERT INTO tally_connector_status (company_id, last_seen_at, connector_version, tally_version, tally_company) VALUES (1, now(), '1.0', 'TallyPrime 5.0', 'DEMO Another Company');
  INSERT INTO tally_balance (company_id, ledger_name, balance, as_of) VALUES (1, 'DEMO TL Workshop', 10620.00, now())$q$);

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
