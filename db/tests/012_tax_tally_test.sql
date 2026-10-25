-- Tests for db/schema/012_tax_tally.sql (Phase 2b1) — every test names the rule it proves.
-- Run with db/tests/run.sh. Uses invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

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
INSERT INTO app_user (full_name) VALUES ('DEMO Owner'), ('DEMO Head'), ('DEMO Accounts'), ('DEMO Sales'), ('DEMO Stores');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO Owner' THEN 'owner' WHEN 'DEMO Head' THEN 'accounts_head'
                                                      WHEN 'DEMO Accounts' THEN 'accounts' WHEN 'DEMO Sales' THEN 'sales' ELSE 'stores_dispatch' END
 WHERE u.full_name LIKE 'DEMO %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.why(r text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.reason', r, false) $$;
CREATE FUNCTION pg_temp.hsn(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.hsn_code WHERE code = c $$;
CREATE FUNCTION pg_temp.led(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.tally_ledger WHERE name = n $$;

INSERT INTO tally_ledger (company_id, name, tally_group) VALUES
  (1, 'DEMO Input CGST', 'Duties & Taxes'), (1, 'DEMO Output CGST', 'Duties & Taxes'), (1, 'DEMO Round Off', 'Indirect Expenses'),
  (1, 'DEMO Freight Inward', 'Purchase Accounts'), (1, 'DEMO Party Dies', 'Sundry Debtors'), (1, 'DEMO Spare', 'Indirect Expenses'),
  (1, 'DEMO RCM CGST', 'Duties & Taxes');
INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('DEMO Party Dies', pg_temp.mk_gstin('27AAPCD7001K1Z'), 'AAPCD7001K', '27');
INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) SELECT id, 1, 'DEMO Party Dies', 'credit', 30 FROM customer WHERE legal_name = 'DEMO Party Dies';
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'Plot 1', 'Pune', '27', '411026' FROM customer_site WHERE plant_name = 'DEMO Party Dies';
INSERT INTO customer_ledger (company_id, customer_id, ledger_id) SELECT 1, c.id, pg_temp.led('DEMO Party Dies') FROM customer c WHERE c.legal_name = 'DEMO Party Dies';

-- ---------- permissions ----------
SELECT pg_temp.eq('2B1-PERM', 'tax.edit: Owner, Accounts head, Accounts and Sales (owner, 25 Oct 2026)',
  (SELECT string_agg(r.key, ',' ORDER BY r.key) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE rp.permission_key = 'tax.edit'), 'accounts,accounts_head,owner,sales');
SELECT pg_temp.eq('2B1-PERM', 'tax.approve (confirm GST ledgers): Owner and Accounts head',
  (SELECT string_agg(r.key, ',' ORDER BY r.key) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE rp.permission_key = 'tax.approve'), 'accounts_head,owner');
SELECT pg_temp.eq('2B1-PERM', 'company.settings (company settings, CA confirmation of charges): Owner only',
  (SELECT string_agg(r.key, ',' ORDER BY r.key) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE rp.permission_key = 'company.settings'), 'owner');

-- ---------- G01: company settings ----------
SELECT pg_temp.eq('G01', 'Our state is taken from our GSTIN 27AEEFS9782F1ZH', (SELECT state_code FROM company WHERE id = 1), '27'::char(2));
SELECT pg_temp.fails('G01', 'Our GSTIN is never changed, even outside the server', $q$UPDATE company SET gstin = pg_temp.mk_gstin('27AEEFS9783F1Z') WHERE id = 1$q$);
SELECT pg_temp.act('DEMO Head');
SELECT pg_temp.fails('G01', 'The Accounts head cannot change the company settings (Owner only)', $q$UPDATE company SET name = 'DEMO Renamed LLP' WHERE id = 1$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('G01', 'An Owner changes the company name', $q$UPDATE company SET name = 'SUMAN STEELS INDIA LLP (DEMO)' WHERE id = 1$q$);
SELECT pg_temp.fails('G01', 'An empty company name is refused', $q$UPDATE company SET name = '  ' WHERE id = 1$q$);

-- ---------- G13: round-off ledger ----------
SELECT pg_temp.fails('G13', 'Posting asks for the round-off ledger: refused while it is not set', $q$SELECT erp.tax_ledger_for(1::smallint, 'ROUND_OFF')$q$);
SELECT pg_temp.fails('G13', 'A customer''s ledger cannot be the round-off ledger (TL04)', $q$UPDATE company SET round_off_ledger_id = pg_temp.led('DEMO Party Dies') WHERE id = 1$q$);
SELECT pg_temp.ok('G13', 'An Owner picks the round-off ledger from the Tally ledgers', $q$UPDATE company SET round_off_ledger_id = pg_temp.led('DEMO Round Off') WHERE id = 1$q$);
SELECT pg_temp.eq('G13', 'Posting then uses that ledger', erp.tax_ledger_for(1::smallint, 'ROUND_OFF'), pg_temp.led('DEMO Round Off'));
SELECT pg_temp.fails('TL04', 'The round-off ledger cannot then be linked to a customer', $q$INSERT INTO customer_ledger (company_id, customer_id, customer_site_id, ledger_id) SELECT 1, s.customer_id, s.id, pg_temp.led('DEMO Round Off') FROM customer_site s WHERE s.plant_name = 'DEMO Party Dies'$q$);

-- ---------- G04: HSN / SAC codes ----------
SELECT pg_temp.act('DEMO Stores');
SELECT pg_temp.fails('G04', 'Stores (no tax.edit) cannot add an HSN code', $q$INSERT INTO hsn_code (code, kind, description) VALUES ('7208', 'HSN', 'DEMO Flat-rolled iron')$q$);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('G04', 'Sales (tax.edit, owner 25 Oct 2026) adds HSN 7228 and 7224, SAC 996511 and 998540 (provisional)',
  $q$INSERT INTO hsn_code (code, kind, description, created_by) VALUES
       ('7228', 'HSN', 'DEMO Bars of other alloy steel', pg_temp.uid('DEMO Sales')), ('7224', 'HSN', 'DEMO Other alloy steel semi-finished', pg_temp.uid('DEMO Sales')),
       ('996511', 'SAC', 'DEMO Road transport of goods', pg_temp.uid('DEMO Sales')), ('998540', 'SAC', 'DEMO Packing services', pg_temp.uid('DEMO Sales'))$q$);
SELECT pg_temp.eq('G04', 'A new code is provisional', (SELECT status FROM hsn_code WHERE code = '7228'), 'provisional');
SELECT pg_temp.fails('G04', 'An HSN of 5 digits is refused (4, 6 or 8)', $q$INSERT INTO hsn_code (code, kind, description) VALUES ('72281', 'HSN', 'DEMO bad')$q$);
SELECT pg_temp.fails('G04', 'A SAC of 4 digits is refused (6)', $q$INSERT INTO hsn_code (code, kind, description) VALUES ('9965', 'SAC', 'DEMO bad')$q$);
SELECT pg_temp.fails('G04', 'The same code twice is refused', $q$INSERT INTO hsn_code (code, kind, description) VALUES ('7228', 'HSN', 'DEMO again')$q$);
SELECT pg_temp.fails('G04', 'An empty description is refused', $q$INSERT INTO hsn_code (code, kind, description) VALUES ('7219', 'HSN', ' ')$q$);
SELECT pg_temp.fails('G04', 'A code never changes', $q$UPDATE hsn_code SET code = '7229' WHERE code = '7228'$q$);
SELECT pg_temp.fails('G04', 'Sales cannot verify a code: verifying is tax.approve (owner, 26 Oct 2026)', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_code SET status = 'verified', verified_by = pg_temp.uid('DEMO Sales'), verified_at = now() WHERE code = '7228'$q$);
SELECT pg_temp.fails('G04', 'Sales cannot add a code already verified', $q$INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7225', 'HSN', 'DEMO x', 'verified', pg_temp.uid('DEMO Sales'), now())$q$);
SELECT pg_temp.act('DEMO Head');
SELECT pg_temp.fails('G04', 'Verified in the name of someone else is refused', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_code SET status = 'verified', verified_by = pg_temp.uid('DEMO Owner'), verified_at = now() WHERE code = '7228'$q$);
SELECT pg_temp.ok('G04', 'The Accounts head (tax.approve) verifies 7228, 7224 and 996511 in their own name',
  $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_code SET status = 'verified', verified_by = pg_temp.uid('DEMO Head'), verified_at = now() WHERE code IN ('7228', '7224', '996511')$q$);
SELECT pg_temp.fails('G04', 'A verified code never goes back to provisional', $q$UPDATE hsn_code SET status = 'provisional', verified_by = NULL, verified_at = NULL WHERE code = '7228'$q$);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.fails('G04', 'Deactivating without a reason is refused', $q$UPDATE hsn_code SET is_active = false WHERE code = '7224'$q$);
SELECT pg_temp.fails('G04', 'A code is never deleted', $q$DELETE FROM hsn_code WHERE code = '7224'$q$);

-- ---------- G05: GST rate lines — proposed by tax.edit, made usable by tax.approve (owner, 26 Oct 2026) ----------
SELECT pg_temp.ok('G05', 'Sales proposes 18% on 7228 from 1 Jul 2017', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective, created_by) VALUES (pg_temp.hsn('7228'), 18, '[2017-07-01,)', pg_temp.uid('DEMO Sales'))$q$);
SELECT pg_temp.eq('G05', 'A proposed rate is not usable, even on a verified code', gst_rate_on(pg_temp.hsn('7228'), '2025-01-01'), NULL::numeric);
SELECT pg_temp.fails('G05', 'Sales cannot add a usable rate', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) VALUES (pg_temp.hsn('7224'), 18, '[2017-07-01,)', pg_temp.uid('DEMO Sales'), now())$q$);
SELECT pg_temp.fails('G05', 'Only one proposal waits per code', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) VALUES (pg_temp.hsn('7228'), 12, '[2025-09-22,)')$q$);
SELECT pg_temp.fails('G05', 'Sales cannot make a proposal usable', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET approved_by = pg_temp.uid('DEMO Sales'), approved_at = now() WHERE hsn_id = pg_temp.hsn('7228')$q$);
SELECT pg_temp.fails('G05', 'A rate outside the fixed list (17%) is refused', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) VALUES (pg_temp.hsn('7224'), 17, '[2017-07-01,)')$q$);
SELECT pg_temp.fails('G05', 'A new line with its own end date is refused (it runs until the next change)', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) VALUES (pg_temp.hsn('7224'), 18, '[2017-07-01,2026-01-01)')$q$);
SELECT pg_temp.act('DEMO Head');
SELECT pg_temp.fails('G05', 'Approved in the name of someone else is refused', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET approved_by = pg_temp.uid('DEMO Owner'), approved_at = now() WHERE hsn_id = pg_temp.hsn('7228')$q$);
SELECT pg_temp.ok('G05', 'The Accounts head makes the 18% line usable', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET approved_by = pg_temp.uid('DEMO Head'), approved_at = now() WHERE hsn_id = pg_temp.hsn('7228')$q$);
SELECT pg_temp.eq('G05', 'gst_rate_on 1 Jan 2025: 18%', gst_rate_on(pg_temp.hsn('7228'), '2025-01-01'), 18.00);
SELECT pg_temp.fails('G05', 'Overlapping rate dates are refused (a second usable open line while the first is still running)', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) VALUES (pg_temp.hsn('7228'), 12, '[2025-01-01,)', pg_temp.uid('DEMO Head'), now())$q$);
SELECT pg_temp.fails('G05', 'A line that starts before the last usable one is refused (earlier lines never change)', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) VALUES (pg_temp.hsn('7228'), 12, '[2010-01-01,)')$q$);
SELECT pg_temp.fails('G05', 'Ending a line without a usable rate from that day is refused (no gap)', $q$UPDATE hsn_rate SET effective = daterange(lower(effective), '2026-01-01') WHERE hsn_id = pg_temp.hsn('7228')$q$);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('G05', 'Sales proposes a rate change: 12% from 22 Sep 2025', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective, created_by) VALUES (pg_temp.hsn('7228'), 12, '[2025-09-22,)', pg_temp.uid('DEMO Sales'))$q$);
SELECT pg_temp.eq('G05', 'Until it is approved, 18% still applies on 22 Sep 2025', gst_rate_on(pg_temp.hsn('7228'), '2025-09-22'), 18.00);
SELECT pg_temp.fails('G05', 'Sales cannot end the 18% line', $q$UPDATE hsn_rate SET effective = daterange(lower(effective), '2025-09-22') WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 18$q$);
SELECT pg_temp.act('DEMO Head');
SELECT pg_temp.ok('G05', 'The Accounts head approves: 18% ends and 12% starts on 22 Sep 2025',
  $q$UPDATE hsn_rate SET effective = daterange(lower(effective), '2025-09-22') WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 18;
     SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET approved_by = pg_temp.uid('DEMO Head'), approved_at = now() WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12$q$);
