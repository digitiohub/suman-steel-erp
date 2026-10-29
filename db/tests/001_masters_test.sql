-- Tests for db/schema/001_masters.sql — every test names the rule it proves.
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
INSERT INTO app_user (full_name, role) VALUES
  ('Demo Owner','owner'),('Demo Accounts Head','accounts_head'),('Demo Purchase','purchase');

SELECT pg_temp.eq('G01','Our GSTIN passes the check digit', gstin_is_valid('27AEEFS9782F1ZH'), true);
SELECT pg_temp.eq('G01','One wrong character fails',        gstin_is_valid('27AEEFS9782F1ZJ'), false);
SELECT pg_temp.eq('G01','Our state comes from our GSTIN',   (SELECT state_code FROM company LIMIT 1), '27'::char(2));
SELECT pg_temp.eq('G13','₹100.49 rounds down by 0.49',      round_off(100.49), -0.49);
SELECT pg_temp.eq('G13','₹100.50 rounds up by 0.50',        round_off(100.50), 0.50);

-- ---------- HSN / GST ----------
SELECT pg_temp.ok('G04','HSN 7228 created and verified',
  $q$INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
     VALUES ('7228','HSN','Bars and rods of other alloy steel','verified',1,now())$q$);
SELECT pg_temp.ok('G04','SAC 996511 created (provisional)',
  $q$INSERT INTO hsn_code (code, kind, description) VALUES ('996511','SAC','Road transport of goods')$q$);
SELECT pg_temp.fails('G04','A 3-digit HSN is refused',
  $q$INSERT INTO hsn_code (code, kind, description) VALUES ('722','HSN','bad')$q$);
SELECT pg_temp.fails('G04','A rate outside the fixed list is refused',
  $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) SELECT id, 17, '[2017-07-01,)' FROM hsn_code WHERE code='7228'$q$);
SELECT pg_temp.ok('G04','18% from 1 Jul 2017',
  $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, '[2017-07-01,)', 1, now() FROM hsn_code WHERE code='7228'$q$);
SELECT pg_temp.fails('G04','An overlapping rate period is refused',
  $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 12, '[2025-01-01,)', 1, now() FROM hsn_code WHERE code='7228'$q$);
SELECT pg_temp.eq('G05','Rate on a bill date is found', gst_rate_on((SELECT id FROM hsn_code WHERE code='7228'), '2026-10-03'), 18.00);
SELECT pg_temp.ok('G05','Provisional SAC gets a rate row',
  $q$INSERT INTO hsn_rate (hsn_id, gst_rate, effective) SELECT id, 5, '[2017-07-01,)' FROM hsn_code WHERE code='996511'$q$);
SELECT pg_temp.eq('G06','A provisional code gives no rate (unresolved → cannot post)',
  gst_rate_on((SELECT id FROM hsn_code WHERE code='996511'), '2026-10-03'), NULL::numeric);

-- ---------- Tally ledgers ----------
SELECT pg_temp.ok('C14','Two demo ledgers',
  $q$INSERT INTO tally_ledger (company_id, name, tally_group) VALUES (1,'Demo Dies Pvt Ltd','Sundry Debtors'),(1,'Demo Mills','Sundry Creditors')$q$);
SELECT pg_temp.fails('C14','Same ledger name in another case is refused',
  $q$INSERT INTO tally_ledger (company_id, name, tally_group) VALUES (1,'DEMO DIES PVT LTD','Sundry Debtors')$q$);

-- ---------- Customers ----------
SELECT pg_temp.ok('C04','Customer with plant and billing address saves',
  format($q$WITH c AS (INSERT INTO customer (legal_name, gstin, pan, state_code)
                       VALUES ('Demo Dies Pvt Ltd', %L, 'AABCD1234E', '27') RETURNING id),
                 s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days)
                       SELECT id, 1, 'Bhosari Plant', 'credit', 30 FROM c RETURNING id)
            INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode)
            SELECT id, 'billing', true, 'Plot 1, MIDC', 'Pune', '27', '411026' FROM s$q$,
         pg_temp.mk_gstin('27AABCD1234E1Z')));
SELECT pg_temp.eq('C01','Customer code is automatic', (SELECT code FROM customer WHERE legal_name='Demo Dies Pvt Ltd'), 'C-00001');
SELECT pg_temp.fails('C04','Customer with no plant/address is refused',
  format($q$INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('No Address Ltd', %L, 'AABCN1111F', '27')$q$,
         pg_temp.mk_gstin('27AABCN1111F1Z')));
