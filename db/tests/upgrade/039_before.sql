-- Realistic demo data as the version before migration 039 (product conversion) wrote it: a posted invoice of DEMO DM Dies,
-- part-paid, and a weight-loss adjustment on its remnant. Built through the documents' own steps, as the screens do.
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO DM Owner'), ('DEMO DM Sales'), ('DEMO DM Stores'), ('DEMO DM Head'), ('DEMO DM Purchase');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO DM Owner' THEN 'owner' WHEN 'DEMO DM Sales' THEN 'sales' WHEN 'DEMO DM Stores' THEN 'stores_dispatch'
                                                      WHEN 'DEMO DM Head' THEN 'accounts_head' ELSE 'purchase' END
 WHERE u.full_name LIKE 'DEMO DM %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES ('7228', 'HSN', 'DEMO Bars', 'verified', pg_temp.uid('DEMO DM Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO DM Owner'), now() FROM hsn_code;
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing'), ('D2', 'TOOL', 'DEMO Die steel');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, h.id FROM grade g, hsn_code h;
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
CREATE FUNCTION pg_temp.prod(g text) RETURNS bigint LANGUAGE sql AS $$ SELECT p.id FROM erp.product p JOIN erp.grade gr ON gr.id = p.grade_id WHERE gr.code = g $$;
INSERT INTO rack (company_id, code, name, area) VALUES (1, 'W-A/R01/C1', 'DEMO Rack', 'DEMO Warehouse');
WITH c AS (INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO DM Dies', true, '27') RETURNING id),
     s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, no_limit, no_limit_approved_by) SELECT id, 1, 'Main', 'credit', 30, true, pg_temp.uid('DEMO DM Owner') FROM c RETURNING id)
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO Plot 1', 'Pune', '27', '411001' FROM s;
INSERT INTO opening_stock_batch (company_id, source, note, created_by) VALUES (1, 'screen', 'DEMO DM', pg_temp.uid('DEMO DM Stores'));
INSERT INTO opening_stock_line (batch_id, line_no, product_id, pieces, length_mm, weight_kg, location, rack_id)
SELECT b.id, x.n, pg_temp.prod(x.g), 1, 1000, 15.413, 'main', (SELECT id FROM rack) FROM opening_stock_batch b, (VALUES (1, 'EN31'), (2, 'D2')) x(n, g);
SELECT set_config('erp.opening_approve', (SELECT id::text FROM opening_stock_batch), false);
UPDATE opening_stock_batch SET status = 'approved', approved_by = created_by, approved_at = now();
SELECT opening_write_stock(id, created_by, current_date) FROM opening_stock_batch;
SELECT set_config('erp.opening_approve', '', false);
CREATE FUNCTION pg_temp.bar(g text) RETURNS bigint LANGUAGE sql AS $$ SELECT sp.id FROM erp.stock_piece sp WHERE sp.product_id = pg_temp.prod(g) AND sp.source = 'opening' $$;
INSERT INTO sales_order (company_id, customer_id, site_id, bill_address_id, ship_address_id, salesperson_id, order_date, verbal_by, internal_note, freight_terms, created_by)
SELECT 1, s.customer_id, s.id, a.id, a.id, pg_temp.uid('DEMO DM Sales'), today_ist(), 'DEMO', 'DM1', 'to_pay', pg_temp.uid('DEMO DM Sales') FROM customer_site s JOIN address a ON a.customer_site_id = s.id;
INSERT INTO sales_order_line (order_id, line_no, grade_id, shape_code, dims, unit, quantity, rate, rate_basis)
SELECT o.id, 1, (SELECT id FROM grade WHERE code = 'EN31'), 'ROUND', '{"dia": 50, "length": 300}', 'pcs', 2, 180, 'per_kg' FROM sales_order o;
UPDATE sales_order o SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_at = now(), confirmed_by = o.created_by
  FROM next_document_number('sales_order', 'sales_order', today_ist(), pg_temp.uid('DEMO DM Sales')) n;
SELECT pg_temp.act('DEMO DM Stores');
INSERT INTO cutting_job (company_id, order_line_id, piece_id, machine_id, cut_length_mm, pieces, kerf_mm, note, planned_by)
VALUES (1, (SELECT id FROM sales_order_line), pg_temp.bar('EN31'), (SELECT id FROM machine), 300, 2, 0, 'J1', erp.actor_id());
UPDATE cutting_job SET status = 'released', operator_id = erp.actor_id();
SELECT cutting_weigh((SELECT id FROM cutting_job), ARRAY[4.62, 4.63]::numeric[], 394, 6.07, erp.actor_id());
SELECT pg_temp.act('DEMO DM Sales');
INSERT INTO delivery_challan (company_id, customer_site_id, challan_date, vehicle_no, created_by) SELECT 1, id, today_ist(), 'DM1', erp.actor_id() FROM customer_site;
INSERT INTO delivery_challan_line (challan_id, line_no, order_line_id, piece_id, pieces, weight_kg, length_mm)
SELECT (SELECT id FROM delivery_challan), row_number() OVER (ORDER BY sp.id), (SELECT id FROM sales_order_line), sp.id, 1, sp.weight_kg, sp.length_mm FROM stock_piece sp WHERE sp.source = 'cut';
SELECT challan_post((SELECT id FROM delivery_challan), erp.actor_id());
UPDATE sales_invoice SET status = 'submitted', submitted_by = erp.actor_id();
SELECT pg_temp.act('DEMO DM Head');
UPDATE sales_invoice SET status = 'posted';
INSERT INTO receipt (company_id, number, customer_id, receipt_date, amount, mode, utr, created_by) SELECT 1, 'RCT/T/1', id, today_ist(), 1000, 'neft', 'DMUTR0001', erp.actor_id() FROM customer;
SELECT receipt_auto_allocate((SELECT id FROM receipt), erp.actor_id());
INSERT INTO stock_adjustment (company_id, piece_id, kind, location, pieces, weight_kg, reason, status, entered_by)
SELECT 1, id, 'loss', 'main', 0, -0.250, 'DEMO rusted end', 'pending', erp.actor_id() FROM stock_piece WHERE source = 'remnant';
SELECT pg_temp.act('');