SELECT pg_temp.eq('G05', 'gst_rate_on the day before the change: 18%', gst_rate_on(pg_temp.hsn('7228'), '2025-09-21'), 18.00);
SELECT pg_temp.eq('G05', 'gst_rate_on the day of the change: 12%', gst_rate_on(pg_temp.hsn('7228'), '2025-09-22'), 12.00);
SELECT pg_temp.eq('G05', 'gst_rate_on before the first line: no rate', gst_rate_on(pg_temp.hsn('7228'), '2017-06-30'), NULL::numeric);
SELECT pg_temp.fails('G05', 'The rate of an old line is never edited', $q$UPDATE hsn_rate SET gst_rate = 5 WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 18$q$);
SELECT pg_temp.fails('G05', 'The end of a closed line is never moved', $q$UPDATE hsn_rate SET effective = daterange(lower(effective), '2025-10-01') WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 18$q$);
SELECT pg_temp.fails('G05', 'A usable line never goes back to proposed', $q$UPDATE hsn_rate SET approved_by = NULL, approved_at = NULL WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12$q$);
SELECT pg_temp.fails('G05', 'A rate line is never deleted', $q$DELETE FROM hsn_rate WHERE hsn_id = pg_temp.hsn('7228')$q$);

-- ---------- G05: withdrawing a wrong rate line (owner, 26 Oct 2026) ----------
SELECT pg_temp.fails('G05', 'The Accounts head cannot withdraw a rate line (Owner only)', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET withdrawn_by = pg_temp.uid('DEMO Head'), withdrawn_at = now(), withdraw_reason = 'DEMO' WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.fails('G05', 'A withdrawal needs a reason', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET withdrawn_by = pg_temp.uid('DEMO Owner'), withdrawn_at = now() WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12$q$);
SELECT pg_temp.fails('G05', 'Only the latest usable line can be withdrawn (18% has a later rate)', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET withdrawn_by = pg_temp.uid('DEMO Owner'), withdrawn_at = now(), withdraw_reason = 'DEMO' WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 18$q$);
SELECT pg_temp.fails('G05', 'Withdrawing the 12% line without the 18% line running on again is refused (no gap)', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET withdrawn_by = pg_temp.uid('DEMO Owner'), withdrawn_at = now(), withdraw_reason = 'DEMO: typed 12 for 18' WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12$q$);
CREATE TABLE erp.demo_document (id int PRIMARY KEY, rate_id bigint REFERENCES erp.hsn_rate);
INSERT INTO erp.demo_document VALUES (1, (SELECT id FROM erp.hsn_rate WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12));
SELECT pg_temp.fails('G05', 'A rate line used by a document cannot be withdrawn', $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET withdrawn_by = pg_temp.uid('DEMO Owner'), withdrawn_at = now(), withdraw_reason = 'DEMO' WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12$q$);
DROP TABLE erp.demo_document;
SELECT pg_temp.ok('G05', 'An Owner withdraws the wrong 12% line with a reason; the 18% line runs on again',
  $q$SELECT pg_temp.why('DEMO: typed 12 for 18');
     SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_rate SET withdrawn_by = pg_temp.uid('DEMO Owner'), withdrawn_at = now(), withdraw_reason = 'DEMO: typed 12 for 18' WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12;
     UPDATE hsn_rate SET effective = daterange(lower(effective), NULL) WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 18$q$);
SELECT pg_temp.eq('G05', 'After the withdrawal, 22 Sep 2025 is 18% again', gst_rate_on(pg_temp.hsn('7228'), '2025-09-22'), 18.00);
SELECT pg_temp.eq('G05', 'The withdrawn line is kept, with who, when and why', (SELECT withdraw_reason FROM hsn_rate WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12), 'DEMO: typed 12 for 18');
SELECT pg_temp.fails('G05', 'A withdrawn line is never changed', $q$UPDATE hsn_rate SET withdraw_reason = 'DEMO other' WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 12$q$);
SELECT pg_temp.ok('G05', 'The Owner adds the right change directly as usable: 12% from 1 Apr 2026',
  $q$UPDATE hsn_rate SET effective = daterange(lower(effective), '2026-04-01') WHERE hsn_id = pg_temp.hsn('7228') AND gst_rate = 18;
     INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) VALUES (pg_temp.hsn('7228'), 12, '[2026-04-01,)', pg_temp.uid('DEMO Owner'), now())$q$);