SELECT pg_temp.fails('C04','Registered customer without GSTIN is refused',
  $q$INSERT INTO customer (legal_name, state_code) VALUES ('X', '27')$q$);
SELECT pg_temp.fails('C05','GSTIN with wrong check digit is refused',
  $q$INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('X','27AABCD9999E1ZZ','AABCD9999E','27')$q$);
SELECT pg_temp.fails('C05','State that disagrees with GSTIN is refused',
  format($q$INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('X', %L, 'AABCE2222F', '24')$q$,
         pg_temp.mk_gstin('27AABCE2222F1Z')));
SELECT pg_temp.fails('C05','PAN that disagrees with GSTIN is refused',
  format($q$INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('X', %L, 'AABCE9999F', '27')$q$,
         pg_temp.mk_gstin('27AABCE2222F1Z')));
SELECT pg_temp.fails('C06','Same GSTIN as another customer is refused',
  format($q$INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('Copy', %L, 'AABCD1234E', '27')$q$,
         pg_temp.mk_gstin('27AABCD1234E1Z')));
SELECT pg_temp.ok('C06','A second plant with a new name saves',
  $q$INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, credit_limit)
     VALUES ((SELECT id FROM customer WHERE state_code='27' AND pan='AABCD1234E'), 2, 'Chakan Plant', 'credit', 45, 500000)$q$);
SELECT pg_temp.fails('C06','Same plant name again (other case) is refused',
  $q$INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days) VALUES ((SELECT id FROM customer WHERE state_code='27' AND pan='AABCD1234E'), 3, ' chakan plant', 'credit', 30)$q$);
SELECT pg_temp.ok('C06','Same company in Gujarat (same PAN, new GSTIN) saves',
  format($q$WITH c AS (INSERT INTO customer (legal_name, gstin, pan, state_code) VALUES ('Demo Dies Pvt Ltd', %L, 'AABCD1234E', '24') RETURNING id),
                 s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 1, 'Sanand Plant', 'advance' FROM c RETURNING id)
            INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id,'billing',true,'GIDC','Sanand','24','382110' FROM s$q$,
         pg_temp.mk_gstin('24AABCD1234E1Z')));
SELECT pg_temp.eq('C06','Both GSTINs found by PAN', (SELECT count(*) FROM customer WHERE pan='AABCD1234E'), 2::bigint);
SELECT pg_temp.ok('C04','Unregistered customer saves (state given, no GSTIN)',
  $q$WITH c AS (INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('Demo Workshop', true, '27') RETURNING id),
          s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 1, 'Main', 'advance' FROM c RETURNING id)
     INSERT INTO address (customer_site_id, kind, line1, city, state_code, pincode) SELECT id,'billing','Shop 4','Thane','27','400601' FROM s$q$);
SELECT pg_temp.fails('C10','Advance customer with credit days is refused',
  $q$UPDATE customer_site SET credit_days = 15 WHERE plant_name = 'Sanand Plant'$q$);
SELECT pg_temp.fails('C10','Credit customer without credit days is refused',
  $q$UPDATE customer_site SET credit_days = NULL WHERE plant_name = 'Bhosari Plant'$q$);
SELECT pg_temp.fails('C09','"No limit" without the Owner''s approval is refused',
  $q$UPDATE customer_site SET no_limit = true WHERE plant_name = 'Bhosari Plant'$q$);
SELECT pg_temp.ok('C09','"No limit" approved by the Owner saves',
  $q$UPDATE customer_site SET no_limit = true, no_limit_approved_by = 1 WHERE plant_name = 'Bhosari Plant'$q$);
SELECT pg_temp.fails('C09','"No limit" and a limit together are refused',
  $q$UPDATE customer_site SET credit_limit = 100000 WHERE plant_name = 'Bhosari Plant'$q$);
SELECT pg_temp.fails('C07','Blocking without a reason is refused',
  $q$UPDATE customer SET status = 'blocked' WHERE id = (SELECT id FROM customer WHERE state_code='27' AND pan='AABCD1234E')$q$);
