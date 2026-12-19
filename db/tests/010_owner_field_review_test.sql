-- Tests for db/schema/010_owner_field_review.sql (owner's review of 25 Oct 2026) — every test names the rule it proves.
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

-- ---------- 2A2-LIST: editable lists ----------
SELECT pg_temp.eq('2A2-LIST', 'The seeded lists: 7 customer categories, 7 designations, 6 vendor types (and, since 011, 6 vehicle types; since 024, 8 enquiry sources and 5 lost reasons)',
  (SELECT string_agg(list || ':' || n, ' ' ORDER BY list) FROM (SELECT list, count(*) AS n FROM list_entry GROUP BY list) x),
  'contact_designation:7 customer_category:7 enquiry_source:8 lost_reason:5 steel_condition:4 vehicle_type:6 vendor_type:6');
SELECT pg_temp.eq('2A2-LIST', 'Each vendor type says where it may be used (Supplier: material purchase; Transporter: freight; Office supplies: expense)',
  (SELECT string_agg(name || '=' || array_to_string(uses, ','), ' ' ORDER BY sort_order) FROM list_entry WHERE list = 'vendor_type'),
  'Supplier=material_purchase Machining & Grinding=job_work Transporter=freight Broker=broker Office supplies=expense Maintenance=expense');
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.fails('2A2-LIST', 'Sales cannot add a list entry (master.list.manage)',
  $q$INSERT INTO list_entry (list, name) VALUES ('customer_category', 'DEMO Pumps')$q$);
SELECT pg_temp.act('DEMO Accounts Head');
SELECT pg_temp.ok('2A2-LIST', 'The Accounts head adds a customer category',
  $q$INSERT INTO list_entry (list, name) VALUES ('customer_category', 'DEMO Pumps')$q$);
SELECT pg_temp.fails('2A2-LIST', 'The same name again in the same list is refused, whatever the case',
  $q$INSERT INTO list_entry (list, name) VALUES ('customer_category', 'demo pumps')$q$);
SELECT pg_temp.ok('2A2-LIST', 'The same name in another list is allowed',
  $q$INSERT INTO list_entry (list, name) VALUES ('contact_designation', 'DEMO Pumps')$q$);
SELECT pg_temp.fails('2A2-LIST', 'A vendor type needs at least one use',
  $q$INSERT INTO list_entry (list, name) VALUES ('vendor_type', 'DEMO Painter')$q$);
SELECT pg_temp.fails('2A2-LIST', 'An unknown use is refused',
  $q$INSERT INTO list_entry (list, name, uses) VALUES ('vendor_type', 'DEMO Painter', '{painting}')$q$);
SELECT pg_temp.fails('2A2-LIST', 'A customer category has no uses',
  $q$INSERT INTO list_entry (list, name, uses) VALUES ('customer_category', 'DEMO Odd', '{freight}')$q$);
SELECT pg_temp.fails('2A2-LIST', 'Deactivating needs a reason',
  $q$UPDATE list_entry SET is_active = false WHERE name = 'DEMO Pumps' AND list = 'customer_category'$q$);
SELECT pg_temp.ok('2A2-LIST', 'Rename and deactivate with a reason',
  $q$UPDATE list_entry SET name = 'DEMO Pump makers' WHERE name = 'DEMO Pumps' AND list = 'customer_category';
     UPDATE list_entry SET is_active = false, status_reason = 'DEMO: merged' WHERE name = 'DEMO Pump makers'$q$);
SELECT pg_temp.fails('2A2-LIST', 'An entry is never deleted',
  $q$DELETE FROM list_entry WHERE name = 'DEMO Pump makers'$q$);
SELECT pg_temp.fails('2A2-LIST', 'An entry never moves to another list',
  $q$UPDATE list_entry SET list = 'contact_designation' WHERE name = 'Trader'$q$);
SELECT pg_temp.ok('2A2-LIST', 'The Transporter type can be renamed',
  $q$UPDATE list_entry SET name = 'Transporter / Logistics' WHERE system_key = 'transporter'; UPDATE list_entry SET name = 'Transporter' WHERE system_key = 'transporter'$q$);
SELECT pg_temp.fails('2A2-LIST', 'The Transporter type is never deactivated',
  $q$UPDATE list_entry SET is_active = false, status_reason = 'x' WHERE system_key = 'transporter'$q$);
SELECT pg_temp.fails('2A2-LIST', 'The Transporter type stays used for freight',
  $q$UPDATE list_entry SET uses = '{expense}' WHERE system_key = 'transporter'$q$);
SELECT pg_temp.eq('2A2-LIST', 'Every list change is in the activity log',
  (SELECT count(*) > 0 FROM activity_log WHERE table_name = 'list_entry' AND action = 'update'), true);

-- ---------- 2A2-CUST: category, sales person, overseas ----------
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.new_customer('DEMO Category Dies', pg_temp.mk_gstin('27AAKCD7001A1Z'));
SELECT pg_temp.ok('2A2-CUST', 'A customer takes a category from its list and an active sales person',
  format($q$UPDATE customer SET category_id = list_entry_id('customer_category', 'OEM'), sales_person_id = %s WHERE legal_name = 'DEMO Category Dies'$q$, pg_temp.uid('DEMO Sales')));
SELECT pg_temp.fails('2A2-CUST', 'A designation is not a customer category',
  $q$UPDATE customer SET category_id = list_entry_id('contact_designation', 'Owner') WHERE legal_name = 'DEMO Category Dies'$q$);
SELECT pg_temp.fails('2A2-CUST', 'A deactivated category is not newly chosen',
  $q$UPDATE customer SET category_id = list_entry_id('customer_category', 'DEMO Pump makers') WHERE legal_name = 'DEMO Category Dies'$q$);
SELECT pg_temp.fails('2A2-CUST', 'A disabled user is not a sales person',
  format($q$UPDATE customer SET sales_person_id = %s WHERE legal_name = 'DEMO Category Dies'$q$, pg_temp.uid('DEMO Former Sales')));
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('2A2-CUST', 'A category deactivated later stays on the customer that has it (the name can still be changed)',
  $q$UPDATE list_entry SET is_active = false, status_reason = 'DEMO: test' WHERE list = 'customer_category' AND name = 'OEM';
     UPDATE customer SET legal_name = 'DEMO Category Dies Pvt Ltd' WHERE legal_name = 'DEMO Category Dies';
     UPDATE list_entry SET is_active = true, status_reason = NULL WHERE list = 'customer_category' AND name = 'OEM'$q$);

SELECT pg_temp.ok('2A2-OVERSEAS', 'An overseas customer: no GSTIN, no PAN, state 96, a country; its address abroad with a free postal code',
  $q$WITH c AS (INSERT INTO customer (legal_name, is_overseas, state_code, country_code) VALUES ('DEMO Gulf Tooling LLC', true, '96', 'AE') RETURNING id),
          s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 1, 'DEMO Gulf Tooling LLC', 'advance' FROM c RETURNING id)
     INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, country_code, postal_code) SELECT id, 'billing', true, 'Warehouse 7, Al Quoz', 'Dubai', '96', 'AE', NULL FROM s$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An overseas customer with a GSTIN is refused',
  format($q$INSERT INTO customer (legal_name, is_overseas, gstin, pan, state_code, country_code) VALUES ('X', true, %L, 'AAXCO7002A', '27', 'AE')$q$, pg_temp.mk_gstin('27AAXCO7002A1Z')));
