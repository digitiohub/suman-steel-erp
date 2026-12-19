-- After migration 024: the Owner's own list entries and their customers are untouched, the two new lists are there,
-- every earlier permission is still granted, and an earlier customer can have an enquiry and its own selling terms.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The customer keeps its own category', (SELECT e.name FROM customer c JOIN list_entry e ON e.id = c.category_id WHERE c.legal_name = 'DEMO Upgrade24 Moulds'), 'DEMO Upgrade24 Toolroom');
SELECT pg_temp.eq('A deactivated entry is still deactivated, with its reason', (SELECT (is_active, status_reason)::text FROM list_entry WHERE name = 'DEMO Upgrade24 Trailer'), '(f,"DEMO sold")');
SELECT pg_temp.eq('The two new lists are filled', (SELECT count(*) FROM list_entry WHERE list IN ('enquiry_source', 'lost_reason')), 13::bigint);
SELECT pg_temp.eq('Every company has its sales settings', (SELECT count(*) FROM company c LEFT JOIN sales_settings s ON s.company_id = c.id WHERE s.company_id IS NULL), 0::bigint);
SELECT pg_temp.eq('No two permissions share a place in the list', (SELECT count(*) - count(DISTINCT sort_order) FROM permission), 0::bigint);
SELECT pg_temp.eq('Sales still makes quotations', (SELECT count(*) FROM role_permission rp JOIN role x ON x.id = rp.role_id WHERE x.key = 'sales' AND rp.permission_key = 'sales.quotation.create'), 1::bigint);
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade24 Sales');
INSERT INTO enquiry (company_id, customer_id, source_id, salesperson_id, items, created_by)
SELECT 1, c.id, list_entry_id('enquiry_source', 'Phone'), u.id, 'DEMO EN31', u.id FROM customer c, app_user u WHERE c.legal_name = 'DEMO Upgrade24 Moulds' AND u.full_name = 'DEMO Upgrade24 Sales';
INSERT INTO customer_sales_terms (customer_id, payment_terms) SELECT id, 'DEMO 30 days' FROM customer WHERE legal_name = 'DEMO Upgrade24 Moulds';
SELECT pg_temp.eq('An earlier customer has an enquiry and its own terms', (SELECT count(*) FROM enquiry e JOIN customer_sales_terms t USING (customer_id)), 1::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 024 failed'; END IF; END $$;
