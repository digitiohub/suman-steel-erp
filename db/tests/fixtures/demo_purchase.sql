-- DEMO DATA ONLY — loaded by `npm run demo:load` after the parties, tax and products, in the same
-- transaction, never on a real server (see docs/ops/demo_data.md). Phase 3a: purchase requisitions and
-- purchase orders on the DEMO vendors and products, in several statuses.
--
--   2 more vendors: DEMO Mumbai Alloys Pvt Ltd (supplier in Maharashtra: CGST + SGST) and DEMO Konkan Steel
--   Traders (supplier on purchase hold, V09). DEMO Gujarat Steel Mills (Gujarat) gives IGST.
--   4 requisitions: PR/…/0001 partly ordered, PR/…/0002 submitted (nothing ordered yet), PR/…/0003 closed,
--   and one draft (no number).
--   5 purchase orders: PO/…/0001 sent (Gujarat, IGST), PO/…/0002 partially received (a GRN of step 3b is
--   simulated), PO/…/0003 confirmed and waiting for the Owner's approval (above the ₹5 lakh limit),
--   PO/…/0004 cancelled, and one draft (no number).
-- Dates are worked out from the day the demo is loaded, so the orders always look current.

SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

-- ---------- two more suppliers ----------
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days, purchase_hold, purchase_hold_reason)
VALUES ('DEMO Mumbai Alloys Pvt Ltd', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AAKCM9106F1ZD', 'AAKCM9106F', '27', 45, false, NULL),
       ('DEMO Konkan Steel Traders', ARRAY[list_entry_id('vendor_type', 'Supplier')], '27AALFK9107G1Z5', 'AALFK9107G', '27', 30, true, 'DEMO repeated short supply');
INSERT INTO address (vendor_id, kind, is_default, line1, city, state_code, pincode)
SELECT v.id, 'billing', true, a.line1, a.city, '27', a.pin
  FROM vendor v JOIN (VALUES ('DEMO Mumbai Alloys Pvt Ltd', 'Gala 14, Steel Market, Kalamboli', 'Navi Mumbai', '410218'),
                             ('DEMO Konkan Steel Traders', 'Shop 3, MIDC Road', 'Ratnagiri', '415639')) a(name, line1, city, pin) ON a.name = v.legal_name;
INSERT INTO contact (vendor_id, name, designation_id, mobile, whatsapp, email, is_primary)
SELECT v.id, c.name, list_entry_id('contact_designation', 'Sales'), c.mobile, c.mobile, c.email, true
  FROM vendor v JOIN (VALUES ('DEMO Mumbai Alloys Pvt Ltd', 'DEMO Alloys Desk', '9000000003', 'alloys@example.test'),
                             ('DEMO Konkan Steel Traders', 'DEMO Konkan Desk', '9000000004', NULL)) c(vname, name, mobile, email) ON c.vname = v.legal_name;

CREATE TEMP TABLE demo_ids (k text PRIMARY KEY, id bigint) ON COMMIT DROP;
CREATE FUNCTION pg_temp.loader() RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = 'DEMO Data Loader' $$;
CREATE FUNCTION pg_temp.prod(l text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE erp.product_label(id) = l $$;
CREATE FUNCTION pg_temp.ven(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = n $$;
CREATE FUNCTION pg_temp.id(k text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM demo_ids WHERE demo_ids.k = $1 $$;

-- A requisition with its lines (product label, quantity, unit, days until required).
CREATE FUNCTION pg_temp.requisition(k text, note text, lines jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE rid bigint; l jsonb; n int := 0;
BEGIN
  INSERT INTO erp.purchase_requisition (company_id, created_by, note) VALUES ((SELECT min(id) FROM erp.company), pg_temp.loader(), note) RETURNING id INTO rid;
  INSERT INTO demo_ids VALUES (k, rid);
  FOR l IN SELECT * FROM jsonb_array_elements(lines) LOOP
    n := n + 1;
    INSERT INTO erp.purchase_requisition_line (requisition_id, line_no, product_id, quantity, unit, required_by)
    VALUES (rid, n, pg_temp.prod(l->>0), (l->>1)::numeric, l->>2, current_date + (l->>3)::int);
    INSERT INTO demo_ids VALUES (k || '.' || n, currval('erp.purchase_requisition_line_id_seq'));
  END LOOP;
END $$;
CREATE FUNCTION pg_temp.submit(k text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d erp.document_number;
BEGIN
  d := erp.next_document_number('purchase_requisition', 'purchase_requisition', current_date, pg_temp.loader());
  UPDATE erp.purchase_requisition SET status = 'submitted', number = d.formatted, document_number_id = d.id, requisition_date = current_date,
         submitted_by = pg_temp.loader(), submitted_at = now() WHERE id = pg_temp.id(k);
END $$;

-- An order with its lines: product, requisition line key or null, quantity, unit, length, rate, basis.
CREATE FUNCTION pg_temp.po(k text, vendor_name text, freight text, mtc boolean, lines jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE oid_ bigint; l jsonb; n int := 0; v erp.vendor;
BEGIN
  SELECT * INTO v FROM erp.vendor x WHERE x.legal_name = vendor_name;
  INSERT INTO erp.purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, mtc_required, created_by, inter_state)
  VALUES ((SELECT min(id) FROM erp.company), v.id, current_date, erp.next_working_day(current_date), v.credit_days, freight, mtc, pg_temp.loader(), false) RETURNING id INTO oid_;
  INSERT INTO demo_ids VALUES (k, oid_);
  FOR l IN SELECT * FROM jsonb_array_elements(lines) LOOP
    n := n + 1;
    INSERT INTO erp.purchase_order_line (po_id, line_no, product_id, requisition_line_id, quantity, unit, length_mm, weight_kg, rate, rate_basis, hsn_id, hsn_rate_id, gst_rate)
    SELECT oid_, n, p.id, pg_temp.id(l->>1), (l->>2)::numeric, l->>3, (l->>4)::numeric,
           erp.line_weight_kg(p.id, l->>3, (l->>2)::numeric, (l->>4)::numeric), (l->>5)::numeric, l->>6, p.hsn_id,
           erp.gst_rate_line_on(p.hsn_id, current_date), erp.gst_rate_on(p.hsn_id, current_date)
      FROM erp.product p WHERE p.id = pg_temp.prod(l->>0);
  END LOOP;
END $$;
CREATE FUNCTION pg_temp.confirm(k text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d erp.document_number; total numeric; lim numeric;
BEGIN
  SELECT grand_total INTO total FROM erp.po_totals(pg_temp.id(k));
  SELECT po_approval_limit INTO lim FROM erp.purchase_settings;
  d := erp.next_document_number('purchase_order', 'purchase_order', current_date, pg_temp.loader());
  UPDATE erp.purchase_order SET status = 'confirmed', number = d.formatted, document_number_id = d.id, confirmed_by = pg_temp.loader(), confirmed_at = now(),
         approval = CASE WHEN total > lim THEN 'pending' ELSE 'not_needed' END WHERE id = pg_temp.id(k);
END $$;

-- ---------- requisitions ----------
SELECT pg_temp.requisition('PR1', 'DEMO Stock for EN31 and P20 bars', '[["EN31 Round Ø50", "1000", "kg", 7], ["P20 Flat 100 × 50", "500", "kg", 10]]');
SELECT pg_temp.submit('PR1');
SELECT pg_temp.requisition('PR2', 'DEMO Plates and blocks for next month', '[["D2 Plate 20 thick", "800", "kg", 14], ["P20 Block 200 × 100", "6", "pcs", 14]]');
SELECT pg_temp.submit('PR2');
SELECT pg_temp.requisition('PR3', 'DEMO Hex bars (no longer needed)', '[["EN31 Hex AF 20", "200", "kg", 5]]');
SELECT pg_temp.submit('PR3');
UPDATE purchase_requisition_line SET closed_qty = quantity WHERE requisition_id = pg_temp.id('PR3');
UPDATE purchase_requisition SET status = 'closed', status_reason = 'DEMO customer cancelled the job', closed_by = pg_temp.loader(), closed_at = now() WHERE id = pg_temp.id('PR3');
SELECT pg_temp.requisition('PR4', 'DEMO Inconel for a trial (draft)', '[["INCONEL 718 Round Ø40", "50", "kg", 21]]');

-- ---------- purchase orders ----------
-- PO 1: 600 kg of PR1's EN31 from Gujarat (IGST), sent on WhatsApp.
SELECT pg_temp.po('PO1', 'DEMO Gujarat Steel Mills Pvt Ltd', 'to_pay', true, '[["EN31 Round Ø50", "PR1.1", "600", "kg", null, "95.50", "per_kg"]]');
SELECT pg_temp.confirm('PO1');
INSERT INTO purchase_order_send (po_id, revision, via, sent_at, note, recorded_by) VALUES (pg_temp.id('PO1'), 0, 'whatsapp', now(), 'DEMO sent to the mills sales desk', pg_temp.loader());
UPDATE purchase_order SET status = 'sent', sent_at = now(), sent_by = pg_temp.loader(), sent_via = 'whatsapp' WHERE id = pg_temp.id('PO1');

-- PO 2: all 500 kg of PR1's P20 flat from Mumbai (CGST + SGST); 200 kg already received (step 3b's GRN, simulated).
SELECT pg_temp.po('PO2', 'DEMO Mumbai Alloys Pvt Ltd', 'paid', false, '[["P20 Flat 100 × 50", "PR1.2", "500", "kg", null, "182.00", "per_kg"]]');
SELECT pg_temp.confirm('PO2');
UPDATE purchase_order SET status = 'sent', sent_at = now(), sent_by = pg_temp.loader(), sent_via = 'email' WHERE id = pg_temp.id('PO2');
INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by) VALUES (pg_temp.id('PO2'), 0, 'email', now(), pg_temp.loader());
SELECT set_config('erp.grn_posting', 'on', true);
UPDATE purchase_order_line SET received_qty = 200 WHERE po_id = pg_temp.id('PO2');
UPDATE purchase_order SET status = 'partially_received' WHERE id = pg_temp.id('PO2');
SELECT set_config('erp.grn_posting', '', true);

-- PO 3: a large order (10 bars of EN31 Ø50 and 3000 kg of D2 plate), above ₹5 lakh: waits for the Owner.
SELECT pg_temp.po('PO3', 'DEMO Mumbai Alloys Pvt Ltd', 'paid', true,
  '[["EN31 Round Ø50", null, "10", "bar", "5500", "96.00", "per_kg"], ["D2 Plate 20 thick", null, "3000", "kg", null, "165.00", "per_kg"]]');
SELECT pg_temp.confirm('PO3');

-- PO 4: cancelled (it took nothing from a requisition).
SELECT pg_temp.po('PO4', 'DEMO Gujarat Steel Mills Pvt Ltd', 'ex_works', false, '[["SS 304 Seamless tube OD 50 × 5 wall", null, "120", "m", null, "410.00", "per_metre"]]');
SELECT pg_temp.confirm('PO4');
UPDATE purchase_order SET status = 'cancelled', status_reason = 'DEMO vendor could not deliver in time' WHERE id = pg_temp.id('PO4');

-- PO 5: a draft, rate not yet settled (O01: the rate starts blank).
SELECT pg_temp.po('PO5', 'DEMO Mumbai Alloys Pvt Ltd', 'paid', false, '[["EN31 Hex AF 20", null, "150", "kg", null, null, "per_kg"]]');

SELECT set_config('erp.reason', '', true);