SELECT pg_temp.eq('G05', 'gst_rate_on 1 Apr 2026: 12%', gst_rate_on(pg_temp.hsn('7228'), '2026-04-01'), 12.00);
SELECT pg_temp.act('DEMO Stores');
SELECT pg_temp.fails('G05', 'Stores (no tax.edit) cannot propose a rate', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) VALUES (pg_temp.hsn('7224'), 18, '[2017-07-01,)')$q$);
SELECT pg_temp.act('DEMO Sales');

-- ---------- G06: a provisional code has no usable rate ----------
SELECT pg_temp.ok('G06', '18% entered and made usable on the provisional SAC 998540',
  $q$SELECT pg_temp.act('DEMO Head'); INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) VALUES (pg_temp.hsn('998540'), 18, '[2017-07-01,)', pg_temp.uid('DEMO Head'), now()); SELECT pg_temp.act('DEMO Sales')$q$);
SELECT pg_temp.eq('G06', 'A provisional code gives no rate (posting is refused)', gst_rate_on(pg_temp.hsn('998540'), '2026-10-25'), NULL::numeric);
SELECT pg_temp.ok('G04', 'Deactivated with a reason', $q$SELECT pg_temp.why('DEMO: duplicate'); UPDATE hsn_code SET is_active = false, status_reason = 'DEMO: duplicate' WHERE code = '7224'$q$);
SELECT pg_temp.fails('G04', 'A deactivated code gets no new rate', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) VALUES (pg_temp.hsn('7224'), 18, '[2017-07-01,)')$q$);

