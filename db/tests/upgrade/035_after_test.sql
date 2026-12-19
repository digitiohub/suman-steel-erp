-- After migration 035 (job work): the bars received before keep their stock and can be sent to a job-work vendor; the
-- place "At vendor" is named.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
INSERT INTO mg_process (name, rate_basis, sell_rate, created_by) SELECT 'DEMO U31 Grinding', 'per_piece', 45, min(id) FROM app_user;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('Their stock is unchanged: three bars in Main', (SELECT sum(pieces) FROM stock_balance WHERE location = 'main'), 3::bigint);
SELECT pg_temp.eq('The new place is named', stock_location_label('at_vendor'), 'At vendor (job work)');
INSERT INTO job_work_order (company_id, vendor_id, process_id, quantity, rate_basis, rate, return_by, note, created_by)
SELECT 1, v.id, (SELECT id FROM mg_process WHERE name = 'DEMO U31 Grinding'), 1, 'per_piece', 45, current_date + 10, 'U31', (SELECT min(id) FROM app_user) FROM vendor v LIMIT 1;
UPDATE job_work_order SET status = 'sent', number = 'JWO/T/1' WHERE note = 'U31';
SELECT job_work_send((SELECT id FROM job_work_order WHERE note = 'U31'), ARRAY[(SELECT min(id) FROM stock_piece)], NULL, (SELECT min(id) FROM app_user));
SELECT pg_temp.eq('An earlier bar is sent to the job-work vendor', piece_location((SELECT min(id) FROM stock_piece)), 'at_vendor');
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 035 failed'; END IF; END $$;
