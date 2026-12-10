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