-- ---------- P14 / TL06: Tally stock items ----------
SELECT pg_temp.fails('P14', 'A stock item with a provisional HSN is refused', $q$INSERT INTO hsn_code (code, kind, description) VALUES ('7225', 'HSN', 'DEMO Flat-rolled alloy steel');
  INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) VALUES (1, 'DEMO HSN 7225', pg_temp.hsn('7225'), 'kg')$q$);
SELECT pg_temp.fails('P14', 'A stock item with a SAC code is refused', $q$INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) VALUES (1, 'DEMO Freight item', pg_temp.hsn('996511'), 'kg')$q$);
SELECT pg_temp.fails('P14', 'A stock item with a deactivated HSN is refused', $q$INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) VALUES (1, 'DEMO Old item', pg_temp.hsn('7224'), 'kg')$q$);
SELECT pg_temp.fails('P14', 'A unit outside kg, pcs, nos, mtr, set is refused', $q$INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) VALUES (1, 'DEMO Bars', pg_temp.hsn('7228'), 'ton')$q$);
SELECT pg_temp.ok('TL06', 'Sales adds the stock item "DEMO Alloy Steel Bars 7228" (kg) with a verified HSN', $q$INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) VALUES (1, 'DEMO Alloy Steel Bars 7228', pg_temp.hsn('7228'), 'kg')$q$);
SELECT pg_temp.fails('P14', 'The same stock item name twice is refused (any case)', $q$INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) VALUES (1, 'demo alloy steel bars 7228', pg_temp.hsn('7228'), 'kg')$q$);
SELECT pg_temp.act('DEMO Stores');
SELECT pg_temp.fails('P14', 'Stores (no tax.edit) cannot add a stock item', $q$INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) VALUES (1, 'DEMO Stores item', pg_temp.hsn('7228'), 'kg')$q$);
SELECT pg_temp.act('DEMO Sales');

