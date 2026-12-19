-- DEMO DATA ONLY — loaded by `npm run demo:load` after demo_dispatch.sql, in the same transaction (see docs/ops/demo_data.md).
-- The last modules: a second branch with a rack, an order to be laid out on a plate, a customer's own bar to cut, and scrap
-- that can be sold (its HSN chosen).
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

SELECT set_config('erp.reason', '', true);