SELECT pg_temp.ok('C07','Blocking with a reason saves',
  $q$UPDATE customer SET status = 'blocked', status_reason = 'Cheque bounced' WHERE id = (SELECT id FROM customer WHERE state_code='27' AND pan='AABCD1234E')$q$);
SELECT pg_temp.fails('C08','Credit hold without a reason is refused',
  $q$UPDATE customer SET credit_hold = true WHERE id = (SELECT id FROM customer WHERE state_code='27' AND pan='AABCD1234E')$q$);
SELECT pg_temp.fails('C01','Customer code cannot be changed',
  $q$UPDATE customer SET code = 'C-09999' WHERE id = (SELECT id FROM customer WHERE state_code='27' AND pan='AABCD1234E')$q$);
SELECT pg_temp.fails('C15','Customers cannot be deleted',
  $q$DELETE FROM customer WHERE legal_name = 'Demo Workshop'$q$);
SELECT pg_temp.fails('C12','Two default billing addresses on one plant are refused',
  $q$INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) VALUES ((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'billing',true,'Other','Pune','27','411001')$q$);
SELECT pg_temp.ok('C04','A second billing and a delivery address save',
  $q$INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) VALUES
     ((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'billing',false,'Head office','Pune','27','411001'),((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'delivery',true,'Gate 2','Pune','27','411026')$q$);
SELECT pg_temp.fails('C12','A wrong PIN code is refused',
  $q$INSERT INTO address (customer_site_id, kind, line1, city, state_code, pincode) VALUES ((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'delivery','X','Pune','27','04110')$q$);
SELECT pg_temp.fails('C13','A wrong mobile number is refused',
  $q$INSERT INTO contact (customer_site_id, name, mobile) VALUES ((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'Demo Buyer','12345')$q$);
SELECT pg_temp.fails('C13','A wrong email is refused',
  $q$INSERT INTO contact (customer_site_id, name, email) VALUES ((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'Demo Buyer','buyer@demo')$q$);
SELECT pg_temp.fails('C13','A contact with no phone or email is refused',
  $q$INSERT INTO contact (customer_site_id, name) VALUES ((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'Demo Buyer')$q$);
SELECT pg_temp.ok('C13','A primary contact saves',
  $q$INSERT INTO contact (customer_site_id, name, mobile, email, is_primary) VALUES ((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'Demo Buyer','9876543210','buyer@demo.example',true)$q$);
SELECT pg_temp.fails('C13','A second primary contact on the plant is refused',
  $q$INSERT INTO contact (customer_site_id, name, mobile, is_primary) VALUES ((SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'),'Other','9876500000',true)$q$);
SELECT pg_temp.ok('C14','Customer linked to its Tally ledger',
  $q$INSERT INTO customer_ledger (company_id, customer_id, ledger_id) SELECT 1, (SELECT id FROM customer WHERE state_code='27' AND pan='AABCD1234E'), id FROM tally_ledger WHERE name='Demo Dies Pvt Ltd'$q$);
SELECT pg_temp.fails('C14','The same ledger for another customer is refused',
  $q$INSERT INTO customer_ledger (company_id, customer_id, ledger_id) SELECT 1, (SELECT id FROM customer WHERE legal_name='Demo Workshop'), id FROM tally_ledger WHERE name='Demo Dies Pvt Ltd'$q$);

-- ---------- Vendors and transporters ----------
SELECT pg_temp.ok('V03','Supplier vendor saves with MSME details',
  format($q$INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days, msme_udyam, msme_size, msme_activity)
            VALUES ('Demo Mills', ARRAY[list_entry_id('vendor_type','Supplier')], %L, 'AABCM5555G', '27', 30, 'UDYAM-MH-26-0012345', 'small', 'manufacturing')$q$,
         pg_temp.mk_gstin('27AABCM5555G1Z')));
SELECT pg_temp.eq('V01','Vendor code is automatic', (SELECT code FROM vendor WHERE legal_name='Demo Mills'), 'V-00001');
SELECT pg_temp.ok('V11','Micro trader saves',
  format($q$INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, msme_udyam, msme_size, msme_activity)
            VALUES ('Demo Traders', ARRAY[list_entry_id('vendor_type','Supplier')], %L, 'AABCT6666H', '27', 'UDYAM-MH-26-0054321', 'micro', 'trading')$q$,
         pg_temp.mk_gstin('27AABCT6666H1Z')));
SELECT pg_temp.fails('V11','Udyam number without size and activity is refused',
  $q$UPDATE vendor SET msme_size = NULL WHERE legal_name = 'Demo Mills'$q$);
SELECT pg_temp.ok('V04','Same company''s Gujarat branch (same PAN, new GSTIN) saves',
  format($q$INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('Demo Mills', ARRAY[list_entry_id('vendor_type','Supplier')], %L, 'AABCM5555G', '24')$q$,
         pg_temp.mk_gstin('24AABCM5555G1Z')));
SELECT pg_temp.eq('V04','Both branches are found by PAN', (SELECT count(*) FROM vendor WHERE pan='AABCM5555G'), 2::bigint);
SELECT pg_temp.fails('V04','The same GSTIN again is refused',
  format($q$INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) VALUES ('Demo Mills copy', ARRAY[list_entry_id('vendor_type','Supplier')], %L, 'AABCM5555G', '24')$q$,
         pg_temp.mk_gstin('24AABCM5555G1Z')));
SELECT pg_temp.fails('V05','An unknown vendor type is refused',
  $q$INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code) VALUES ('X', '{999999}', true, '27')$q$);
SELECT pg_temp.fails('V09','Payment hold without a reason is refused',
  $q$UPDATE vendor SET payment_hold = true WHERE legal_name = 'Demo Mills'$q$);
SELECT pg_temp.ok('T01','Transporter saves as a vendor with the Transporter type',
  format($q$INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code)
            VALUES ('Demo Roadways', ARRAY[list_entry_id('vendor_type','Transporter')], %L, 'AABCR7777J', '27')$q$,
         pg_temp.mk_gstin('27AABCR7777J1Z')));
SELECT pg_temp.fails('V08','Bank account approved by the person who entered it is refused',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, status, requested_by, decided_by, decided_at)
     VALUES (1,'Demo Mills','123456789012','HDFC0001234','approved',3,3,now())$q$);
SELECT pg_temp.ok('V08','Bank account approved by a second person saves',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, status, requested_by, decided_by, decided_at)
     VALUES (1,'Demo Mills','123456789012','HDFC0001234','approved',3,1,now())$q$);
SELECT pg_temp.fails('V08','A malformed IFSC is refused',
  $q$INSERT INTO vendor_bank_account (vendor_id, account_name, account_number, ifsc, requested_by) VALUES (1,'X','123456789','HDFC1001234',3)$q$);

-- ---------- Freight contracts ----------
SELECT pg_temp.fails('T05','Contract with a non-transporter is refused',
  $q$INSERT INTO freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective)
     SELECT id,'Mumbai','Pune','per_kg',2.5,'[2026-04-01,2027-04-01)' FROM vendor WHERE legal_name='Demo Mills'$q$);
SELECT pg_temp.ok('T06','Contract with dates saves',
  $q$INSERT INTO freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective)
     SELECT id,'Mumbai','Pune','per_kg',2.5,'[2026-04-01,2027-04-01)' FROM vendor WHERE legal_name='Demo Roadways'$q$);