-- ---------- G08 / G10 / G11 / F01: charges ----------
SELECT pg_temp.fails('G08', 'A charge with a provisional SAC is refused', $q$INSERT INTO charge (code, name, sac_id, applies_to) VALUES ('PKG', 'DEMO Packing', pg_temp.hsn('998540'), 'both')$q$);
SELECT pg_temp.fails('G08', 'A charge with an HSN (goods) code is refused', $q$INSERT INTO charge (code, name, sac_id, applies_to) VALUES ('PKG', 'DEMO Packing', pg_temp.hsn('7228'), 'both')$q$);
SELECT pg_temp.fails('G08', 'A charge code in lower case or with spaces is refused', $q$INSERT INTO charge (code, name, sac_id, applies_to) VALUES ('frt in', 'DEMO Freight', pg_temp.hsn('996511'), 'purchase')$q$);
SELECT pg_temp.ok('G08', 'Sales adds the charge FRT "DEMO Freight inward" (SAC 996511, purchase, reverse charge)',
  $q$INSERT INTO charge (code, name, sac_id, applies_to, reverse_charge, purchase_ledger_id) VALUES ('FRT', 'DEMO Freight inward', pg_temp.hsn('996511'), 'purchase', true, pg_temp.led('DEMO Freight Inward'))$q$);
