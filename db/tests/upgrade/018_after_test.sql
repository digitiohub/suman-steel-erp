-- After migration 018 (step 2r1, owner's answers of 13 Nov 2026): older contacts and orders are still found and used.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('The older vendor contact is found, ticked for nothing', (SELECT (for_purchase_orders, for_payments)::text FROM contact WHERE name = 'DEMO Upgrade18 Desk'), '(f,f)');
SELECT pg_temp.eq('Before 018 the draft to the unregistered trader had GST: ₹20,000 + 18% = ₹23,600', (SELECT grand_total FROM public.upgrade_018_seen WHERE note = 'DEMO U18 DRAFT'), 23600::numeric);
SELECT pg_temp.eq('After 018 the older DRAFT to the unregistered trader has no GST: ₹20,000', (SELECT t.grand_total FROM purchase_order o CROSS JOIN LATERAL po_totals(o.id) t WHERE o.note = 'DEMO U18 DRAFT'), 20000::numeric);
SELECT pg_temp.eq('The older SENT order stays exactly as the vendor was sent it (with GST)',
  (SELECT t.grand_total FROM purchase_order o CROSS JOIN LATERAL po_totals(o.id) t WHERE o.note = 'DEMO U18 SENT'), (SELECT grand_total FROM public.upgrade_018_seen WHERE note = 'DEMO U18 SENT'));
SELECT pg_temp.eq('… and is marked as charging GST', (SELECT no_gst FROM purchase_order WHERE note = 'DEMO U18 SENT'), false);
-- The older vendor contact takes the new ticks.
UPDATE contact SET for_purchase_orders = true WHERE name = 'DEMO Upgrade18 Desk';
SELECT pg_temp.eq('The older vendor contact is ticked for Purchase orders', (SELECT for_purchase_orders FROM contact WHERE name = 'DEMO Upgrade18 Desk'), true);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 018 failed'; END IF; END $$;
