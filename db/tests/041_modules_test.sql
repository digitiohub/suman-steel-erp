-- Tests for db/schema/041 to 046: e-invoice and TDS, scrap and the customer's material, branch transfers, plate nesting, GSTR-2B. Invented demo data only; everything is rolled back.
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
INSERT INTO app_user (full_name) VALUES ('DEMO MX Owner'), ('DEMO MX Sales'), ('DEMO MX Stores'), ('DEMO MX Head'), ('DEMO MX Purchase');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO MX Owner' THEN 'owner' WHEN 'DEMO MX Sales' THEN 'sales' WHEN 'DEMO MX Stores' THEN 'stores_dispatch'
                                                      WHEN 'DEMO MX Head' THEN 'accounts_head' ELSE 'purchase' END
 WHERE u.full_name LIKE 'DEMO MX %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', pg_temp.uid('DEMO MX Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO MX Owner'), now() FROM hsn_code;
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('D2', 'TOOL', 'DEMO Die steel');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h;
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
CREATE FUNCTION pg_temp.prod(g text) RETURNS bigint LANGUAGE sql AS $$ SELECT p.id FROM erp.product p JOIN erp.grade gr ON gr.id = p.grade_id WHERE gr.code = g $$;
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack', 'DEMO Warehouse');
WITH c AS (INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO MX Dies', true, '27') RETURNING id),
     s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, no_limit, no_limit_approved_by) SELECT id, 1, 'Main', 'credit', 30, true, pg_temp.uid('DEMO MX Owner') FROM c RETURNING id)
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO Plot 1', 'Pune', '27', '411001' FROM s;
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days) VALUES ('DEMO MX Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45);
-- Two opening bars of 1000 mm: EN31 (valued at ₹95.50/kg) and D2.
INSERT INTO opening_stock_batch (company_id, source, note, created_by) VALUES (1, 'screen', 'DEMO MX', pg_temp.uid('DEMO MX Stores'));
INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, location, rack_id)
SELECT b.id, x.n, pg_temp.prod(x.g), 1, 1000, 15.413, 'main', (SELECT id FROM rack) FROM opening_stock_batch b, (VALUES (1, 'EN31'), (2, 'D2')) x(n, g);
SELECT set_config('erp.opening_approve', (SELECT id::text FROM opening_stock_batch), false);
UPDATE opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now();
SELECT opening_write_stock(id, created_by, current_date) FROM opening_stock_batch;
SELECT set_config('erp.opening_approve', '', false);
CREATE FUNCTION pg_temp.bar(g text) RETURNS bigint LANGUAGE sql AS $$ SELECT sp.id FROM erp.stock_piece sp WHERE sp.product_id = pg_temp.prod(g) AND sp.source = 'opening' $$;
-- A confirmed order: 2 pieces of EN31 × 300 mm.
INSERT INTO sales_order (company_id, customer_id, site_id, bill_address_id, ship_address_id, salesperson_id, order_date, verbal_by, internal_note, freight_terms, inter_state, created_by)
SELECT 1, s.customer_id, s.id, a.id, a.id, pg_temp.uid('DEMO MX Sales'), today_ist(), 'DEMO', 'MX1', 'to_pay', false, pg_temp.uid('DEMO MX Sales') FROM customer_site s JOIN address a ON a.customer_site_id = s.id;
INSERT INTO sales_order_line (order_id, line_no, grade_id, shape_code, product_id, dims, unit, quantity, weight_kg, rate, rate_basis)
SELECT o.id, 1, (SELECT id FROM grade WHERE code = 'EN31'), 'ROUND', pg_temp.prod('EN31'), '{"dia": "50", "length": "300"}', 'pcs', 2, 9.248, 180, 'per_kg' FROM sales_order o;
UPDATE sales_order o SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_at = now(), confirmed_by = pg_temp.uid('DEMO MX Sales'), delivery_date = today_ist() + 3
  FROM next_document_number('sales_order', 'sales_order', today_ist(), pg_temp.uid('DEMO MX Sales')) n;
CREATE FUNCTION pg_temp.line() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.sales_order_line $$;


