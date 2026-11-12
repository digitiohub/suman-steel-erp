-- DEMO DATA ONLY — loaded by `npm run demo:load` after the purchase orders, in the same transaction, never on a
-- real server (see docs/ops/demo_data.md). Phase 3b1: racks, goods receipts (GRN), stock pieces and opening stock.
--
--   6 racks in two warehouses and a QC bay (Q11).
--   3 GRNs: GRN/…/0001 posted — 200 kg of the 500 kg P20 flat of PO/…/0002 (the rest still to come);
--           GRN/…/0002 posted against a draft order without rates (INCONEL 718): the stock waits as "Rate pending" (N04);
--           a GRN of 640 kg EN31 against the 600 kg of PO/…/0001 — 6.7% more than ordered, above the 5% Purchase
--           may accept: waiting for an Owner (O14).
--   Opening stock (N11), approved by an Owner: bars, a plate, a block, a bundle of rings and a tube, some with the
--   heat number or MTC missing.
-- Every piece gets its number: product code + running number (P-00001/0001 …, Q01). Weights are exact decimals.

SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

-- ---------- racks (Q11) ----------
INSERT INTO rack (company_id, code, name, area, created_by)
SELECT (SELECT min(id) FROM company), r.code, r.name, r.area, pg_temp.loader()
  FROM (VALUES ('W-A/R01/C1', 'DEMO Rack 1, column 1 (round bars)', 'DEMO Warehouse A'),
               ('W-A/R01/C2', 'DEMO Rack 1, column 2 (round bars)', 'DEMO Warehouse A'),
               ('W-A/R02/C1', 'DEMO Rack 2, column 1 (flats and hex)', 'DEMO Warehouse A'),
               ('W-B/R01/C1', 'DEMO Plate stand 1', 'DEMO Warehouse B'),
               ('W-B/BIN-03', 'DEMO Bin 3 (rings and small pieces)', 'DEMO Warehouse B'),
               ('W-B/QC', 'DEMO QC bay', 'DEMO Warehouse B')) AS r(code, name, area);
