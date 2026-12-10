-- Demo sales (Phase 4a): a sent quotation with two options, a confirmed order and a draft order, so that every
-- sales screen has something to show. Invented names only; loaded by db/src/demoLoad.ts after the stock demo.
SET search_path = erp, public;

-- A sent quotation to the Bhosari plant: option A in EN31 round, option B in P20 flat; the margin approved by the Owner.
INSERT INTO quotation (company_id, customer_site_id, quote_date, valid_until, freight_terms, terms, note, created_by)
SELECT 1, s.id, today_ist(), today_ist() + 7, 'paid', 'DEMO Payment 30 days. Weights approximate.', 'DEMO QT1', u.id
  FROM customer_site s, app_user u WHERE s.plant_name = 'DEMO Pune Precision Dies — Bhosari Plant' AND u.full_name = 'DEMO Data Loader';
INSERT INTO quotation_line (quotation_id, option_code, line_no, product_id, unit, quantity, weight_kg, rate, rate_basis)
SELECT q.id, x.opt, 1, p.id, 'kg', x.qty, x.qty, x.rate, 'per_kg'
  FROM quotation q, (VALUES ('A', 'EN31', 'ROUND', 250.000, 168.00), ('B', 'P20', 'FLAT', 250.000, 214.00)) x(opt, grade, shape, qty, rate)
  JOIN grade g ON g.code = x.grade JOIN product p ON p.grade_id = g.id AND p.shape_code = x.shape
 WHERE q.note = 'DEMO QT1';
UPDATE quotation SET margin_approved_by = (SELECT id FROM app_user WHERE full_name = 'DEMO Data Loader'), margin_approved_at = now() WHERE note = 'DEMO QT1';
UPDATE quotation SET status = 'sent', number = (next_document_number('quotation', 'quotation', today_ist())).formatted, sent_via = 'email', sent_at = now() WHERE note = 'DEMO QT1';

-- A confirmed order from Bharat Moulds' PO, and a draft from Kolhapur waiting for its PO.
INSERT INTO sales_order (company_id, customer_site_id, billing_address_id, order_date, po_no, po_date, freight_terms, note, created_by)
SELECT 1, s.id, (SELECT a.id FROM address a WHERE a.customer_site_id = s.id AND a.kind = 'billing' ORDER BY a.is_default DESC LIMIT 1),
       today_ist(), x.po, CASE WHEN x.po IS NOT NULL THEN today_ist() END, 'to_pay', x.note, u.id
  FROM (VALUES ('DEMO Pune Precision Dies — Chakan Plant', 'DEMO-PO-7781', 'DEMO SO1'), ('DEMO Kolhapur Forgings LLP', NULL, 'DEMO SO2')) x(plant, po, note)
  JOIN customer_site s ON s.plant_name = x.plant CROSS JOIN app_user u WHERE u.full_name = 'DEMO Data Loader';
INSERT INTO sales_order_line (order_id, line_no, product_id, unit, quantity, weight_kg, rate, rate_basis, finish_size, rough_size, light_cut)
SELECT o.id, x.n, p.id, 'kg', x.qty, x.qty, x.rate, 'per_kg', x.finish, x.rough, x.light
  FROM sales_order o, (VALUES ('DEMO SO1', 1, 'EN31', 'ROUND', 120.000, 172.00, NULL, NULL, false), ('DEMO SO1', 2, 'P20', 'FLAT', 60.000, 220.00, '98x48x200', '102x52x205', false),
                             ('DEMO SO2', 1, 'EN31', 'HEX', 40.000, 185.00, NULL, NULL, false)) x(note, n, grade, shape, qty, rate, finish, rough, light)
  JOIN grade g ON g.code = x.grade JOIN product p ON p.grade_id = g.id AND p.shape_code = x.shape
 WHERE o.note = x.note;
