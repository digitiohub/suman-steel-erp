-- Tests for db/schema/011_owner_answers_overseas.sql (owner's answers of 25 Oct 2026) — every test names the rule it proves.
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

-- ---------- fixtures (demo) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO Owner'), ('DEMO Accounts Head'), ('DEMO Sales');
INSERT INTO app_user (full_name, is_active, disabled_reason) VALUES ('DEMO Former Sales', false, 'DEMO: left');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO Owner' THEN 'owner' WHEN 'DEMO Accounts Head' THEN 'accounts_head' ELSE 'sales' END
 WHERE u.full_name LIKE 'DEMO %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.t(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT erp.list_entry_id('vendor_type', n) $$;

CREATE FUNCTION pg_temp.new_customer(n text, g text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE cid bigint; sid bigint;
BEGIN
  INSERT INTO erp.customer (legal_name, gstin, pan, state_code) VALUES (n, g, substr(g, 3, 10), left(g, 2)) RETURNING id INTO cid;
  INSERT INTO erp.customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) VALUES (cid, 1, n, 'credit', 30) RETURNING id INTO sid;
  INSERT INTO erp.address (customer_site_id, kind, is_default, line1, city, state_code, pincode) VALUES (sid, 'billing', true, 'Plot 1', 'Pune', left(g, 2), '411026');
  RETURN cid;
END $$;

-- An overseas customer with one plant and a billing address in its country's city.
CREATE FUNCTION pg_temp.overseas_customer(n text, country char(2), city text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE cid bigint; sid bigint;
BEGIN
  INSERT INTO erp.customer (legal_name, is_overseas, state_code, country_code) VALUES (n, true, '96', country) RETURNING id INTO cid;
  INSERT INTO erp.customer_site (customer_id, site_no, plant_name, credit_basis) VALUES (cid, 1, n || ' — ' || city, 'advance') RETURNING id INTO sid;
  INSERT INTO erp.address (customer_site_id, kind, is_default, line1, city, state_code, country_code) VALUES (sid, 'billing', true, 'Unit 1', city, '96', country);
  RETURN cid;
END $$;
SELECT pg_temp.act('DEMO Sales');

-- ---------- 2A2-TWIN: the country is part of the same overseas party (review fix) ----------
SELECT pg_temp.overseas_customer('DEMO London Tools Ltd', 'GB', 'London');
SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
SELECT pg_temp.ok('2A2-TWIN', 'The same name in London (Canada) is another party than in London (UK)',
  $q$SELECT pg_temp.overseas_customer('DEMO London Tools Ltd', 'CA', 'London')$q$);
SELECT pg_temp.fails('2A2-TWIN', 'The same name in the same country and city is the same party (refused)',
  $q$SELECT pg_temp.overseas_customer('DEMO London Tools Ltd', 'GB', 'London')$q$);
SELECT pg_temp.ok('2A2-TWIN', 'Two overseas vendors of one name without an address, in two countries, are two parties',
  $q$INSERT INTO vendor (legal_name, type_ids, is_overseas, state_code, country_code) VALUES
       ('DEMO Overseas Mills', ARRAY[pg_temp.t('Supplier')], true, '96', 'DE'), ('DEMO Overseas Mills', ARRAY[pg_temp.t('Supplier')], true, '96', 'SE')$q$);
SELECT pg_temp.fails('2A2-TWIN', 'The same overseas vendor twice in one country, without an address, is refused',
  $q$INSERT INTO vendor (legal_name, type_ids, is_overseas, state_code, country_code) VALUES ('DEMO Overseas Mills', ARRAY[pg_temp.t('Supplier')], true, '96', 'DE')$q$);

-- ---------- 2A2-OVENDOR: overseas (import) vendors ----------
SELECT pg_temp.ok('2A2-OVENDOR', 'An overseas vendor: no GSTIN, no PAN, a country, state 96, an address abroad with a postal code',
  $q$WITH v AS (INSERT INTO vendor (legal_name, type_ids, is_overseas, state_code, country_code) VALUES ('DEMO Uddeholm Steel AB', ARRAY[pg_temp.t('Supplier')], true, '96', 'SE') RETURNING id)
     INSERT INTO address (vendor_id, kind, is_default, line1, city, state_code, country_code, postal_code) SELECT id, 'billing', true, 'Industrivägen 1', 'Hagfors', '96', 'SE', '683 85' FROM v$q$);
SELECT pg_temp.fails('2A2-OVENDOR', 'An overseas vendor with a PAN is refused',
  $q$INSERT INTO vendor (legal_name, type_ids, is_overseas, pan, state_code, country_code) VALUES ('X', ARRAY[pg_temp.t('Supplier')], true, 'AAXCO7101A', '96', 'SE')$q$);
SELECT pg_temp.fails('2A2-OVENDOR', 'An overseas vendor with a GSTIN is refused',
  format($q$INSERT INTO vendor (legal_name, type_ids, is_overseas, gstin, pan, state_code, country_code) VALUES ('X', ARRAY[pg_temp.t('Supplier')], true, %L, 'AAXCO7102A', '27', 'SE')$q$, pg_temp.mk_gstin('27AAXCO7102A1Z')));
SELECT pg_temp.fails('2A2-OVENDOR', 'An overseas vendor needs a country, and not India',
  $q$INSERT INTO vendor (legal_name, type_ids, is_overseas, state_code, country_code) VALUES ('X', ARRAY[pg_temp.t('Supplier')], true, '96', 'IN')$q$);
SELECT pg_temp.fails('2A2-OVENDOR', 'An overseas vendor is not also unregistered',
  $q$INSERT INTO vendor (legal_name, type_ids, is_overseas, is_unregistered, state_code, country_code) VALUES ('X', ARRAY[pg_temp.t('Supplier')], true, true, '96', 'SE')$q$);
SELECT pg_temp.fails('2A2-OVENDOR', 'An overseas vendor''s address in India is refused',
  $q$INSERT INTO address (vendor_id, kind, line1, city, state_code, pincode) SELECT id, 'billing', 'Gala 1', 'Mumbai', '27', '400001' FROM vendor WHERE legal_name = 'DEMO Uddeholm Steel AB'$q$);
SELECT pg_temp.fails('2A2-OVENDOR', 'An Indian vendor''s address abroad is refused',
  format($q$WITH v AS (INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('DEMO Home Mills', ARRAY[pg_temp.t('Supplier')], %L, 'AAHCM7103A', '27') RETURNING id)
            INSERT INTO address (vendor_id, kind, line1, city, state_code, country_code) SELECT id, 'billing', 'X', 'Hagfors', '96', 'SE' FROM v$q$, pg_temp.mk_gstin('27AAHCM7103A1Z')));
SELECT pg_temp.fails('2A2-OVENDOR', 'The country of an overseas vendor is not changed',
  $q$UPDATE vendor SET country_code = 'FI' WHERE legal_name = 'DEMO Uddeholm Steel AB'$q$);

-- ---------- 2A2-CONSIGNEE: an overseas customer's delivery address in India ----------
SELECT pg_temp.ok('2A2-CONSIGNEE', 'An overseas customer''s delivery address may be in India (Indian state and 6-digit PIN)',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, pincode)
     SELECT s.id, 'delivery', 'DEMO Forwarders, Gala 4, JNPT Road', 'Navi Mumbai', '27', '400707' FROM customer_site s JOIN customer c ON c.id = s.customer_id
      WHERE c.legal_name = 'DEMO London Tools Ltd' AND c.country_code = 'GB'$q$);
SELECT pg_temp.fails('2A2-CONSIGNEE', 'Its billing address in India is refused',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, pincode)
     SELECT s.id, 'billing', 'Gala 5', 'Mumbai', '27', '400001' FROM customer_site s JOIN customer c ON c.id = s.customer_id
      WHERE c.legal_name = 'DEMO London Tools Ltd' AND c.country_code = 'GB'$q$);