SELECT pg_temp.fails('G08', 'The same charge name twice is refused (any case)', $q$INSERT INTO charge (code, name, sac_id, applies_to) VALUES ('FRT2', 'demo freight INWARD', pg_temp.hsn('996511'), 'purchase')$q$);
SELECT pg_temp.fails('G08', 'A new charge cannot be saved as already confirmed', $q$INSERT INTO charge (code, name, sac_id, applies_to, confirmed_by, confirmed_at, ca_note, ca_date) VALUES ('FRT3', 'DEMO Freight 3', pg_temp.hsn('996511'), 'purchase', pg_temp.uid('DEMO Sales'), now(), 'x', current_date)$q$);
SELECT pg_temp.fails('TL04', 'A customer''s ledger cannot be a charge''s ledger', $q$UPDATE charge SET purchase_ledger_id = pg_temp.led('DEMO Party Dies') WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G08', 'A sales ledger on a purchase-only charge is refused', $q$UPDATE charge SET sales_ledger_id = pg_temp.led('DEMO Spare') WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G08', 'Sales cannot record the CA''s confirmation (Owner only)', $q$SELECT pg_temp.seen_all('charge'); UPDATE charge SET confirmed_by = pg_temp.uid('DEMO Sales'), confirmed_at = now(), ca_note = 'DEMO CA', ca_date = current_date WHERE code = 'FRT'$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.fails('G08', 'The CA''s confirmation needs the CA''s name or note', $q$SELECT pg_temp.seen_all('charge'); UPDATE charge SET confirmed_by = pg_temp.uid('DEMO Owner'), confirmed_at = now(), ca_date = current_date WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G08', 'The CA''s date cannot be in the future', $q$SELECT pg_temp.seen_all('charge'); UPDATE charge SET confirmed_by = pg_temp.uid('DEMO Owner'), confirmed_at = now(), ca_note = 'DEMO CA', ca_date = current_date + 1 WHERE code = 'FRT'$q$);
SELECT pg_temp.ok('G08', 'An Owner records the CA''s confirmation with the CA''s note and date',
  $q$SELECT pg_temp.seen_all('charge'); UPDATE charge SET confirmed_by = pg_temp.uid('DEMO Owner'), confirmed_at = now(), ca_note = 'DEMO CA R. Mehta, mail of 20 Oct', ca_date = current_date - 5 WHERE code = 'FRT'$q$);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.fails('G10', 'Confirmed: the reverse-charge tick is locked', $q$UPDATE charge SET reverse_charge = false WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G11', 'Confirmed: "GST not claimable" is locked', $q$UPDATE charge SET itc_blocked = true WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G08', 'Confirmed: the SAC is locked (even to another verified SAC)', $q$SELECT pg_temp.act('DEMO Head'); SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_code SET status = 'verified', verified_by = pg_temp.uid('DEMO Head'), verified_at = now() WHERE code = '998540'; SELECT pg_temp.act('DEMO Sales');
  UPDATE charge SET sac_id = pg_temp.hsn('998540') WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G08', 'Confirmed: the use (purchase / sales / both) is locked', $q$UPDATE charge SET applies_to = 'both' WHERE code = 'FRT'$q$);
SELECT pg_temp.ok('F01', 'Confirmed: "add to landed cost" and the name stay editable (not a tax setting)', $q$UPDATE charge SET add_to_landed_cost = false, name = 'DEMO Freight inward (road)' WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G08', 'Sales cannot reopen a confirmed charge', $q$SELECT pg_temp.why('DEMO'); SELECT pg_temp.seen_all('charge'); UPDATE charge SET confirmed_by = NULL, confirmed_at = NULL, ca_note = NULL, ca_date = NULL WHERE code = 'FRT'$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.fails('G08', 'Even an Owner cannot change a locked field without reopening', $q$UPDATE charge SET itc_blocked = true WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G08', 'An Owner reopens only with a reason', $q$SELECT pg_temp.why(''); SELECT pg_temp.seen_all('charge'); UPDATE charge SET confirmed_by = NULL, confirmed_at = NULL, ca_note = NULL, ca_date = NULL WHERE code = 'FRT'$q$);
SELECT pg_temp.ok('G08', 'An Owner reopens with a reason; the charge can then be changed',
  $q$SELECT pg_temp.why('DEMO: CA revised the SAC'); SELECT pg_temp.seen_all('charge'); UPDATE charge SET confirmed_by = NULL, confirmed_at = NULL, ca_note = NULL, ca_date = NULL WHERE code = 'FRT';
     SELECT pg_temp.why(''); UPDATE charge SET reverse_charge = false WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('G08', 'A charge is never deleted', $q$DELETE FROM charge WHERE code = 'FRT'$q$);

-- ---------- G12 / G09: GST ledger mapping ----------
SELECT pg_temp.act('DEMO Stores');
SELECT pg_temp.fails('G12', 'Stores (no tax.edit) cannot pick a GST ledger', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'CGST_INPUT', pg_temp.led('DEMO Input CGST'))$q$);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('G12', 'Sales (tax.edit) picks the ledger for CGST input and CGST output',
  $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'CGST_INPUT', pg_temp.led('DEMO Input CGST')), (1, 'CGST_OUTPUT', pg_temp.led('DEMO Output CGST'))$q$);
SELECT pg_temp.fails('G12', 'Input and output never share a ledger (SGST output on the CGST input ledger)', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'SGST_OUTPUT', pg_temp.led('DEMO Input CGST'))$q$);
SELECT pg_temp.ok('G12', 'Reverse-charge CGST payable gets its own ledger', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'RCM_CGST', pg_temp.led('DEMO RCM CGST'))$q$);
SELECT pg_temp.fails('G12', 'Reverse-charge GST never shares a ledger with output GST (owner, 26 Oct 2026)', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'RCM_SGST', pg_temp.led('DEMO Output CGST'))$q$);
SELECT pg_temp.fails('G12', 'Output GST never takes the reverse-charge ledger', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'IGST_OUTPUT', pg_temp.led('DEMO RCM CGST'))$q$);
SELECT pg_temp.fails('G12', 'Reverse-charge GST never shares a ledger with input GST', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'RCM_IGST', pg_temp.led('DEMO Input CGST'))$q$);
SELECT pg_temp.fails('G12', 'A customer''s ledger cannot be a GST head (TL04)', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'IGST_INPUT', pg_temp.led('DEMO Party Dies'))$q$);
SELECT pg_temp.fails('G12', 'The same head twice is refused', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'CGST_INPUT', pg_temp.led('DEMO Spare'))$q$);
SELECT pg_temp.fails('G12', 'Round-off is not a GST head (it is in Company settings)', $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'ROUND_OFF', pg_temp.led('DEMO Spare'))$q$);
SELECT pg_temp.fails('G12', 'A rate-wise line only for a GST head and a rate from the list', $q$INSERT INTO tax_ledger_map (company_id, tax_head, gst_rate, ledger_id) VALUES (1, 'TDS_PAYABLE', 18, pg_temp.led('DEMO Spare'))$q$);
SELECT pg_temp.fails('G12', 'Posting is refused while CGST input is not confirmed', $q$SELECT erp.tax_ledger_for(1::smallint, 'CGST_INPUT')$q$);
SELECT pg_temp.fails('G12', 'Sales cannot confirm a GST ledger (tax.approve)', $q$SELECT pg_temp.seen_all('gst_ledger'); UPDATE tax_ledger_map SET confirmed_by = pg_temp.uid('DEMO Sales'), confirmed_at = now() WHERE tax_head = 'CGST_INPUT'$q$);
SELECT pg_temp.act('DEMO Head');
SELECT pg_temp.fails('G12', 'Confirmed in the name of someone else is refused', $q$SELECT pg_temp.seen_all('gst_ledger'); UPDATE tax_ledger_map SET confirmed_by = pg_temp.uid('DEMO Owner'), confirmed_at = now() WHERE tax_head = 'CGST_INPUT'$q$);
SELECT pg_temp.ok('G12', 'The Accounts head confirms CGST input', $q$SELECT pg_temp.seen_all('gst_ledger'); UPDATE tax_ledger_map SET confirmed_by = pg_temp.uid('DEMO Head'), confirmed_at = now() WHERE tax_head = 'CGST_INPUT'$q$);
SELECT pg_temp.eq('G12', 'Posting then gets the confirmed ledger', erp.tax_ledger_for(1::smallint, 'CGST_INPUT'), pg_temp.led('DEMO Input CGST'));
SELECT pg_temp.fails('G12', 'Another ledger picked while it stays confirmed is refused', $q$UPDATE tax_ledger_map SET ledger_id = pg_temp.led('DEMO Spare') WHERE tax_head = 'CGST_INPUT'$q$);
SELECT pg_temp.fails('G12', 'A confirmed head is not just "unconfirmed"', $q$UPDATE tax_ledger_map SET confirmed_by = NULL, confirmed_at = NULL WHERE tax_head = 'CGST_INPUT'$q$);
SELECT pg_temp.fails('TL04', 'A GST head''s ledger cannot be linked to a customer', $q$INSERT INTO customer_ledger (company_id, customer_id, customer_site_id, ledger_id) SELECT 1, s.customer_id, s.id, pg_temp.led('DEMO Output CGST') FROM customer_site s WHERE s.plant_name = 'DEMO Party Dies'$q$);
SELECT pg_temp.fails('G12', 'A mapping is never deleted', $q$DELETE FROM tax_ledger_map WHERE tax_head = 'CGST_OUTPUT'$q$);
SELECT pg_temp.ok('G09', 'Freight inward is mapped to its purchase ledger and confirmed',
  $q$INSERT INTO tax_ledger_map (company_id, tax_head, ledger_id) VALUES (1, 'FREIGHT_INWARD', pg_temp.led('DEMO Freight Inward'));
     SELECT pg_temp.seen_all('gst_ledger'); UPDATE tax_ledger_map SET confirmed_by = pg_temp.uid('DEMO Head'), confirmed_at = now() WHERE tax_head = 'FREIGHT_INWARD'$q$);
