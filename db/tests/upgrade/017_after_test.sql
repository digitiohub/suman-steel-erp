-- After migration 017 (step 2r1): the orders written by the previous version are still found and used.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('Before 017 the unregistered trader was refused on an order', (SELECT unregistered_problem IS NOT NULL FROM public.upgrade_017_seen), true);
SELECT pg_temp.eq('After 017 the same unregistered trader can be used (owner, 12 Nov 2026)', vendor_po_problem((SELECT id FROM vendor WHERE legal_name = 'DEMO Upgrade17 Local Trader')), NULL::text);
SELECT pg_temp.eq('The earlier send is kept as a send of the order (not a draft)', (SELECT bool_and(NOT draft) FROM purchase_order_send), true);
SELECT pg_temp.eq('The earlier orders have no draft reference', (SELECT count(*) FROM purchase_order WHERE draft_number IS NOT NULL), 0::bigint);
SELECT pg_temp.eq('With no holidays yet, the next working day is what it was (Saturday 7 Nov → Monday 9 Nov)',
  next_working_day(DATE '2026-11-07'), (SELECT after_saturday FROM public.upgrade_017_seen));
-- The older draft is sent before its rate is final: it takes DPO/…/0001.
WITH n AS (SELECT * FROM next_document_number('purchase_order_draft', 'purchase_order_draft', current_date))
UPDATE purchase_order SET draft_number = n.formatted, draft_document_number_id = n.id, draft_rate_wording = 'as_negotiated' FROM n WHERE note = 'DEMO U17 DRAFT';
INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by, draft)
SELECT id, 0, 'hand', now(), created_by, true FROM purchase_order WHERE note = 'DEMO U17 DRAFT';
SELECT pg_temp.eq('The older draft is sent as a draft with the first DPO reference', (SELECT draft_number ~ '^DPO/\d\d-\d\d/0001$' FROM purchase_order WHERE note = 'DEMO U17 DRAFT'), true);
SELECT pg_temp.eq('The older sent order can still be sent again', (SELECT count(*) FROM purchase_order WHERE note = 'DEMO U17 SENT' AND status = 'sent'), 1::bigint);
INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by) SELECT id, 0, 'email', now(), created_by FROM purchase_order WHERE note = 'DEMO U17 SENT';
SELECT pg_temp.eq('Both sends of the older order are kept', (SELECT count(*) FROM purchase_order_send s JOIN purchase_order o ON o.id = s.po_id WHERE o.note = 'DEMO U17 SENT'), 2::bigint);
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 017 failed'; END IF; END $$;