SELECT pg_temp.fails('T06','An overlapping contract for the same route is refused',
  $q$INSERT INTO freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective)
     SELECT id,'MUMBAI','pune','per_kg',2.8,'[2026-10-01,2027-10-01)' FROM vendor WHERE legal_name='Demo Roadways'$q$);
SELECT pg_temp.ok('T06','The next period starting the day after saves',
  $q$INSERT INTO freight_contract (transporter_id, from_city, to_city, rate_basis, rate, effective)
     SELECT id,'Mumbai','Pune','per_kg',2.8,'[2027-04-01,2028-04-01)' FROM vendor WHERE legal_name='Demo Roadways'$q$);
SELECT pg_temp.ok('T06','The Owner finalizes a contract',
  $q$UPDATE freight_contract SET status='finalized', finalized_by=1, finalized_at=now() WHERE lower(effective)='2026-04-01'$q$);
SELECT pg_temp.fails('T06','A finalized contract cannot be edited',
  $q$UPDATE freight_contract SET rate = 3 WHERE lower(effective)='2026-04-01'$q$);

-- ---------- Grades and products ----------
SELECT pg_temp.ok('P03','Grades EN31 (alloy) and P20 (tool, DIN 1.2311) save',
  $q$INSERT INTO grade (code, material_code, din_number) VALUES ('EN31','ALLOY',NULL),('P20','TOOL','1.2311'),('INCONEL 718','OTHER',NULL)$q$);
