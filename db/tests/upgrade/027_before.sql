-- Realistic demo data as Phase 4a1 (migration 026) wrote it: one quotation sent and one accepted, with a make typed on
-- a line. Used by 027_after_test.sql. Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade27');
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing');
WITH c AS (INSERT INTO customer (legal_name, is_unregistered, state_code) VALUES ('DEMO Upgrade27 Tools', true, '27') RETURNING id),
     s AS (INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis) SELECT id, 1, 'DEMO Vasai', 'advance' FROM c RETURNING id)
INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode) SELECT id, 'billing', true, 'DEMO Gala 4', 'Vasai', '27', '401208' FROM s;
INSERT INTO quotation (company_id, customer_id, salesperson_id, valid_until, internal_note, created_by) SELECT 1, c.id, u.id, today_ist() + 7, n, u.id FROM customer c, app_user u, (VALUES ('sent'), ('accepted')) x(n) WHERE u.full_name = 'DEMO Upgrade27';
INSERT INTO quotation_line (quotation_id, line_no, grade_id, shape_code, dims, quantity, rate, make) SELECT q.id, 1, g.id, 'ROUND', '{"dia": 50, "length": 1000}', 2, 100, 'JSW' FROM quotation q, grade g;
DO $$ DECLARE r record; n record; BEGIN
  FOR r IN SELECT id, internal_note FROM erp.quotation ORDER BY id LOOP
    SELECT * INTO n FROM erp.next_document_number('quotation', 'quotation', erp.today_ist(), (SELECT id FROM erp.app_user WHERE full_name = 'DEMO Upgrade27'));
    UPDATE erp.quotation SET status = 'prepared', number = n.formatted, document_number_id = n.id, prepared_at = now() WHERE id = r.id;
    UPDATE erp.quotation SET status = 'sent', sent_at = now(), sent_by = created_by, sent_via = 'whatsapp', sent_to = 'DEMO Buyer' WHERE id = r.id;
    IF r.internal_note = 'accepted' THEN UPDATE erp.quotation SET status = 'accepted', accepted_on = erp.today_ist(), accepted_by_name = 'DEMO Buyer' WHERE id = r.id; END IF;
  END LOOP;
END $$;
CREATE TABLE public.demo_before AS SELECT id, internal_note, quotation_document(id) AS d FROM quotation;
COMMIT;
