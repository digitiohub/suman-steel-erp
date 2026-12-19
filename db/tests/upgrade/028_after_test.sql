-- After migration 028: the quotations written before read exactly as before, one accepted before becomes an order with
-- its sizes and rate, and one only sent does not (E14).
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
CREATE FUNCTION pg_temp.make(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE o bigint; n record;
BEGIN
  INSERT INTO erp.product (grade_id, shape_code, dia_mm, hsn_id) SELECT g.id, 'ROUND', 50, (SELECT id FROM erp.hsn_code LIMIT 1) FROM erp.grade g ON CONFLICT DO NOTHING;
  INSERT INTO erp.sales_order (company_id, source, quotation_id, customer_id, site_id, bill_address_id, ship_address_id, salesperson_id, verbal_by, freight_terms, advance_pct, created_by)
  SELECT 1, 'quotation', x.id, x.customer_id, s.id, a.id, a.id, x.salesperson_id, 'DEMO Buyer', 'to_pay', 50, x.created_by
    FROM erp.quotation x JOIN erp.customer_site s ON s.customer_id = x.customer_id JOIN erp.address a ON a.customer_site_id = s.id WHERE x.internal_note = q RETURNING id INTO o;
  INSERT INTO erp.sales_order_line (order_id, line_no, grade_id, shape_code, dims, unit, quantity, rate, rate_basis, make)
  SELECT o, l.line_no, l.grade_id, l.shape_code, l.dims, l.unit, l.quantity, l.rate, l.rate_basis, l.make FROM erp.quotation_line l JOIN erp.quotation x ON x.id = l.quotation_id WHERE x.internal_note = q;
  SELECT * INTO n FROM erp.next_document_number('sales_order', 'sales_order', erp.today_ist(), (SELECT min(id) FROM erp.app_user));
  UPDATE erp.sales_order SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_at = now(), confirmed_by = created_by WHERE id = o;
  RETURN (SELECT status FROM erp.sales_order WHERE id = o);
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) SELECT '7228', 'HSN', 'DEMO Bars', 'verified', min(id), now() FROM app_user;
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at) SELECT h.id, 18, daterange(DATE '2017-07-01', NULL), (SELECT min(id) FROM app_user), now() FROM hsn_code h;
SELECT pg_temp.eq('The earlier quotations read exactly as before', (SELECT count(*) FROM demo_before b WHERE quotation_document(b.id) = b.d), 2::bigint);
SELECT pg_temp.eq('E14 — One accepted before becomes a confirmed order', pg_temp.make('accepted'), 'confirmed');
SELECT pg_temp.eq('E14 — One only sent does not', pg_temp.make('sent'), 'Only an accepted quotation becomes an order (E14)');
SELECT pg_temp.eq('The order has the quotation''s value', (SELECT l.material_amount FROM sales_order_line l), (SELECT l.material_amount FROM quotation_line l JOIN quotation q ON q.id = l.quotation_id WHERE q.internal_note = 'accepted'));
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 028 failed'; END IF; END $$;
