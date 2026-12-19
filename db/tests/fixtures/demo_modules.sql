-- DEMO DATA ONLY — loaded by `npm run demo:load` after demo_dispatch.sql, in the same transaction (see docs/ops/demo_data.md).
-- The last modules: a second branch with a rack, an order to be laid out on a plate, a customer's own bar to cut, and scrap
-- that can be sold (its HSN chosen), and a posted vendor bill that waits to be paid.
SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

INSERT INTO branch (company_id, name, address, state_code, gstin) SELECT id, 'DEMO Vasai godown', 'DEMO Plot 4, Waliv, Vasai East', state_code, gstin FROM company;
INSERT INTO rack (company_id, code, name, area, branch_id) SELECT company_id, 'V-A/R01/C1', 'DEMO Vasai rack 1', 'DEMO Vasai', id FROM branch WHERE name = 'DEMO Vasai godown';

-- SO5: 4 parts of D2 plate 20 mm, cut only from a layout (CT12).
SELECT pg_temp.ord('SO5', pg_temp.plant('DEMO Pune Precision Dies — Chakan Plant'), 'DEMO-PO-7801', 'to_pay', NULL, '[["D2", "PLATE", {"thickness": 20, "width": 150, "length": 200}, "pcs", 4, 260]]');
SELECT pg_temp.confirm_order('SO5');

-- CT13: two bars of their own, sent in for cutting only.
WITH m AS (INSERT INTO customer_material (company_id, customer_site_id, their_challan_no, their_challan_date, received_on, note, created_by)
           VALUES (1, pg_temp.plant('DEMO Pune Precision Dies — Chakan Plant'), 'DEMO-PP-77', today_ist(), today_ist(), 'DEMO cut to 250 mm', pg_temp.loader()) RETURNING id)
INSERT INTO customer_material_line (receipt_id, line_no, grade, size, pieces, weight_kg, rack_id) SELECT id, 1, 'EN31', 'Ø50 × 3000', 2, 92.480, pg_temp.rack('W-B/BIN-03') FROM m;

-- RM05, RM06: scrap weighed in, and its HSN. [PENDING RM06-CA]
INSERT INTO scrap_movement (family, kg, on_date, note, recorded_by) VALUES ('ALLOY', 240, today_ist(), 'DEMO saw ends weighed in', pg_temp.loader());
UPDATE scrap_family SET hsn_id = (SELECT id FROM hsn_code WHERE kind = 'HSN' AND status = 'verified' ORDER BY code LIMIT 1), rate_per_kg = coalesce(rate_per_kg, 32) WHERE code = 'ALLOY';

-- CT11: a charge with its SAC for cutting, so the customer's own material can be invoiced.
UPDATE sales_settings SET cut_charge_id = (SELECT c.id FROM charge c JOIN hsn_code h ON h.id = c.sac_id AND h.status = 'verified' WHERE c.is_active AND c.applies_to IN ('sales', 'both') ORDER BY c.name ILIKE '%cut%' DESC, c.id LIMIT 1) WHERE cut_charge_id IS NULL;

-- W13: a posted expense bill, due now, so the week's payment plan has something to pay.
INSERT INTO app_user (full_name, is_active, disabled_reason) VALUES ('DEMO Bill Checker', false, 'DEMO: stands for the second person on the demo bill; never logs in');
DO $$
DECLARE u bigint := pg_temp.loader(); v erp.vendor; b bigint; dn erp.document_number;
BEGIN
  SELECT * INTO v FROM erp.vendor WHERE NOT erp.vendor_is_transporter(id) AND status = 'active' AND gstin IS NOT NULL AND NOT payment_hold
    ORDER BY EXISTS (SELECT 1 FROM erp.vendor_bank_account k WHERE k.vendor_id = vendor.id AND k.status = 'approved') DESC, id LIMIT 1;
  INSERT INTO erp.purchase_bill (company_id, kind, vendor_id, vendor_invoice_no, invoice_date, bill_date, due_date, supply_state, created_by)
  VALUES (1, 'expense', v.id, 'DEMO-PK-310', erp.today_ist(), erp.today_ist(), erp.today_ist(), v.state_code, u) RETURNING id INTO b;
  INSERT INTO erp.purchase_bill_line (bill_id, line_no, description, hsn_id, unit, quantity, rate_basis, rate)
  SELECT b, 1, 'DEMO Packing of outgoing bars', id, 'nos', 1, 'per_service', 18000.00 FROM erp.hsn_code WHERE code = '998540';
  UPDATE erp.purchase_bill SET status = 'submitted', submitted_by = u, submitted_at = now() WHERE id = b;
  dn := erp.next_document_number('purchase_bill', 'purchase_bill', erp.today_ist(), u);
  UPDATE erp.purchase_bill SET status = 'posted', number = dn.formatted, document_number_id = dn.id, posted_by = (SELECT id FROM erp.app_user WHERE full_name = 'DEMO Bill Checker'), posted_at = now() WHERE id = b;
END $$;

SELECT set_config('erp.reason', '', true);