SELECT pg_temp.fails('2A2-OVERSEAS', 'An overseas customer with a PAN is refused',
  $q$INSERT INTO customer (legal_name, is_overseas, pan, state_code, country_code) VALUES ('X', true, 'AAXCO7003A', '96', 'AE')$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An overseas customer is not also unregistered',
  $q$INSERT INTO customer (legal_name, is_overseas, is_unregistered, state_code, country_code) VALUES ('X', true, true, '96', 'AE')$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An overseas customer needs a country, and not India',
  $q$INSERT INTO customer (legal_name, is_overseas, state_code, country_code) VALUES ('X', true, '96', 'IN')$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An overseas customer is in state 96 (foreign country)',
  $q$INSERT INTO customer (legal_name, is_overseas, state_code, country_code) VALUES ('X', true, '27', 'AE')$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An Indian unregistered customer is never in state 96',
  $q$INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('X', true, '96')$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An overseas customer''s billing address in India is refused (a delivery address may be, since 011)',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, pincode)
     SELECT s.id, 'billing', 'Gala 1', 'Mumbai', '27', '400001' FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Gulf Tooling LLC'$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An Indian customer''s address abroad is refused',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, country_code)
     SELECT s.id, 'delivery', 'Somewhere', 'Dubai', '96', 'AE' FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Category Dies Pvt Ltd'$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An address abroad has no Indian PIN',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, country_code, pincode)
     SELECT s.id, 'delivery', 'Somewhere', 'Dubai', '96', 'AE', '411026' FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Gulf Tooling LLC'$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'A postal code is at most 20 characters',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, country_code, postal_code)
     SELECT s.id, 'delivery', 'Somewhere', 'Dubai', '96', 'AE', repeat('9', 21) FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Gulf Tooling LLC'$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An Indian address still needs its PIN',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code)
     SELECT s.id, 'delivery', 'Gala 2', 'Pune', '27' FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Category Dies Pvt Ltd'$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'The country of an overseas customer is not changed',
  $q$UPDATE customer SET country_code = 'OM' WHERE legal_name = 'DEMO Gulf Tooling LLC'$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An overseas customer is never "same PAN" linked: it has no PAN',
  $q$UPDATE customer SET pan = 'AAXCO7004A' WHERE legal_name = 'DEMO Gulf Tooling LLC'$q$);
