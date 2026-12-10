-- After migration 024 (quotations and sales orders): the company has its sales settings at the agreed defaults, and
-- the customer and product made before can be quoted and ordered, the order using the plant's own credit limit.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('Every company has its sales settings, at the defaults', (SELECT (quote_validity_days, delivery_days, over_send_pct)::text FROM sales_settings WHERE company_id = 1), '(7,3,20.00)');
INSERT INTO sales_order (company_id, customer_site_id, order_date, verbal_by, note, created_by)
SELECT 1, s.id, today_ist(), 'DEMO Anil', 'UP24', (SELECT min(id) FROM app_user) FROM customer_site s JOIN customer c ON c.id = s.customer_id WHERE c.legal_name = 'DEMO Upgrade24 Dies';
INSERT INTO sales_order_line (order_id, line_no, product_id, unit, quantity, weight_kg, rate, rate_basis)
SELECT o.id, 1, p.id, 'kg', 100, 100, 200, 'per_kg' FROM sales_order o, product p JOIN grade g ON g.id = p.grade_id WHERE o.note = 'UP24' AND g.code = 'UP24';
SELECT pg_temp.eq('An earlier customer and product make a complete order', (SELECT cardinality(sales_order_problems(id)) FROM sales_order WHERE note = 'UP24'), 0);
SELECT pg_temp.eq('Its total takes GST from the earlier HSN', (SELECT (sales_order_totals(id)).grand_total FROM sales_order WHERE note = 'UP24'), 23600::numeric);
SELECT pg_temp.eq('The earlier credit limit is used', (SELECT sales_credit_problem(id) FROM sales_order WHERE note = 'UP24'), NULL::text);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 024 failed'; END IF; END $$;
