-- Tests for db/schema/009_unregistered_twin_guard.sql (review, 24 Oct 2026) — every test names the rule it proves.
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
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO Owner' THEN 'owner' WHEN 'DEMO Accounts Head' THEN 'accounts_head' ELSE 'sales' END
 WHERE u.full_name LIKE 'DEMO %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
-- Act as a person, as the server does with withActor().
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;


CREATE FUNCTION pg_temp.unreg_customer(n text, city text, pin text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE cid bigint; sid bigint;
BEGIN
  INSERT INTO erp.customer (legal_name, is_unregistered, state_code) VALUES (n, true, '27') RETURNING id INTO cid;
  INSERT INTO erp.customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) VALUES (cid, 1, n || ' — ' || city, 'credit', 30) RETURNING id INTO sid;
  INSERT INTO erp.address (customer_site_id, kind, is_default, line1, city, state_code, pincode) VALUES (sid, 'billing', true, 'Plot 1', city, '27', pin);
  RETURN cid;
END $$;
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.unreg_customer('DEMO Twin One', 'Pune', '411026');
SELECT pg_temp.unreg_customer('DEMO Twin Two', 'Pune', '411026');
SELECT pg_temp.unreg_customer('DEMO Twin One', 'Mumbai', '400002');
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('DEMO Twin Works', ARRAY[list_entry_id('vendor_type','Machining & Grinding')], true, '27'), ('DEMO Other Twin Works', ARRAY[list_entry_id('vendor_type','Machining & Grinding')], true, '27');
INSERT INTO address (vendor_id, kind, is_default, line1, city, state_code, pincode)
SELECT id, 'billing', true, 'Shed 1', 'Nashik', '27', '422010' FROM vendor WHERE legal_name IN ('DEMO Twin Works', 'DEMO Other Twin Works');
SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;

SELECT pg_temp.fails('C04', 'An unregistered customer cannot be renamed to the name of another in the same city (database)',
  $q$UPDATE customer SET legal_name = 'DEMO Twin One Pvt Ltd' WHERE legal_name = 'DEMO Twin Two'$q$);
SELECT pg_temp.ok('C04', 'Renaming it to a name nobody else has in that city is allowed',
  $q$UPDATE customer SET legal_name = 'DEMO Twin Three' WHERE legal_name = 'DEMO Twin Two'$q$);
SELECT pg_temp.fails('C04', 'An address in the city of a same-named unregistered customer is refused (database)',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, pincode)
     SELECT s.id, 'delivery', 'Gate 2', 'Pune', '27', '411099' FROM customer_site s JOIN customer c ON c.id = s.customer_id
      JOIN address a ON a.customer_site_id = s.id WHERE c.legal_name = 'DEMO Twin One' AND a.city = 'Mumbai'$q$);
SELECT pg_temp.ok('C04', 'An address in another city and PIN is allowed',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, pincode)
     SELECT s.id, 'delivery', 'Gate 3', 'Thane', '27', '400601' FROM customer_site s JOIN customer c ON c.id = s.customer_id
      JOIN address a ON a.customer_site_id = s.id WHERE c.legal_name = 'DEMO Twin One' AND a.city = 'Mumbai'$q$);
SELECT pg_temp.fails('C04', 'A new unregistered customer with the same name, state and PIN is refused (database)',
  $q$SELECT pg_temp.unreg_customer('demo twin one', 'Pimpri', '411026')$q$);
SELECT pg_temp.fails('V04', 'An unregistered vendor cannot be renamed to the name of another in the same city (database)',
  $q$UPDATE vendor SET legal_name = 'DEMO Twin Works' WHERE legal_name = 'DEMO Other Twin Works'$q$);
SELECT pg_temp.ok('C04', 'A registered customer may share the name and city: the GSTIN decides',
  $q$WITH c AS (INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('DEMO Twin One', pg_temp.mk_gstin('27AAACW9001W1Z'), 'AAACW9001W', '27') RETURNING id),
          s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) SELECT id, 1, 'DEMO Twin One — Registered', 'credit', 30 FROM c RETURNING id)
     INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'Plot 9', 'Pune', '27', '411026' FROM s$q$);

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