SELECT pg_temp.ok('G12', 'A new ledger picked for CGST input clears its confirmation; posting is refused again',
  $q$UPDATE tax_ledger_map SET ledger_id = pg_temp.led('DEMO Spare'), confirmed_by = NULL, confirmed_at = NULL WHERE tax_head = 'CGST_INPUT'$q$);
SELECT pg_temp.fails('G12', '… posting refused until confirmed again', $q$SELECT erp.tax_ledger_for(1::smallint, 'CGST_INPUT')$q$);
SELECT pg_temp.eq('G12', 'The heads still waiting: every head except Freight inward (round-off is set)',
  (SELECT string_agg(tax_head || coalesce(':' || gst_rate, ''), ',' ORDER BY tax_head) FROM tax_heads_unconfirmed(1::smallint)),
  'CGST_INPUT,CGST_OUTPUT,IGST_INPUT,IGST_OUTPUT,RCM_CGST,RCM_IGST,RCM_SGST,SGST_INPUT,SGST_OUTPUT,TCS_PAYABLE,TDS_PAYABLE');
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('G12', 'An Owner switches to rate-wise GST ledgers', $q$UPDATE company SET gst_ledgers_rate_wise = true WHERE id = 1$q$);
SELECT pg_temp.eq('G12', 'Rate-wise: each GST head is needed for each rate in force (12% on 7228; 18% on the provisional 998540)',
  (SELECT string_agg(tax_head || ':' || gst_rate, ',' ORDER BY tax_head, gst_rate) FROM tax_heads_unconfirmed(1::smallint) WHERE tax_head = 'CGST_INPUT'), 'CGST_INPUT:12.00,CGST_INPUT:18.00');