-- ---------- scrap sold on a challan and invoice (042) ----------
CREATE FUNCTION pg_temp.ch(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.delivery_challan WHERE received_note = n $$;
CREATE FUNCTION pg_temp.newch(n text, k text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO erp.delivery_challan (company_id, kind, customer_site_id, delivery_address_id, challan_date, received_note, created_by) SELECT 1, k, s.id, a.id, erp.today_ist(), n, erp.actor_id() FROM erp.customer_site s JOIN erp.address a ON a.customer_site_id = s.id $$;
SELECT pg_temp.act('DEMO MX Stores');
INSERT INTO scrap_movement (family, kg, on_date, note, recorded_by) VALUES ('ALLOY', 100, today_ist(), 'DEMO weighed in', actor_id());
SELECT pg_temp.act('DEMO MX Owner');
UPDATE scrap_family SET hsn_id = (SELECT id FROM hsn_code WHERE code = '7228') WHERE code = 'ALLOY';
SELECT pg_temp.act('DEMO MX Sales');
SELECT pg_temp.ok('RM06', 'A scrap challan is made', $q$SELECT pg_temp.newch('S1', 'scrap'); INSERT INTO challan_scrap_line (challan_id, family, kg, rate) VALUES (pg_temp.ch('S1'), 'ALLOY', 120, 30)$q$);
SELECT pg_temp.refused('L16', 'Scrap waits for the Owner, and is never more than the scrap in stock', $q$SELECT challan_post(pg_temp.ch('S1'), actor_id())$q$, 'Owner');
SELECT pg_temp.act('DEMO MX Owner');
UPDATE delivery_challan SET owner_approved_by = actor_id() WHERE id = pg_temp.ch('S1');
SELECT pg_temp.act('DEMO MX Sales');
SELECT pg_temp.refused('RM06', 'More scrap than there is in stock is refused', $q$SELECT challan_post(pg_temp.ch('S1'), actor_id())$q$, '120.000 kg to sell, 100.000 kg in stock');
UPDATE challan_scrap_line SET kg = 60;
SELECT pg_temp.refused('RM06', 'A scrap line does not go on a sale challan', $q$SELECT pg_temp.newch('S2', 'sale'); INSERT INTO challan_scrap_line (challan_id, family, kg, rate) VALUES (pg_temp.ch('S2'), 'ALLOY', 1, 30)$q$, 'belongs on a scrap challan');
SELECT pg_temp.ok('RM06', 'The scrap challan is posted', $q$SELECT challan_post(pg_temp.ch('S1'), actor_id())$q$);
SELECT pg_temp.eq('RM06', 'Posting lowers the scrap stock', (SELECT kg FROM scrap_stock WHERE code = 'ALLOY'), 40.000);
SELECT pg_temp.eq('RM06', 'and makes the invoice by the kg: 60 × 30 + 18%', (SELECT (invoice_totals(id)).grand_total FROM sales_invoice WHERE challan_id = pg_temp.ch('S1')), 2124::numeric);
SELECT pg_temp.ok('L18', 'Cancelling the challan brings the scrap back', $q$SELECT challan_cancel(pg_temp.ch('S1'), 'DEMO not collected', actor_id())$q$);
SELECT pg_temp.eq('L18', 'The scrap stock is whole again', (SELECT kg FROM scrap_stock WHERE code = 'ALLOY'), 100.000);

-- ---------- the customer's own material (042) ----------
SELECT pg_temp.ok('CT13', 'Their bars are received on their challan', $q$INSERT INTO customer_material (company_id, customer_site_id, their_challan_no, received_on, created_by) SELECT 1, id, 'PP-77', today_ist(), actor_id() FROM customer_site;
  INSERT INTO customer_material_line (receipt_id, line_no, grade, size, pieces, weight_kg) SELECT id, 1, 'EN31', 'Dia 50 x 3000', 2, 92.480 FROM customer_material$q$);
SELECT pg_temp.eq('CT13', 'They are not our stock and have no value', (SELECT count(*) FROM stock_movement WHERE kind NOT IN ('opening')), 0::bigint);
SELECT pg_temp.refused('CT13', 'The same challan of theirs is not received twice', $q$INSERT INTO customer_material (company_id, customer_site_id, their_challan_no, received_on, created_by) SELECT 1, id, 'PP-77', today_ist(), actor_id() FROM customer_site$q$, 'customer_material_challan_uq');
SELECT pg_temp.act('DEMO MX Stores');
SELECT pg_temp.refused('CT13', 'The cut pieces and the leftover never weigh more than what came in', $q$UPDATE customer_material_line SET cut_size = '20 x 300', cut_pieces = 20, cut_kg = 92, left_kg = 1, charge = 1200, cut_by = actor_id(), cut_at = now()$q$, 'customer_material_line_kg');
SELECT pg_temp.ok('CT11', 'The cutting is recorded with its charge', $q$UPDATE customer_material_line SET cut_size = 'Dia 50 x 250', cut_pieces = 20, cut_kg = 77, left_kg = 14.5, charge = 1200, cut_by = actor_id(), cut_at = now()$q$);
SELECT pg_temp.act('DEMO MX Sales');
SELECT pg_temp.newch('M1', 'labour');
INSERT INTO challan_own_line (challan_id, material_id) SELECT pg_temp.ch('M1'), id FROM customer_material_line;
SELECT pg_temp.refused('CT11', 'Without a charge (and its SAC) for cutting it is not sent', $q$SELECT challan_post(pg_temp.ch('M1'), actor_id())$q$, 'Choose the charge');
SELECT pg_temp.refused('CT13', 'The same material is not on two challans', $q$SELECT pg_temp.newch('M2', 'labour'); INSERT INTO challan_own_line (challan_id, material_id) SELECT pg_temp.ch('M2'), id FROM customer_material_line$q$, 'already on another challan');
SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('998873', 'SAC', 'DEMO Cutting', 'verified', pg_temp.uid('DEMO MX Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO MX Owner'), now() FROM hsn_code WHERE code = '998873';
INSERT INTO charge (code, name, sac_id, applies_to) SELECT 'DEMO-CUT', 'DEMO Cutting', id, 'sales' FROM hsn_code WHERE code = '998873';
INSERT INTO sales_settings (company_id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM sales_settings);
UPDATE sales_settings SET cut_charge_id = (SELECT id FROM charge WHERE name = 'DEMO Cutting');
SELECT pg_temp.act('DEMO MX Sales');
SELECT pg_temp.ok('CT13', 'It goes back on a challan of its own', $q$SELECT challan_post(pg_temp.ch('M1'), actor_id())$q$);
SELECT pg_temp.eq('CT13', 'The invoice carries the cutting charge only', (SELECT (SELECT count(*) FROM sales_invoice_line WHERE invoice_id = i.id)::text || ' lines, ' || (invoice_totals(i.id)).grand_total FROM sales_invoice i WHERE challan_id = pg_temp.ch('M1')), '0 lines, 1416');
SELECT pg_temp.eq('CT13', 'and may be submitted without a material line', (SELECT invoice_problems(id) FROM sales_invoice WHERE challan_id = pg_temp.ch('M1')), '{}'::text[]);

-- ---------- e-invoice number (041) ----------
CREATE FUNCTION pg_temp.inv() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.sales_invoice WHERE challan_id = pg_temp.ch('M1') $$;
UPDATE sales_invoice SET status = 'submitted' WHERE id = pg_temp.inv() AND set_config('erp.user_id', pg_temp.uid('DEMO MX Head')::text, false) <> '';
SELECT pg_temp.act('DEMO MX Owner');
UPDATE sales_invoice SET status = 'posted' WHERE id = pg_temp.inv();
CREATE FUNCTION pg_temp.irn(at timestamptz) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('erp.invoice_irn', pg_temp.inv()::text, true); UPDATE erp.sales_invoice SET irn = repeat('a1', 32), irn_ack_no = '112010036563310', irn_ack_at = at WHERE id = pg_temp.inv() $$;
SELECT pg_temp.refused('I16', 'An unregistered customer''s invoice has no e-invoice number', $q$SELECT pg_temp.irn(now())$q$, 'Only a registered customer');
SELECT pg_temp.act('');
SET LOCAL session_replication_role = replica; UPDATE customer SET is_unregistered = false, gstin = pg_temp.gstin('27AAPCP9001K1Z'), pan = 'AAPCP9001K' WHERE legal_name = 'DEMO MX Dies'; SET LOCAL session_replication_role = origin;
SELECT pg_temp.act('DEMO MX Owner');
SELECT pg_temp.ok('I16', 'It is entered on a posted invoice', $q$SELECT pg_temp.irn(now() - interval '25 hours')$q$);
SELECT pg_temp.refused('I16', 'It is entered once', $q$UPDATE sales_invoice SET irn = repeat('b2', 32) WHERE id = pg_temp.inv()$q$, 'never changes');
SELECT pg_temp.refused('I22', 'After 24 hours the e-invoice is not cancelled: a credit note', $q$UPDATE sales_invoice SET status = 'cancelled', status_reason = 'DEMO' WHERE id = pg_temp.inv()$q$, 'older than 24 hours');

-- ---------- TDS on vendor bills (041) ----------
SELECT pg_temp.act('');
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code) SELECT 'DEMO MX Transport', ARRAY[list_entry_id('vendor_type', 'Transporter')], pg_temp.gstin('27AAPPT9001K1Z'), 'AAPPT9001K', '27';
CREATE FUNCTION pg_temp.tr() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = 'DEMO MX Transport' $$;
SET LOCAL session_replication_role = replica;   -- only the bills' figures matter here
INSERT INTO transporter_bill (company_id, transporter_id, bill_no, bill_date, lr_no, amount, gst_rate, status, approval, created_by)
SELECT 1, pg_temp.tr(), 'T' || n, today_ist(), 'LR' || n, amt, 5, 'posted', 'not_needed', pg_temp.uid('DEMO MX Head') FROM (VALUES (1, 20000), (2, 35000), (3, 30000), (4, 25000), (5, 1000)) v(n, amt);
INSERT INTO purchase_bill (company_id, kind, vendor_id, number, document_number_id, vendor_invoice_no, invoice_date, bill_date, due_date, status, supply_state, inter_state, created_by, submitted_by, submitted_at, posted_by, posted_at)
SELECT 1, 'material', (SELECT id FROM vendor WHERE legal_name = 'DEMO MX Alloys'), 'PV/T/' || n, (SELECT min(id) FROM document_number), 'V' || n, today_ist(), today_ist(), today_ist() + 30, 'posted', '27', false, 1, 1, now(), 2, now() FROM generate_series(1, 2) n;
INSERT INTO purchase_bill_charge (bill_id, charge_id, amount, add_to_landed) SELECT b.id, c.id, CASE b.number WHEN 'PV/T/1' THEN 4900000 ELSE 1000000 END, true FROM purchase_bill b, charge c WHERE b.number LIKE 'PV/T/%';
SET LOCAL session_replication_role = origin;
SELECT pg_temp.eq('X01', '194Q: only on the part of the year''s purchases above ₹50 lakh', (SELECT string_agg(number || ' ' || on_amount || ' ' || tds, ', ' ORDER BY number) FROM payable_tds WHERE section = '194Q'), 'PV/T/1 0 0.00, PV/T/2 900000.00 900.00');
SELECT pg_temp.eq('X01', '194C, an individual at 1%: a bill above ₹30,000; from ₹1 lakh in the year the earlier ones too', (SELECT string_agg(number || ' ' || tds, ', ' ORDER BY number) FROM payable_tds WHERE section = '194C'),
  'T1 0.00, T2 350.00, T3 0.00, T4 750.00, T5 10.00');
SELECT pg_temp.act('DEMO MX Head');
SELECT pg_temp.refused('X02', 'Only a transporter gives the declaration', $q$INSERT INTO transporter_declaration (vendor_id, declared_on, created_by) SELECT id, today_ist(), actor_id() FROM vendor WHERE legal_name = 'DEMO MX Alloys'$q$, 'Only a transporter');
SELECT pg_temp.ok('X02', 'A transporter with 10 trucks or fewer declares it', $q$INSERT INTO transporter_declaration (vendor_id, declared_on, created_by) VALUES (pg_temp.tr(), today_ist(), actor_id())$q$);
SELECT pg_temp.eq('X02', 'With the declaration and the PAN there is no TDS', (SELECT sum(tds) FROM payable_tds WHERE section = '194C'), 0.00);
-- X03: an MSME bill is marked when its days are over.
SELECT pg_temp.act('');
UPDATE vendor SET msme_udyam = 'UDYAM-MH-19-0000001', msme_size = 'micro', msme_activity = 'services', credit_days = 0 WHERE id = pg_temp.tr();
SELECT pg_temp.eq('X03', 'An MSME bill of today is not late', (SELECT bool_or(msme_late) FROM payable_due WHERE vendor_id = pg_temp.tr()), false);
SET LOCAL session_replication_role = replica; UPDATE transporter_bill SET bill_date = today_ist() - 16 WHERE bill_no = 'T1'; SET LOCAL session_replication_role = origin;
SELECT pg_temp.eq('X03', 'After 15 days it is', (SELECT string_agg(number, ',') FROM payable_due WHERE msme_late), 'T1');

-- ---------- branch transfer (043) ----------
SELECT pg_temp.eq('BT01', 'Every rack of today stands in the main godown', (SELECT count(*) FROM rack r JOIN branch b ON b.id = r.branch_id WHERE NOT b.is_main), 0::bigint);
SELECT pg_temp.act('DEMO MX Sales');
SELECT pg_temp.refused('BT01', 'Only an Owner adds a branch', $q$INSERT INTO branch (company_id, name, address, state_code, gstin) SELECT 1, 'DEMO Vasai', 'DEMO Plot 4', '27', gstin FROM company$q$, 'permission');
SELECT pg_temp.act('DEMO MX Owner');
INSERT INTO branch (company_id, name, address, state_code, gstin) SELECT 1, 'DEMO Vasai', 'DEMO Plot 4', '27', gstin FROM company;
INSERT INTO branch (company_id, name, address, state_code, gstin) SELECT 1, 'DEMO Surat', 'DEMO Plot 5', '24', pg_temp.gstin('24AAPCP9001K1Z');
CREATE FUNCTION pg_temp.br(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.branch WHERE name = n $$;
INSERT INTO rack (company_id, code, name, area, branch_id) VALUES (1, 'V/R1', 'DEMO Vasai rack', 'DEMO Vasai', pg_temp.br('DEMO Vasai'));
SELECT pg_temp.refused('BT03', 'A rack with stock on it does not change its branch', $q$UPDATE rack SET branch_id = pg_temp.br('DEMO Vasai') WHERE code = 'W-A/R01/C1'$q$, 'branch transfer');
SELECT pg_temp.act('DEMO MX Stores');
SELECT pg_temp.act('DEMO MX Sales');
INSERT INTO branch_transfer (company_id, from_branch, to_branch, note, created_by) VALUES (1, main_branch(), pg_temp.br('DEMO Vasai'), 'T1', actor_id()), (1, main_branch(), pg_temp.br('DEMO Surat'), 'T2', actor_id());
CREATE FUNCTION pg_temp.t(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.branch_transfer WHERE note = n $$;
SELECT pg_temp.refused('BT05', 'An empty transfer does not leave', $q$SELECT branch_transfer_dispatch(pg_temp.t('T1'), actor_id())$q$, 'Add at least one bar');
INSERT INTO branch_transfer_line (transfer_id, piece_id) VALUES (pg_temp.t('T1'), pg_temp.bar('EN31')), (pg_temp.t('T1'), pg_temp.bar('D2'));
SELECT pg_temp.eq('BT05', 'A bar on a transfer is reserved', piece_free(pg_temp.bar('EN31')), false);
SELECT pg_temp.refused('BT05', 'It is not put on another transfer', $q$INSERT INTO branch_transfer_line (transfer_id, piece_id) VALUES (pg_temp.t('T2'), pg_temp.bar('EN31'))$q$, 'not free');
SELECT pg_temp.refused('BT07', 'Without a rate the value is not known: the e-way bill number is entered', $q$SELECT branch_transfer_dispatch(pg_temp.t('T1'), actor_id())$q$, 'no rate yet');
UPDATE branch_transfer SET eway_bill_no = '123456789012' WHERE id = pg_temp.t('T1');
SELECT pg_temp.ok('BT05', 'The transfer leaves', $q$SELECT branch_transfer_dispatch(pg_temp.t('T1'), actor_id())$q$);
SELECT pg_temp.eq('BT07', 'It has a number of its own series', (SELECT number ~ '^BT/' FROM branch_transfer WHERE id = pg_temp.t('T1')), true);
SELECT pg_temp.eq('BT05', 'On the road the bars are in transit, in no branch''s stock', (SELECT string_agg(DISTINCT location, ',') FROM stock_balance WHERE piece_id IN (pg_temp.bar('EN31'), pg_temp.bar('D2'))), 'in_transit');
SELECT pg_temp.refused('BT06', 'A transfer that has left is not cancelled', $q$UPDATE branch_transfer SET status = 'cancelled', status_reason = 'DEMO' WHERE id = pg_temp.t('T1')$q$, 'not cancelled');
SELECT pg_temp.refused('BT06', 'A bar is received onto a rack of the branch', $q$SELECT branch_transfer_receive((SELECT id FROM branch_transfer_line WHERE piece_id = pg_temp.bar('EN31')), (SELECT id FROM rack WHERE code = 'W-A/R01/C1'), actor_id())$q$, 'rack of the branch');
SELECT pg_temp.ok('BT06', 'One bar is received', $q$SELECT branch_transfer_receive((SELECT id FROM branch_transfer_line WHERE piece_id = pg_temp.bar('EN31')), (SELECT id FROM rack WHERE code = 'V/R1'), actor_id())$q$);
SELECT pg_temp.eq('BT06', 'The missing bar stays in transit and the transfer open', (SELECT t.status || ' ' || piece_location(pg_temp.bar('D2')) FROM branch_transfer t WHERE t.id = pg_temp.t('T1')), 'in_transit in_transit');
SELECT branch_transfer_receive((SELECT id FROM branch_transfer_line WHERE piece_id = pg_temp.bar('D2')), (SELECT id FROM rack WHERE code = 'V/R1'), actor_id());
SELECT pg_temp.eq('BT06', 'The last bar closes it', (SELECT status FROM branch_transfer WHERE id = pg_temp.t('T1')), 'received');
SELECT pg_temp.eq('BT03', 'The bars now stand in the branch', piece_branch(pg_temp.bar('EN31')), pg_temp.br('DEMO Vasai'));
SELECT pg_temp.refused('BT02', 'A branch with another GSTIN waits for the CA', $q$SELECT branch_transfer_dispatch(pg_temp.t('T2'), actor_id())$q$, 'another GSTIN');

-- ---------- plate nesting (044) ----------
SELECT pg_temp.act('');
UPDATE shape SET min_usable_mm = 100, min_usable_width_mm = 50 WHERE code = 'PLATE';
INSERT INTO product (grade_id, shape_code, thickness_mm, hsn_id, nesting) SELECT g.id, 'PLATE', 20, h.id, true FROM grade g, hsn_code h WHERE g.code = 'D2' AND h.code = '7228';
CREATE FUNCTION pg_temp.pl() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE shape_code = 'PLATE' $$;
INSERT INTO opening_stock_batch (company_id, source, note, created_by) VALUES (1, 'screen', 'PLATE', pg_temp.uid('DEMO MX Stores'));
CREATE FUNCTION pg_temp.ob() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.opening_stock_batch WHERE note = 'PLATE' $$;
INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, width_mm, weight_kg, location, rack_id) SELECT pg_temp.ob(), 1, pg_temp.pl(), 1, 1000, 500, 78.500, 'main', (SELECT id FROM rack WHERE code = 'W-A/R01/C1');
SELECT set_config('erp.opening_approve', pg_temp.ob()::text, false);
UPDATE opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now() WHERE id = pg_temp.ob();
SELECT opening_write_stock(id, created_by, current_date) FROM opening_stock_batch WHERE id = pg_temp.ob();
SELECT set_config('erp.opening_approve', '', false);
CREATE FUNCTION pg_temp.plate() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.stock_piece WHERE product_id = pg_temp.pl() AND source = 'opening' $$;
INSERT INTO sales_order (company_id, customer_id, site_id, bill_address_id, ship_address_id, salesperson_id, order_date, verbal_by, internal_note, freight_terms, inter_state, created_by)
SELECT 1, s.customer_id, s.id, a.id, a.id, pg_temp.uid('DEMO MX Sales'), today_ist(), 'DEMO', 'N1', 'to_pay', false, pg_temp.uid('DEMO MX Sales') FROM customer_site s JOIN address a ON a.customer_site_id = s.id;
INSERT INTO sales_order_line (order_id, line_no, grade_id, shape_code, product_id, dims, unit, quantity, weight_kg, rate, rate_basis)
SELECT o.id, 1, (SELECT id FROM grade WHERE code = 'D2'), 'PLATE', pg_temp.pl(), '{"thickness": "20", "width": "200", "length": "200"}', 'pcs', 4, 25.120, 180, 'per_kg' FROM sales_order o WHERE internal_note = 'N1';
UPDATE sales_order o SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_at = now(), confirmed_by = pg_temp.uid('DEMO MX Sales'), delivery_date = today_ist() + 3
  FROM next_document_number('sales_order', 'sales_order', today_ist(), pg_temp.uid('DEMO MX Sales')) n WHERE internal_note = 'N1';
CREATE FUNCTION pg_temp.nl() RETURNS bigint LANGUAGE sql AS $$ SELECT l.id FROM erp.sales_order_line l JOIN erp.sales_order o ON o.id = l.order_id WHERE o.internal_note = 'N1' $$;
SELECT pg_temp.act('DEMO MX Stores');
SELECT pg_temp.refused('CT12', 'A nesting plate is not cut without a nest', $q$INSERT INTO cutting_job (company_id, order_line_id, piece_id, machine_id, cut_length_mm, cut_width_mm, pieces, kerf_mm, planned_by) VALUES (1, pg_temp.nl(), pg_temp.plate(), 1, 200, 200, 1, 0, actor_id())$q$, 'only from a saved nest');
CREATE FUNCTION pg_temp.nest(lay jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN
  INSERT INTO erp.plate_nest (company_id, piece_id, machine_id, gap_mm, margin_mm, layout, used_pct, operator_id, created_by) VALUES (1, pg_temp.plate(), 1, 3, 5, lay, 30, erp.actor_id(), erp.actor_id()) RETURNING id INTO n;
  PERFORM erp.nest_save(n, jsonb_build_array(jsonb_build_object('part_no', 1, 'order_line_id', pg_temp.nl(), 'form', 'circle', 'length_mm', 200, 'width_mm', 200, 'quantity', 2),
                                             jsonb_build_object('part_no', 2, 'order_line_id', pg_temp.nl(), 'form', 'ring', 'length_mm', 200, 'width_mm', 200, 'inner_mm', 100, 'quantity', 1)));
END $$;
SELECT pg_temp.refused('CT12', 'Parts that overlap are refused', $q$SELECT pg_temp.nest('[{"part":1,"x":5,"y":5,"w":200,"h":200},{"part":1,"x":100,"y":5,"w":200,"h":200},{"part":2,"x":411,"y":5,"w":200,"h":200}]')$q$, 'too close');
SELECT pg_temp.refused('CT12', 'A part outside the plate is refused', $q$SELECT pg_temp.nest('[{"part":1,"x":5,"y":5,"w":200,"h":200},{"part":1,"x":208,"y":5,"w":200,"h":200},{"part":2,"x":900,"y":5,"w":200,"h":200}]')$q$, 'outside the plate');
SELECT pg_temp.refused('CT12', 'A part that is not laid out is refused', $q$SELECT pg_temp.nest('[{"part":1,"x":5,"y":5,"w":200,"h":200},{"part":2,"x":411,"y":5,"w":200,"h":200}]')$q$, 'not laid out 2 times');
SELECT pg_temp.ok('CT12', 'A good nest is saved', $q$SELECT pg_temp.nest('[{"part":1,"x":5,"y":5,"w":200,"h":200},{"part":1,"x":208,"y":5,"w":200,"h":200},{"part":2,"x":411,"y":5,"w":200,"h":200}]')$q$);
SELECT pg_temp.eq('CT12', 'Its plate is taken', piece_free(pg_temp.plate()), false);
SELECT pg_temp.eq('CT12', 'The worked-out weight follows the form: a Ø200 circle, a ring of 100 inside', (SELECT string_agg(nest_part_kg(id)::text, ' ' ORDER BY part_no) FROM plate_nest_part), '4.932 3.699');
SELECT pg_temp.refused('CT09', 'Every part is weighed', $q$SELECT nest_weigh((SELECT max(id) FROM plate_nest), '{"1": ["4.9"], "2": ["3.7"]}', '[]', 0, actor_id())$q$, 'weigh every piece');
SELECT pg_temp.ok('CT09', 'The nest is weighed', $q$SELECT nest_weigh((SELECT max(id) FROM plate_nest), '{"1": ["4.900", "4.950"], "2": ["3.700"]}', '[{"length": 380, "width": 490, "kg": 29.200}, {"length": 400, "width": 30, "kg": 3.750}]', 30.5, actor_id())$q$);
SELECT pg_temp.eq('CT10', 'The plate is used up; its parts and the remnant are in stock', (SELECT string_agg(sp.source || ' ' || b.weight_kg, ', ' ORDER BY sp.id) FROM stock_piece sp JOIN stock_balance b ON b.piece_id = sp.id WHERE sp.product_id = pg_temp.pl()), 'cut 4.900, cut 4.950, cut 3.700, remnant 29.200');
SELECT pg_temp.eq('CT10', 'What came out and what is lost add up to the plate', (SELECT sum(cut_kg + remnant_kg + scrap_kg + loss_kg)::text || ' of ' || sum(bar_kg) FROM cutting_job WHERE nest_id IS NOT NULL), '78.500 of 78.500');
SELECT pg_temp.eq('RM02', 'A leftover smaller than usable is scrap, with the skeleton', (SELECT sum(scrap_kg) FROM cutting_job WHERE nest_id IS NOT NULL), 34.250);

-- ---------- GSTR-2B (045) ----------
SELECT pg_temp.act('');
INSERT INTO gstr2b_import (company_id, month, file_name, imported_by) VALUES (1, date_trunc('month', today_ist())::date, 'demo.xlsx', pg_temp.uid('DEMO MX Head'));
INSERT INTO gstr2b_row (import_id, gstin, supplier, invoice_no, invoice_date, taxable, igst, cgst, sgst)
SELECT i.id, v.gstin, 'DEMO MX Alloys', x.n, today_ist(), x.t, 0, x.g, x.g FROM gstr2b_import i, vendor v, (VALUES ('v 1', 4900000, 441000), ('NOBILL', 100, 9)) x(n, t, g) WHERE v.legal_name = 'DEMO MX Alloys';
SELECT pg_temp.eq('RP03', 'Matched, with no bill, and not on the portal', (SELECT string_agg(result || ' ' || invoice_no, ', ' ORDER BY invoice_no) FROM gstr2b_check(date_trunc('month', today_ist())::date) WHERE gstin IS NOT NULL), 'no_bill NOBILL, matched v 1, not_on_portal V2');
SELECT pg_temp.refused('RP03', 'An imported file is never changed', $q$UPDATE gstr2b_row SET taxable = 1$q$, 'never changed');

-- ---------- the reasons of a purchase bill (046) ----------
SELECT pg_temp.eq('B09', 'Every reason a bill cannot go forward is said in words', array_to_string(bill_problems(0, 'expense', (SELECT id FROM vendor WHERE legal_name = 'DEMO MX Alloys'), today_ist() + 2, today_ist(), '27', false), ' '),
  'The invoice date is after the voucher date (B09). The invoice date is in the future (B09). The bill has no lines.');

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, CASE WHEN ok THEN '' ELSE detail END AS detail FROM t_result ORDER BY n;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM t_result WHERE NOT ok) THEN RAISE EXCEPTION '041 tests failed'; END IF; END $$;
ROLLBACK;