SELECT pg_temp.fails('P03','"EN-31" is the same grade as EN31 and is refused',
  $q$INSERT INTO grade (code, material_code) VALUES ('EN-31','ALLOY')$q$);
SELECT pg_temp.ok('P04','Alias SAE 52100 → EN31 saves (stored normalised; EN31 itself is the grade''s own spelling since 014)',
  $q$INSERT INTO grade_alias (alias_key, grade_id) SELECT 'SAE52100', id FROM grade WHERE code='EN31'$q$);
SELECT pg_temp.fails('P04','A non-normalised alias key is refused',
  $q$INSERT INTO grade_alias (alias_key, grade_id) SELECT 'en-31', id FROM grade WHERE code='EN31'$q$);
SELECT pg_temp.ok('P02','EN31 round 50 mm saves',
  $q$INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id,'ROUND',50,h.id FROM grade g, hsn_code h WHERE g.code='EN31' AND h.code='7228'$q$);
SELECT pg_temp.eq('P01','Product code is automatic', (SELECT code FROM product ORDER BY id LIMIT 1), 'P-00001');
SELECT pg_temp.fails('P02','The same grade + shape + size again is refused',
  $q$INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id,'ROUND',50.00,h.id FROM grade g, hsn_code h WHERE g.code='EN31' AND h.code='7228'$q$);
SELECT pg_temp.fails('P06','A round bar with a width is refused',
  $q$INSERT INTO product (grade_id, shape_code, dia_mm, width_mm, hsn_id) SELECT g.id,'ROUND',60,10,h.id FROM grade g, hsn_code h WHERE g.code='EN31' AND h.code='7228'$q$);
SELECT pg_temp.ok('P10','P20 flat 100×50 sold by the piece saves',
  $q$INSERT INTO product (grade_id, shape_code, width_mm, thickness_mm, hsn_id, sell_unit) SELECT g.id,'FLAT',100,50,h.id,'pcs' FROM grade g, hsn_code h WHERE g.code='P20' AND h.code='7228'$q$);
SELECT pg_temp.ok('P06','EN31 hex A/F 20 saves',
  $q$INSERT INTO product (grade_id, shape_code, af_mm, hsn_id) SELECT g.id,'HEX',20,h.id FROM grade g, hsn_code h WHERE g.code='EN31' AND h.code='7228'$q$);
SELECT pg_temp.fails('P07','Inconel without a density is refused',
  $q$INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id,'ROUND',40,h.id FROM grade g, hsn_code h WHERE g.code='INCONEL 718' AND h.code='7228'$q$);
SELECT pg_temp.ok('P07','Inconel with density 8.19 saves',
  $q$INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, density) SELECT g.id,'ROUND',40,h.id,8.19 FROM grade g, hsn_code h WHERE g.code='INCONEL 718' AND h.code='7228'$q$);
SELECT pg_temp.eq('P06','EN31 Ø50 × 1000 mm = 15.413 kg',  calc_weight_kg((SELECT id FROM product WHERE shape_code='ROUND' AND dia_mm=50), 1000), 15.413);
SELECT pg_temp.eq('P06','P20 100×50 × 1000 mm = 39.250 kg', calc_weight_kg((SELECT id FROM product WHERE shape_code='FLAT'), 1000), 39.250);
SELECT pg_temp.eq('P06','EN31 hex 20 × 1000 mm = 2.719 kg', calc_weight_kg((SELECT id FROM product WHERE shape_code='HEX'), 1000), 2.719);
SELECT pg_temp.eq('P07','Inconel uses its own density: Ø40 × 1000 mm = 10.292 kg', calc_weight_kg((SELECT id FROM product WHERE shape_code='ROUND' AND dia_mm=40), 1000), 10.292);
SELECT pg_temp.eq('P08','3 pcs × 2200 mm P20 flat = 259.050 kg', calc_weight_kg((SELECT id FROM product WHERE shape_code='FLAT'), 2200, 3), 259.050);
SELECT pg_temp.eq('P11','The Owner is alerted to each new product', (SELECT count(*) FROM owner_alert WHERE kind='new_product'), 4::bigint);
SELECT pg_temp.ok('P09','Two mill lengths for the P20 flat (first is the PO default)',
  $q$INSERT INTO product_mill_length SELECT (SELECT id FROM product WHERE shape_code='FLAT'),1,2200 UNION ALL SELECT (SELECT id FROM product WHERE shape_code='FLAT'),2,3000$q$);