SELECT pg_temp.fails('G12', 'Rate-wise: posting CGST input at 12% is refused while that line is not confirmed', $q$SELECT erp.tax_ledger_for(1::smallint, 'CGST_INPUT', 12)$q$);

-- ---------- TL05: import batches and undo ----------
SELECT pg_temp.act('');
INSERT INTO import_batch (kind, source, file_name, rows_in_file, imported, already_existed, problems, created_by)
VALUES ('tally_ledger', 'tally_xml', 'DEMO-ledgers.xml', 1, 1, 0, 0, pg_temp.uid('DEMO Head')),
       ('hsn', 'excel', 'DEMO-hsn.xlsx', 1, 1, 0, 0, pg_temp.uid('DEMO Head'));
INSERT INTO tally_ledger (company_id, name, tally_group, import_batch_id) VALUES (1, 'DEMO Imported Sales 18%', 'Sales Accounts', (SELECT id FROM import_batch WHERE file_name = 'DEMO-ledgers.xml'));
INSERT INTO hsn_code (code, kind, description, import_batch_id) VALUES ('7219', 'HSN', 'DEMO Flat-rolled stainless steel', (SELECT id FROM import_batch WHERE file_name = 'DEMO-hsn.xlsx'));
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, import_batch_id, approved_by, approved_at) VALUES (pg_temp.hsn('7219'), 18, '[2017-07-01,)', (SELECT id FROM import_batch WHERE file_name = 'DEMO-hsn.xlsx'), pg_temp.uid('DEMO Head'), now());
SELECT pg_temp.eq('TL05', 'An imported ledger list can be undone while unused', import_batch_in_use((SELECT id FROM import_batch WHERE file_name = 'DEMO-ledgers.xml')), NULL::text);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('TL05', 'An Owner undoes the ledger import: the ledger is removed',
  $q$SELECT pg_temp.seen_all('import_batch'); SELECT erp.undo_import_batch((SELECT id FROM import_batch WHERE file_name = 'DEMO-ledgers.xml'), pg_temp.uid('DEMO Owner'), 'DEMO: wrong company file')$q$);
SELECT pg_temp.eq('TL05', '… and it is gone', (SELECT count(*) FROM tally_ledger WHERE name = 'DEMO Imported Sales 18%'), 0::bigint);
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('G04', 'A rate proposed by hand for the imported 7219', $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) VALUES (pg_temp.hsn('7219'), 12, '[2026-01-01,)')$q$);
SELECT pg_temp.eq('G04', 'An HSN import whose code got a rate by hand cannot be undone',
  import_batch_in_use((SELECT id FROM import_batch WHERE file_name = 'DEMO-hsn.xlsx')), 'a GST rate was added to 7219 after the import');

-- ---------- demo lock ----------
SELECT pg_temp.eq('Demo data', 'The demo lock also finds DEMO HSN codes, charges, Tally ledgers and stock items',
  (SELECT count(DISTINCT kind) FROM demo_rows() WHERE kind IN ('HSN/SAC code', 'charge', 'Tally ledger', 'Tally stock item')), 4::bigint);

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