CREATE FUNCTION pg_temp.rack(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.rack WHERE code = c $$;

-- A ring product, so that the demo shows a fixed size counted in pieces (a bundle, Q01).
INSERT INTO product (grade_id, shape_code, od_mm, id_mm, height_mm, hsn_id)
SELECT g.id, 'RING', 200, 100, 50, h.id FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';

-- A draft order without rates (sent before the rate is final, N04), whose goods arrive before the rate is agreed.
SELECT pg_temp.po('PO6', 'DEMO Gujarat Steel Mills Pvt Ltd', 'to_pay', true, '[["INCONEL 718 Round Ø40", null, "60", "kg", null, null, null]]');

-- ---------- GRNs ----------
-- A GRN with one line from an order line (key.line), its weights and its pieces [length, rack, measured].
CREATE FUNCTION pg_temp.grn(k text, vendor_name text, challan text, po_key text, vendor_kg numeric, actual_kg numeric, heat text, pieces jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE gid bigint; lid bigint; pol erp.purchase_order_line; p jsonb; n int := 0;
BEGIN
  SELECT * INTO pol FROM erp.purchase_order_line WHERE po_id = pg_temp.id(po_key) AND line_no = 1;
  INSERT INTO erp.grn (company_id, grn_date, vendor_id, challan_no, challan_date, note, created_by)
  VALUES ((SELECT min(id) FROM erp.company), current_date, pg_temp.ven(vendor_name), challan, current_date, NULL, pg_temp.loader()) RETURNING id INTO gid;
  INSERT INTO demo_ids VALUES (k, gid);
  INSERT INTO erp.grn_line (grn_id, line_no, po_line_id, product_id, unit, rate_basis, rate, location, split_mode, vendor_weight_kg, actual_weight_kg, heat_no)
  VALUES (gid, 1, pol.id, pol.product_id, pol.unit, pol.rate_basis, pol.rate, 'main', 'length', vendor_kg, actual_kg, heat) RETURNING id INTO lid;
  FOR p IN SELECT * FROM jsonb_array_elements(pieces) LOOP
    n := n + 1;
    INSERT INTO erp.grn_piece (grn_line_id, seq, pieces, length_mm, length_measured, rack_id)
    VALUES (lid, n, 1, (p->>0)::numeric, (p->>2)::boolean, pg_temp.rack(p->>1));
  END LOOP;
END $$;
-- Posting, as the server does it: the reviewed version, the GRN number, the pieces and their movements (O09).
CREATE FUNCTION pg_temp.post_grn(k text, po_note text DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d erp.document_number; gid bigint := pg_temp.id(k);
BEGIN
  PERFORM erp.require_reviewed('grn', gid, erp.review_version('grn', gid));
  PERFORM set_config('erp.grn_post', gid::text, true);
  d := erp.next_document_number('grn', 'grn', current_date, pg_temp.loader());
  UPDATE erp.grn SET status = 'posted', number = d.formatted, document_number_id = d.id, posted_by = pg_temp.loader(), posted_at = now(),
         submitted_by = pg_temp.loader(), submitted_at = now() WHERE id = gid;
  PERFORM erp.grn_write_stock(gid, pg_temp.loader(), current_date);
  IF po_note IS NOT NULL THEN UPDATE erp.grn SET po_note = post_grn.po_note WHERE id = gid; END IF;
  PERFORM set_config('erp.grn_post', '', true);
  PERFORM set_config('erp.reviewed', '', true);
END $$;

-- GRN 1: 200 kg of the P20 flat of PO 2 (part of 500 kg): a bar of 3000 mm (the mill length, Nominal) and one measured at 2100 mm.
SELECT pg_temp.grn('GRN1', 'DEMO Mumbai Alloys Pvt Ltd', 'DEMO-MA/1187', 'PO2', 201.000, 200.000, 'DEMO-H4471',
  '[["3000", "W-A/R02/C1", false], ["2100", "W-A/R02/C1", true]]');
SELECT pg_temp.post_grn('GRN1');

-- GRN 2: the INCONEL of the draft order without rates arrives: posted, stock value "Rate pending" until the order is confirmed (N04).
SELECT pg_temp.grn('GRN2', 'DEMO Gujarat Steel Mills Pvt Ltd', 'DEMO-GSM/552', 'PO6', 59.000, 59.200, 'DEMO-IN-0907',
  '[["3000", "W-A/R01/C2", false], ["3000", "W-A/R01/C2", false]]');
SELECT pg_temp.post_grn('GRN2', 'the draft order: received — rate pending. The stock value fills in when the rates are entered and the order is confirmed (N04).');

-- GRN 3: 640 kg of EN31 Ø50 against the 600 kg of PO 1 — 6.7% over: waits for an Owner (O14).
SELECT pg_temp.grn('GRN3', 'DEMO Gujarat Steel Mills Pvt Ltd', 'DEMO-GSM/561', 'PO1', 640.000, 640.000, 'DEMO-H5120',
  '[["6000", "W-A/R01/C1", false], ["6000", "W-A/R01/C1", false], ["6000", "W-A/R01/C1", false], ["6000", "W-A/R01/C1", false], ["6000", "W-A/R01/C1", false], ["6000", "W-A/R01/C1", false], ["5200", "W-A/R01/C1", true]]');
UPDATE grn SET status = 'waiting', submitted_by = pg_temp.loader(), submitted_at = now(), over_approval = 'pending' WHERE id = pg_temp.id('GRN3');

-- ---------- opening stock (N11), approved by an Owner ----------
INSERT INTO opening_stock_batch (company_id, source, note, created_by)
VALUES ((SELECT min(id) FROM company), 'screen', 'DEMO stock counted in the godown on the first day', pg_temp.loader());
INSERT INTO demo_ids VALUES ('OB1', currval('erp.opening_stock_batch_id_seq'));
INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, width_mm, weight_kg, rate, location, rack_id, heat_no, mtc_ref)
SELECT pg_temp.id('OB1'), r.n, pg_temp.prod(r.product), r.pieces, r.len, r.wid, r.kg, r.rate, r.loc, pg_temp.rack(r.rack), r.heat, r.mtc
  FROM (VALUES (1, 'EN31 Round Ø50', 1, 4200::numeric, NULL::numeric, 64.730::numeric, 92.50::numeric, 'main', 'W-A/R01/C2', 'DEMO-H3990', 'DEMO-MTC-3990'),
               (2, 'EN31 Round Ø50', 1, 1850, NULL, 28.510, 92.50, 'main', 'W-A/R01/C2', NULL, NULL),
               (3, 'EN31 Hex AF 20', 1, 3000, NULL, 8.160, 98.00, 'main', 'W-A/R02/C1', 'DEMO-H2210', NULL),
               (4, 'D2 Plate 20 thick', 1, 600, 400, 37.680, 168.00, 'main', 'W-B/R01/C1', 'DEMO-D2-118', 'DEMO-MTC-118'),
               (5, 'P20 Block 200 × 100', 1, 450, NULL, 70.650, 185.00, 'main', 'W-B/R01/C1', 'DEMO-P20-77', NULL),
               (6, 'EN31 Ring OD 200 × ID 100 × H 50', 4, NULL, NULL, 37.000, 110.00, 'main', 'W-B/BIN-03', NULL, NULL),
               (7, 'SS 304 Seamless tube OD 50 × 5 wall', 1, 2800, NULL, 15.640, 410.00, 'qc_hold', 'W-B/QC', 'DEMO-SS-9', NULL))
       AS r(n, product, pieces, len, wid, kg, rate, loc, rack, heat, mtc);
SELECT erp.require_reviewed('opening_stock', pg_temp.id('OB1'), erp.review_version('opening_stock', pg_temp.id('OB1')));
SELECT set_config('erp.opening_approve', pg_temp.id('OB1')::text, true);
UPDATE opening_stock_batch SET status = 'approved', approved_by = pg_temp.loader(), approved_at = now() WHERE id = pg_temp.id('OB1');
SELECT erp.opening_write_stock(pg_temp.id('OB1'), pg_temp.loader(), current_date);
SELECT set_config('erp.opening_approve', '', true);
SELECT set_config('erp.reviewed', '', true);

SELECT set_config('erp.reason', '', true);