SELECT pg_temp.fails('P09','The same mill length twice is refused',
  $q$INSERT INTO product_mill_length SELECT (SELECT id FROM product WHERE shape_code='FLAT'),3,2200$q$);
SELECT pg_temp.fails('P13','Reorder level without mm/kg is refused',
  $q$UPDATE product SET reorder_level = 500 WHERE id = (SELECT id FROM product WHERE shape_code='ROUND' AND dia_mm=50)$q$);
SELECT pg_temp.ok('P13','Reorder level 30000 mm saves for a round bar (its unit is fixed by the shape since 014: owner, 28 Oct 2026)',
  $q$UPDATE product SET reorder_level = 30000, reorder_basis = 'mm' WHERE id = (SELECT id FROM product WHERE shape_code='ROUND' AND dia_mm=50)$q$);
SELECT pg_temp.fails('P01','Product code cannot be changed',
  $q$UPDATE product SET code = 'P-99999' WHERE id = (SELECT id FROM product WHERE shape_code='ROUND' AND dia_mm=50)$q$);
SELECT pg_temp.fails('P12','Products cannot be deleted',
  $q$DELETE FROM product WHERE id = (SELECT id FROM product WHERE shape_code='ROUND' AND dia_mm=50)$q$);
SELECT pg_temp.ok('P14','Tally stock items (one right, one with the wrong HSN)',
  $q$INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7224','HSN','Other alloy steel semi-finished','verified',1,now());
     INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) SELECT 1,'EN31 Round 50', id, 'kg' FROM hsn_code WHERE code='7228';
     INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) SELECT 1,'Wrong HSN item', id, 'kg' FROM hsn_code WHERE code='7224'$q$);
SELECT pg_temp.fails('P14','Linking a stock item with a different HSN is refused',
  $q$INSERT INTO product_tally_item SELECT 1, (SELECT id FROM product WHERE shape_code='ROUND' AND dia_mm=50), id FROM tally_stock_item WHERE name='Wrong HSN item'$q$);
SELECT pg_temp.ok('P14','Linking the matching stock item saves',
  $q$INSERT INTO product_tally_item SELECT 1, (SELECT id FROM product WHERE shape_code='ROUND' AND dia_mm=50), id FROM tally_stock_item WHERE name='EN31 Round 50'$q$);

-- ---------- Charges and approvals ----------
SELECT pg_temp.ok('G08','Freight charge confirmed by the CA (its SAC verified first: 012)',
  $q$SELECT pg_temp.seen_all('hsn_code'); UPDATE hsn_code SET status = 'verified', verified_by = 2, verified_at = now() WHERE code = '996511';
     INSERT INTO charge (code, name, sac_id, applies_to, confirmed_by, confirmed_at, ca_note, ca_date)
     SELECT 'FRT','Freight inward', id, 'purchase', 2, now(), 'DEMO CA', current_date FROM hsn_code WHERE code='996511'$q$);
SELECT pg_temp.fails('G08','A confirmed charge cannot be changed',
  $q$UPDATE charge SET itc_blocked = true WHERE code = 'FRT'$q$);
SELECT pg_temp.ok('G08','Its display name can still be corrected',
  $q$UPDATE charge SET name = 'Freight inward (road)' WHERE code = 'FRT'$q$);
SELECT pg_temp.fails('C11','A credit-terms change approved by its requester is refused',
  $q$INSERT INTO change_request (entity, entity_id, kind, proposed, reason, status, requested_by, decided_by, decided_at)
     VALUES ('customer_site', (SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'), 'credit_terms', '{"credit_days":60}', 'Customer asked', 'approved', 2, 2, now())$q$);
SELECT pg_temp.ok('C11','The same change approved by the Owner saves',
  $q$INSERT INTO change_request (entity, entity_id, kind, proposed, reason, status, requested_by, decided_by, decided_at)
     VALUES ('customer_site', (SELECT id FROM customer_site WHERE plant_name='Bhosari Plant'), 'credit_terms', '{"credit_days":60}', 'Customer asked', 'approved', 2, 1, now())$q$);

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