UPDATE sales_order SET status = 'confirmed', number = (next_document_number('sales_order', 'sales_order', today_ist())).formatted,
       confirmed_by = (SELECT id FROM app_user WHERE full_name = 'DEMO Data Loader'), confirmed_at = now(), delivery_date = working_days_after(today_ist(), 3)
 WHERE note = 'DEMO SO1';

-- An order cut, sent and invoiced (Phase 5a, 4b, 4c): the Chakan plant orders 4 pieces of EN31 Ø50 × 400 mm; they are
-- cut from the 1,850 mm opening bar (A-118), weighed, sent on a challan, invoiced with the same number, and partly paid.
DO $$
DECLARE u bigint := (SELECT id FROM erp.app_user WHERE full_name = 'DEMO Data Loader');
        s bigint := (SELECT id FROM erp.customer_site WHERE plant_name = 'DEMO Pune Precision Dies — Chakan Plant');
        p bigint := (SELECT p.id FROM erp.product p JOIN erp.grade g ON g.id = p.grade_id WHERE g.code = 'EN31' AND p.shape_code = 'ROUND' AND p.dia_mm = 50);
        bar bigint; o bigint; l bigint; j bigint; c bigint; inv bigint; r bigint; w numeric; num text;
BEGIN
  SELECT sp.id INTO bar FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' WHERE sp.product_id = p AND sp.old_marking = 'A-118' LIMIT 1;
  INSERT INTO erp.sales_order (company_id, customer_site_id, order_date, po_no, po_date, freight_terms, note, created_by)
  VALUES (1, s, erp.today_ist(), 'DEMO-PO-7790', erp.today_ist(), 'paid', 'DEMO SO3', u) RETURNING id INTO o;
  INSERT INTO erp.sales_order_line (order_id, line_no, product_id, unit, quantity, length_mm, weight_kg, rate, rate_basis)
  VALUES (o, 1, p, 'pcs', 4, 400, erp.sales_line_weight(p, 'pcs', 4, 400, NULL), 178.00, 'per_kg') RETURNING id INTO l;
  UPDATE erp.sales_order SET status = 'confirmed', number = (erp.next_document_number('sales_order', 'sales_order', erp.today_ist())).formatted, confirmed_by = u, confirmed_at = now(),
         delivery_date = erp.working_days_after(erp.today_ist(), 3) WHERE id = o;
  INSERT INTO erp.cutting_job (company_id, order_line_id, piece_id, machine_id, operator_id, cut_length_mm, pieces, kerf_mm, planned_by)
  VALUES (1, l, bar, (SELECT id FROM erp.machine WHERE code = 'BS-1'), u, 400, 4, 0, u) RETURNING id INTO j;
  UPDATE erp.cutting_job SET status = 'released', released_by = u WHERE id = j;
  w := (SELECT weight_kg FROM erp.stock_balance WHERE piece_id = bar AND location = 'main');
  PERFORM erp.cutting_weigh(j, ARRAY[6.150, 6.170, 6.140, 6.160]::numeric[], 238, w - 24.620 - 0.120, u);
  INSERT INTO erp.delivery_challan (company_id, customer_site_id, challan_date, freight_terms, vehicle_no, created_by) VALUES (1, s, erp.today_ist(), 'paid', 'MH12AB1234', u) RETURNING id INTO c;
  INSERT INTO erp.delivery_challan_line (challan_id, line_no, order_line_id, piece_id, pieces, weight_kg, length_mm)
  SELECT c, row_number() OVER (ORDER BY sp.id), l, sp.id, 1, sp.weight_kg, sp.length_mm FROM erp.stock_piece sp WHERE sp.cutting_job_id = j AND sp.source = 'cut';
  SELECT (erp.challan_post(c, u)).number INTO num;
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
SELECT 1, v.id, today_ist(), 25000.00, 'neft', true, 'DEMO advance for the December order', u.id
  FROM vendor v, app_user u WHERE v.legal_name = (SELECT legal_name FROM vendor WHERE NOT erp.vendor_is_transporter(id) AND status = 'active' ORDER BY id LIMIT 1) AND u.full_name = 'DEMO Data Loader';
