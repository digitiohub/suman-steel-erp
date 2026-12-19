-- After migration 027: earlier quotations read exactly as before (one make, the same totals), an earlier sent one is
-- still accepted without choosing a make, and Purchase may ask vendors.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('Both quotations keep their totals and header', (SELECT count(*) FROM demo_before b WHERE quotation_document(b.id) - 'lines' = b.d - 'lines'), 2::bigint);
SELECT pg_temp.eq('Their lines gain only an empty list of other makes', (SELECT count(*) FROM demo_before b WHERE quotation_document(b.id)->'lines'->0 = (b.d->'lines'->0) || '{"options": []}'), 2::bigint);
UPDATE quotation SET status = 'accepted', accepted_on = today_ist(), accepted_by_name = 'DEMO Buyer' WHERE internal_note = 'sent';
SELECT pg_temp.eq('An earlier quotation is accepted without choosing a make', (SELECT status || ' ' || accepted_makes::text FROM quotation WHERE internal_note = 'sent'), 'accepted {}');
SELECT pg_temp.eq('Owners, Accounts, Sales and Purchase may ask vendors', (SELECT string_agg(x.key, ',' ORDER BY x.key) FROM role_permission rp JOIN role x ON x.id = rp.role_id WHERE rp.permission_key = 'sales.rfq.create'), 'accounts,owner,purchase,sales');
SELECT pg_temp.eq('No two permissions share a place in the list', (SELECT count(*) - count(DISTINCT sort_order) FROM permission), 0::bigint);
SELECT pg_temp.eq('The settings start at 90 days', (SELECT min(silent_days)::int FROM sales_settings), 90);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 027 failed'; END IF; END $$;