SELECT pg_temp.fails('2A2-OVERSEAS', 'An Indian vendor is never in state 96 (only an overseas one, since 011)',
  $q$INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('X', ARRAY[pg_temp.t('Supplier')], true, '96')$q$);
SELECT pg_temp.eq('2A2-OVERSEAS', 'The country list holds the United Arab Emirates, and India for addresses at home',
  (SELECT string_agg(name, ', ' ORDER BY code) FROM country WHERE code IN ('AE', 'IN')), 'United Arab Emirates, India');

-- ---------- 2A2-CONTACT: designation and WhatsApp ----------
SELECT pg_temp.ok('2A2-CONTACT', 'A contact takes a designation from the list and its own WhatsApp number',
  $q$INSERT INTO contact (customer_site_id, name, mobile, whatsapp, designation_id)
     SELECT s.id, 'DEMO Buyer', '9000000001', '9000000002', list_entry_id('contact_designation', 'Purchase') FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Category Dies Pvt Ltd'$q$);
SELECT pg_temp.fails('2A2-CONTACT', 'A customer category is not a designation',
  $q$INSERT INTO contact (customer_site_id, name, mobile, designation_id)
     SELECT s.id, 'DEMO Buyer 2', '9000000001', list_entry_id('customer_category', 'OEM') FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Category Dies Pvt Ltd'$q$);
SELECT pg_temp.ok('2A2-CONTACT', 'An overseas contact is reached by email',
  $q$INSERT INTO contact (customer_site_id, name, email, designation_id)
     SELECT s.id, 'DEMO Gulf Buyer', 'buyer@example.test', list_entry_id('contact_designation', 'Purchase') FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Gulf Tooling LLC'$q$);

-- ---------- 2A2-VTYPE: vendor types ----------
SELECT pg_temp.act('DEMO Sales');
SELECT pg_temp.ok('2A2-VTYPE', 'A vendor has one or more types from the list',
  format($q$INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('DEMO Type Works', ARRAY[pg_temp.t('Supplier'), pg_temp.t('Machining & Grinding')], %L, 'AATFW7005A', '27')$q$, pg_temp.mk_gstin('27AATFW7005A1Z')));
SELECT pg_temp.fails('2A2-VTYPE', 'A vendor with no type is refused',
  $q$INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('X', '{}', true, '27')$q$);
SELECT pg_temp.fails('2A2-VTYPE', 'A type that is not in the vendor-type list is refused',
  $q$INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('X', ARRAY[list_entry_id('customer_category', 'OEM')], true, '27')$q$);
SELECT pg_temp.fails('2A2-VTYPE', 'The same type twice is refused',
  $q$INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('X', ARRAY[pg_temp.t('Supplier'), pg_temp.t('Supplier')], true, '27')$q$);
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('2A2-VTYPE', 'A type deactivated later stays on the vendor; it is not given to another one',
  $q$UPDATE list_entry SET is_active = false, status_reason = 'DEMO: test' WHERE name = 'Maintenance' AND list = 'vendor_type';
     UPDATE vendor SET credit_days = 15 WHERE legal_name = 'DEMO Type Works'$q$);
SELECT pg_temp.fails('2A2-VTYPE', 'A deactivated type is not newly given',
  $q$UPDATE vendor SET type_ids = type_ids || pg_temp.t('Maintenance') WHERE legal_name = 'DEMO Type Works'$q$);
SELECT pg_temp.fails('2A2-VTYPE', 'A freight contract needs the Transporter type (V05)',
  $q$INSERT INTO freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective)
     SELECT id, 'Mumbai', 'Pune', 'per_kg', 2.50, daterange('2026-04-01', NULL) FROM vendor WHERE legal_name = 'DEMO Type Works'$q$);
SELECT pg_temp.eq('2A2-VTYPE', 'The old types moved to the list (owner''s mapping): no "roles" column is left',
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'vendor' AND column_name = 'roles'), 0::bigint);

-- ---------- 2A2-MSME and 2A2-T03 ----------
SELECT pg_temp.eq('2A2-MSME', 'MSME is information only: no agreed days, no 15/45-day flag',
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'vendor' AND column_name IN ('msme_agreed_days', 'msme_protected')), 0::bigint);
SELECT pg_temp.ok('2A2-MSME', 'Udyam number, size and activity still save together',
  $q$UPDATE vendor SET msme_udyam = 'UDYAM-MH-26-0007005', msme_size = 'small', msme_activity = 'services' WHERE legal_name = 'DEMO Type Works'$q$);
