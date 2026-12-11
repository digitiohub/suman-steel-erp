-- After migration 036 (job-work bills): the expense bill posted before has no jobs matched, no alert, and its balance
-- is unchanged; a job could now be matched to a draft bill only.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The earlier bill has no jobs matched', (SELECT job_work_bill_expected(id) FROM purchase_bill), NULL::numeric);
SELECT pg_temp.eq('It still owes its whole total', (SELECT bill_balance(id) FROM purchase_bill), 11800.00::numeric);
SELECT pg_temp.eq('No job-work alert was raised for it', (SELECT count(*) FROM owner_alert WHERE kind = 'job_work_bill_rate'), 0::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 036 failed'; END IF; END $$;