SELECT pg_temp.fails('2A2-CONSIGNEE', 'A consignee address in India still needs its PIN and an Indian state',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code)
     SELECT s.id, 'delivery', 'Gala 6', 'Mumbai', '96' FROM customer_site s JOIN customer c ON c.id = s.customer_id
      WHERE c.legal_name = 'DEMO London Tools Ltd' AND c.country_code = 'GB'$q$);
SELECT pg_temp.fails('2A2-CONSIGNEE', 'A billing address cannot be turned into a delivery address in India later (the kind is checked too)',
  $q$UPDATE address SET kind = 'billing' WHERE pincode = '400707'$q$);

-- ---------- 2A2-PHONE: international numbers for overseas contacts ----------
SELECT pg_temp.ok('2A2-PHONE', 'An overseas customer''s contact has an international mobile and WhatsApp (E.164)',
  $q$INSERT INTO contact (customer_site_id, name, mobile, whatsapp)
     SELECT s.id, 'DEMO London Buyer', '+447700900123', '+447700900124' FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO London Tools Ltd' AND c.country_code = 'GB'$q$);
SELECT pg_temp.ok('2A2-PHONE', 'An overseas vendor''s contact too, and an Indian 10-digit number stays allowed there',
  $q$INSERT INTO contact (vendor_id, name, mobile, whatsapp) SELECT id, 'DEMO Hagfors Desk', '+46701234567', '9000000001' FROM vendor WHERE legal_name = 'DEMO Uddeholm Steel AB'$q$);
SELECT pg_temp.fails('2A2-PHONE', 'An Indian customer''s contact keeps the 10-digit rule: an international number is refused',
  $q$INSERT INTO contact (customer_site_id, name, mobile) SELECT s.id, 'DEMO X', '+971501234567' FROM customer_site s WHERE s.customer_id = pg_temp.new_customer('DEMO Phone Dies', pg_temp.mk_gstin('27AAPCD7105A1Z'))$q$);
SELECT pg_temp.fails('2A2-PHONE', 'An Indian vendor''s contact keeps the 10-digit rule too (WhatsApp as well)',
  format($q$WITH v AS (INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('DEMO Phone Mills', ARRAY[pg_temp.t('Supplier')], %L, 'AAPCM7106A', '27') RETURNING id)
            INSERT INTO contact (vendor_id, name, mobile, whatsapp) SELECT id, 'DEMO X', '9000000001', '+971501234567' FROM v$q$, pg_temp.mk_gstin('27AAPCM7106A1Z')));
SELECT pg_temp.fails('2A2-PHONE', 'A number without + and not 10 digits is refused',
  $q$INSERT INTO contact (vendor_id, name, mobile) SELECT id, 'DEMO X', '971501234567' FROM vendor WHERE legal_name = 'DEMO Uddeholm Steel AB'$q$);
SELECT pg_temp.fails('2A2-PHONE', 'An international number has at most 15 digits',
  $q$INSERT INTO contact (vendor_id, name, mobile) SELECT id, 'DEMO X', '+1234567890123456' FROM vendor WHERE legal_name = 'DEMO Uddeholm Steel AB'$q$);

-- ---------- 2A2-VEHTYPE: vehicle types from the list ----------
SELECT pg_temp.eq('2A2-VEHTYPE', 'The vehicle types are seeded as the owner gave them',
  (SELECT string_agg(name, ', ' ORDER BY sort_order) FROM list_entry WHERE list = 'vehicle_type'), '407 tempo, Tata Ace, Pickup, Truck, Trailer, Container');
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('DEMO VT Roadways', ARRAY[pg_temp.t('Transporter')], pg_temp.mk_gstin('27AAVFR7104A1Z'), 'AAVFR7104A', '27');
SELECT pg_temp.ok('2A2-VEHTYPE', 'A vehicle takes its type from the list',
  $q$INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, 'MH04TA1234', list_entry_id('vehicle_type', 'Tata Ace') FROM vendor WHERE legal_name = 'DEMO VT Roadways'$q$);
SELECT pg_temp.fails('2A2-VEHTYPE', 'A type from another list is refused',
  $q$INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, 'MH04TA1235', list_entry_id('vendor_type', 'Supplier') FROM vendor WHERE legal_name = 'DEMO VT Roadways'$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('2A2-VEHTYPE', 'An Owner deactivates a vehicle type; the vehicle that has it keeps it',
  $q$UPDATE list_entry SET is_active = false, status_reason = 'DEMO: test' WHERE list = 'vehicle_type' AND name = 'Tata Ace'$q$);
SELECT pg_temp.fails('2A2-VEHTYPE', 'A deactivated vehicle type is not given to a new vehicle',
  $q$INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, 'MH04TA1236', list_entry_id('vehicle_type', 'Tata Ace') FROM vendor WHERE legal_name = 'DEMO VT Roadways'$q$);
SELECT pg_temp.eq('2A2-VEHTYPE', 'The typed column is gone: every vehicle points to the list',
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'vendor_vehicle' AND column_name = 'vehicle_type'), 0::bigint);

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