SELECT pg_temp.eq('2A2-T03', 'Transporter insurance and permit dates are removed (T03 removed, owner 25 Oct 2026)',
  (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'erp' AND table_name = 'vendor' AND column_name IN ('insurance_valid_to', 'permit_valid_to')), 0::bigint);

-- ---------- 2A2-VEHICLE: vehicles of a transporter ----------
SELECT pg_temp.act('DEMO Sales');
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('DEMO Vehicle Roadways', ARRAY[pg_temp.t('Transporter')], pg_temp.mk_gstin('27AAVFR7006A1Z'), 'AAVFR7006A', '27');
SELECT pg_temp.ok('2A2-VEHICLE', 'A transporter''s vehicle in Indian format saves (MH04AB1234, DL1CAB1234, 22BH1234AB)',
  $q$INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, n, list_entry_id('vehicle_type', '407 tempo') FROM vendor, unnest(ARRAY['MH04AB1234', 'DL1CAB1234', '22BH1234AB']) AS n WHERE legal_name = 'DEMO Vehicle Roadways'$q$);
SELECT pg_temp.fails('2A2-VEHICLE', 'A vehicle number in another format is refused',
  $q$INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, 'MH-04-AB-1234', list_entry_id('vehicle_type', 'Truck') FROM vendor WHERE legal_name = 'DEMO Vehicle Roadways'$q$);
