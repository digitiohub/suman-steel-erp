-- After migration 034 (collections): the invoice posted before still owes its total less the receipt applied to it,
-- the money settings keep their limits and get the 18% interest rate, and a write-off now lowers what is owed.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The earlier invoice still owes its total less the receipt applied', (SELECT invoice_balance(id) FROM sales_invoice), (SELECT (invoice_totals(id)).grand_total - 1000 FROM sales_invoice)::numeric(14,2));
SELECT pg_temp.eq('It is still on the outstanding list', (SELECT count(*) FROM receivable WHERE balance > 0), 1::bigint);
SELECT pg_temp.eq('The write-off limit is unchanged and interest starts at 18%', (SELECT (writeoff_limit, interest_rate_pct)::text FROM money_settings WHERE company_id = 1), '(100.00,18.00)');
SELECT pg_temp.eq('The write-off ledger starts empty', (SELECT writeoff_ledger_id FROM tally_connection WHERE company_id = 1), NULL::bigint);
INSERT INTO money_writeoff (company_id, invoice_id, amount, kind, reason, entered_by) SELECT 1, id, 40, 'bank_charges', 'DEMO bank charges', 1 FROM sales_invoice;
SELECT pg_temp.eq('A write-off on it is posted and lowers what it owes', (SELECT invoice_balance(id) FROM sales_invoice), (SELECT (invoice_totals(id)).grand_total - 1040 FROM sales_invoice)::numeric(14,2));
SELECT pg_temp.eq('Its Tally journal is queued', (SELECT count(*) FROM tally_voucher WHERE source_type = 'money_writeoff'), 1::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 034 failed'; END IF; END $$;
