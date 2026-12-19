-- DEMO DATA ONLY — loaded by `npm run demo:load` last, in the same transaction, never on a real server (see
-- docs/ops/demo_data.md). Phases 4b to 6: an order in each status, one waiting for credit, and one order cut, sent on a
-- challan, invoiced with the same number and partly paid; an advance to a vendor waiting for the Owner.
SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

CREATE FUNCTION pg_temp.plant(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.customer_site WHERE plant_name = n $$;
CREATE FUNCTION pg_temp.addr(s bigint, k text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.address WHERE customer_site_id = s AND is_active ORDER BY kind = k DESC, is_default DESC, id LIMIT 1 $$;
-- An order with its lines (grade, shape, dims, unit, quantity, rate, M&G process).
CREATE FUNCTION pg_temp.ord(k text, site bigint, po text, freight text, quote bigint, lines jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE oid bigint;
BEGIN
  INSERT INTO erp.sales_order (company_id, source, quotation_id, customer_id, site_id, bill_address_id, ship_address_id, salesperson_id, po_no, po_date, freight_terms, payment_terms, allow_width_mm, allow_length_mm, allow_thick_mm, created_by)
  SELECT t.company_id, CASE WHEN quote IS NULL THEN 'direct' ELSE 'quotation' END, quote, s.customer_id, s.id, pg_temp.addr(s.id, 'billing'), pg_temp.addr(s.id, 'delivery'), pg_temp.loader(), po, CASE WHEN po IS NOT NULL THEN erp.today_ist() END, freight, t.payment_terms,
         t.allow_width_mm, t.allow_length_mm, t.allow_thick_mm, pg_temp.loader()
    FROM erp.customer_site s, erp.sales_settings t WHERE s.id = site ORDER BY t.company_id LIMIT 1 RETURNING id INTO oid;
  INSERT INTO demo_ids VALUES (k, oid);
  INSERT INTO erp.sales_order_line (order_id, line_no, grade_id, shape_code, dims, unit, quantity, rate, rate_basis, mg, mg_process_id, picked_product_id)
  SELECT oid, x.n, (SELECT id FROM erp.grade WHERE code = x.l->>0), x.l->>1, x.l->2, x.l->>3, (x.l->>4)::numeric, (x.l->>5)::numeric, 'per_kg', x.l->>6 IS NOT NULL, (SELECT id FROM erp.mg_process WHERE name = x.l->>6),
         (SELECT p.id FROM erp.product p JOIN erp.grade g ON g.id = p.grade_id WHERE g.code = x.l->>0 AND p.shape_code = x.l->>1 AND p.is_active ORDER BY p.id LIMIT 1)
    FROM jsonb_array_elements(lines) WITH ORDINALITY x(l, n);
END $$;
CREATE FUNCTION pg_temp.confirm_order(k text) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.sales_order o SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_at = now(), confirmed_by = pg_temp.loader()
    FROM erp.next_document_number('sales_order', 'sales_order', erp.today_ist(), pg_temp.loader()) n WHERE o.id = pg_temp.id(k) $$;

-- SO1: confirmed, one line to cut and one to grind. SO2: a draft still waiting for its PO. SO3: over the credit limit, the Owners are asked.
SELECT pg_temp.ord('SO1', pg_temp.plant('DEMO Pune Precision Dies — Chakan Plant'), 'DEMO-PO-7781', 'to_pay', NULL,
  '[["EN31", "ROUND", {"dia": 50, "length": 600}, "pcs", 6, 172], ["P20", "FLAT", {"width": 98, "thickness": 48, "length": 200}, "pcs", 4, 420, "DEMO Sizing"]]');
SELECT pg_temp.confirm_order('SO1');
SELECT pg_temp.ord('SO2', pg_temp.plant('DEMO Kolhapur Forgings LLP'), NULL, 'to_pay', NULL, '[["EN31", "ROUND", {"dia": 50, "length": 1000}, "pcs", 3, 185]]');
SELECT pg_temp.ord('SO3', pg_temp.plant('DEMO Pune Precision Dies — Chakan Plant'), 'DEMO-PO-7795', 'paid', NULL, '[["P20", "FLAT", {"width": 300, "thickness": 50, "length": 2000}, "pcs", 5, 450]]');
UPDATE sales_order SET credit_asked_by = pg_temp.loader(), credit_asked_at = now() WHERE id = pg_temp.id('SO3');

-- SO4: 4 pieces of EN31 Ø50 × 400 mm, cut from the opening bar A-118, weighed, sent, invoiced and partly paid.
SELECT pg_temp.ord('SO4', pg_temp.plant('DEMO Pune Precision Dies — Chakan Plant'), 'DEMO-PO-7790', 'paid', NULL, '[["EN31", "ROUND", {"dia": 50, "length": 400}, "pcs", 4, 178]]');
SELECT pg_temp.confirm_order('SO4');
DO $$
DECLARE u bigint := pg_temp.loader(); s bigint := pg_temp.plant('DEMO Pune Precision Dies — Chakan Plant'); l bigint := (SELECT id FROM erp.sales_order_line WHERE order_id = pg_temp.id('SO4'));
        bar bigint; j bigint; c bigint; inv bigint; r bigint; w numeric;
BEGIN
  SELECT sp.id, b.weight_kg INTO bar, w FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' WHERE sp.old_marking = 'A-118' LIMIT 1;
  INSERT INTO erp.cutting_job (company_id, order_line_id, piece_id, machine_id, operator_id, cut_length_mm, pieces, kerf_mm, planned_by)
  VALUES (1, l, bar, (SELECT id FROM erp.machine WHERE code = 'BS-1'), u, 400, 4, 0, u) RETURNING id INTO j;
  UPDATE erp.cutting_job SET status = 'released', released_by = u WHERE id = j;
  PERFORM erp.cutting_weigh(j, ARRAY[6.150, 6.170, 6.140, 6.160]::numeric[], 238, w - 24.620 - 0.120, u);
  INSERT INTO erp.delivery_challan (company_id, customer_site_id, challan_date, freight_terms, vehicle_no, created_by) VALUES (1, s, erp.today_ist(), 'paid', 'MH12AB1234', u) RETURNING id INTO c;
  INSERT INTO erp.delivery_challan_line (challan_id, line_no, order_line_id, piece_id, pieces, weight_kg, length_mm)
  SELECT c, row_number() OVER (ORDER BY sp.id), l, sp.id, 1, sp.weight_kg, sp.length_mm FROM erp.stock_piece sp WHERE sp.cutting_job_id = j AND sp.source = 'cut';
  PERFORM erp.challan_post(c, u);
  UPDATE erp.delivery_challan SET lr_no = 'DEMO-LR-551', lr_date = erp.today_ist(), status = 'dispatched' WHERE id = c;
  SELECT id INTO inv FROM erp.sales_invoice WHERE challan_id = c;
  UPDATE erp.sales_invoice SET status = 'submitted', submitted_by = u WHERE id = inv;
  UPDATE erp.sales_invoice SET status = 'posted' WHERE id = inv;
  INSERT INTO erp.receipt (company_id, number, customer_id, receipt_date, amount, mode, bank, utr, created_by)
  VALUES (1, (erp.next_document_number('receipt', 'receipt', erp.today_ist())).formatted, (SELECT customer_id FROM erp.customer_site WHERE id = s), erp.today_ist(), 3000.00, 'neft', 'DEMO HDFC Current', 'DEMOUTR77001', u)
  RETURNING id INTO r;
  INSERT INTO erp.receipt_allocation (receipt_id, invoice_id, amount, made_by) VALUES (r, inv, 3000.00, u);
END $$;

-- A draft advance to a supplier, waiting for the Owner (W03).
INSERT INTO vendor_payment (company_id, vendor_id, payment_date, amount, mode, is_advance, note, created_by)
SELECT 1, (SELECT id FROM vendor WHERE NOT vendor_is_transporter(id) AND status = 'active' ORDER BY id LIMIT 1), today_ist(), 25000.00, 'neft', true, 'DEMO advance for the December order', pg_temp.loader();

SELECT set_config('erp.reason', '', true);