SELECT pg_temp.fails('2A2-VEHICLE', 'The same vehicle twice (active) is refused',
  $q$INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, 'MH04AB1234', list_entry_id('vehicle_type', 'Truck') FROM vendor WHERE legal_name = 'DEMO Vehicle Roadways'$q$);
SELECT pg_temp.fails('2A2-VEHICLE', 'A vehicle needs its type',
  $q$INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, 'MH04AB9999', NULL FROM vendor WHERE legal_name = 'DEMO Vehicle Roadways'$q$);
SELECT pg_temp.fails('2A2-VEHICLE', 'Vehicles are only for transporters',
  $q$INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, 'MH04AB5555', list_entry_id('vehicle_type', 'Truck') FROM vendor WHERE legal_name = 'DEMO Type Works'$q$);
SELECT pg_temp.fails('2A2-VEHICLE', 'Deactivating a vehicle needs a reason',
  $q$UPDATE vendor_vehicle SET is_active = false WHERE vehicle_no = 'MH04AB1234'$q$);
SELECT pg_temp.ok('2A2-VEHICLE', 'A vehicle deactivated with a reason may be added again (sold and bought back)',
  $q$UPDATE vendor_vehicle SET is_active = false, deactivated_reason = 'DEMO: sold' WHERE vehicle_no = 'MH04AB1234';
     INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id) SELECT id, 'MH04AB1234', list_entry_id('vehicle_type', 'Truck') FROM vendor WHERE legal_name = 'DEMO Vehicle Roadways'$q$);
SELECT pg_temp.fails('2A2-VEHICLE', 'A vehicle is never edited',
  $q$UPDATE vendor_vehicle SET vehicle_type_id = list_entry_id('vehicle_type', 'Trailer') WHERE vehicle_no = 'DL1CAB1234'$q$);
SELECT pg_temp.fails('2A2-VEHICLE', 'A vehicle is never deleted',
  $q$DELETE FROM vendor_vehicle WHERE vehicle_no = 'DL1CAB1234'$q$);
SELECT pg_temp.eq('2A2-VEHICLE', 'A vehicle does not count as "used on a document" for a GSTIN correction',
  (SELECT party_in_use('vendor', id) FROM vendor WHERE legal_name = 'DEMO Vehicle Roadways'), NULL::text);

-- ---------- 2A2-BANK: bank name, branch, cheque copy ----------
INSERT INTO vendor_bank_account (vendor_id, bank_name, branch, account_name, account_number, ifsc, requested_by)
SELECT id, 'DEMO Bank', 'Fort, Mumbai', 'DEMO Type Works', '123456789012', 'SBIN0001234', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Type Works';
SELECT pg_temp.fails('2A2-BANK', 'A bank account needs the bank name',
  $q$INSERT INTO vendor_bank_account (vendor_id, bank_name, branch, account_name, account_number, ifsc, requested_by)
     SELECT id, ' ', 'Fort', 'X', '123456789013', 'SBIN0001234', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Type Works'$q$);
SELECT pg_temp.fails('2A2-BANK', 'A bank account needs the branch',
  $q$INSERT INTO vendor_bank_account (vendor_id, bank_name, account_name, account_number, ifsc, requested_by)
     SELECT id, 'DEMO Bank', 'X', '123456789014', 'SBIN0001234', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Type Works'$q$);
SELECT pg_temp.fails('2A2-BANK', 'The bank name of an account is never edited',
  $q$UPDATE vendor_bank_account SET bank_name = 'Other Bank' WHERE account_number = '123456789012'$q$);
SELECT pg_temp.ok('2A2-BANK', 'A PDF copy of the cancelled cheque saves',
  format($q$INSERT INTO vendor_bank_document (bank_account_id, file_name, content_type, content, uploaded_by)
            SELECT id, 'cheque.pdf', 'application/pdf', '\x255044462d312e340a'::bytea, %s FROM vendor_bank_account WHERE account_number = '123456789012'$q$, pg_temp.uid('DEMO Sales')));
SELECT pg_temp.ok('2A2-BANK', 'A PNG and a JPG save',
  $q$INSERT INTO vendor_bank_document (bank_account_id, file_name, content_type, content, uploaded_by)
     SELECT id, 'letter.png', 'image/png', '\x89504e470d0a1a0a0000'::bytea, pg_temp.uid('DEMO Sales') FROM vendor_bank_account WHERE account_number = '123456789012'
     UNION ALL SELECT id, 'cheque.jpg', 'image/jpeg', '\xffd8ffe000'::bytea, pg_temp.uid('DEMO Sales') FROM vendor_bank_account WHERE account_number = '123456789012'$q$);
SELECT pg_temp.fails('2A2-BANK', 'A file whose content is not a PDF is refused, whatever its name says',
  $q$INSERT INTO vendor_bank_document (bank_account_id, file_name, content_type, content, uploaded_by)
     SELECT id, 'cheque.pdf', 'application/pdf', '\x4d5a90000300'::bytea, pg_temp.uid('DEMO Sales') FROM vendor_bank_account WHERE account_number = '123456789012'$q$);
SELECT pg_temp.fails('2A2-BANK', 'Another file type (a Word file) is refused',
  $q$INSERT INTO vendor_bank_document (bank_account_id, file_name, content_type, content, uploaded_by)
     SELECT id, 'cheque.docx', 'application/msword', '\x504b0304'::bytea, pg_temp.uid('DEMO Sales') FROM vendor_bank_account WHERE account_number = '123456789012'$q$);
SELECT pg_temp.fails('2A2-BANK', 'A file over 5 MB is refused',
  $q$INSERT INTO vendor_bank_document (bank_account_id, file_name, content_type, content, uploaded_by)
     SELECT id, 'big.pdf', 'application/pdf', '\x255044462d'::bytea || decode(repeat('00', 5242880), 'hex'), pg_temp.uid('DEMO Sales') FROM vendor_bank_account WHERE account_number = '123456789012'$q$);
SELECT pg_temp.fails('2A2-BANK', 'A cheque copy is never changed',
  $q$UPDATE vendor_bank_document SET file_name = 'other.pdf' WHERE file_name = 'cheque.pdf'$q$);
SELECT pg_temp.fails('2A2-BANK', 'A cheque copy is never deleted',
  $q$DELETE FROM vendor_bank_document WHERE file_name = 'cheque.pdf'$q$);
SELECT pg_temp.eq('2A2-BANK', 'The activity log records the upload but never the file''s bytes',
  (SELECT bool_and(NOT (changes ? 'content') AND changes ? 'file_name') FROM activity_log WHERE table_name = 'vendor_bank_document'), true);
INSERT INTO vendor_bank_account (vendor_id, bank_name, branch, account_name, account_number, ifsc, requested_by)
SELECT id, 'DEMO Bank', 'Andheri', 'DEMO Type Works', '555566667777', 'SBIN0004321', pg_temp.uid('DEMO Sales') FROM vendor WHERE legal_name = 'DEMO Type Works';
SELECT pg_temp.act('DEMO Owner');
SELECT pg_temp.ok('2A2-BANK', 'An account with no cheque copy is approved by an Owner (the copy is optional, owner 25 Oct 2026)',
  format($q$SELECT pg_temp.seen_all('bank_account'); UPDATE vendor_bank_account SET status = 'approved', decided_by = %s, decided_at = now()
             WHERE account_number = '555566667777'$q$, pg_temp.uid('DEMO Owner')));
SELECT pg_temp.ok('2A2-BANK', 'Opening a cheque copy can be written to the activity log ("view")',
  $q$INSERT INTO activity_log (table_name, record_id, action, changes) VALUES ('vendor_bank_document', '1', 'view', '{}')$q$);

-- ---------- 2A2-PERM ----------
SELECT pg_temp.eq('2A2-PERM', 'master.list.manage: Owner and Accounts head only',
  (SELECT string_agg(r.key, ',' ORDER BY r.key) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE rp.permission_key = 'master.list.manage'), 'accounts_head,owner');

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
