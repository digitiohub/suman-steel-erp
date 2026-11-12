-- Tests for db/schema/017_po_followups.sql (step 2r1, owner's answers of 12 Nov 2026) — every test names the rule.
-- Draft PO sent before the rate is final (DPO reference), unregistered suppliers, the Owner's own large order,
-- the holiday list. Run with db/tests/run.sh. Invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

CREATE FUNCTION pg_temp.refused(rule text, name text, q text, why text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    RAISE EXCEPTION 'NO_ERROR';
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail)
    VALUES (rule, name, SQLERRM <> 'NO_ERROR' AND position(why IN SQLERRM) > 0,
            CASE WHEN SQLERRM = 'NO_ERROR' THEN 'was accepted but should be refused' ELSE SQLERRM END);
  END;
  PERFORM set_config('erp.reviewed', '', true);
END $$;

CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

-- A GSTIN with its correct check digit, from its first 14 characters (demo only).
CREATE FUNCTION pg_temp.gstin(p text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE cs constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; s int := 0; x int;
BEGIN
  FOR i IN 1..14 LOOP
    x := (strpos(cs, substr(p, i, 1)) - 1) * (CASE WHEN i % 2 = 1 THEN 1 ELSE 2 END);
    s := s + (x / 36) + (x % 36);
  END LOOP;
  RETURN p || substr(cs, ((36 - (s % 36)) % 36) + 1, 1);
END $$;

SET CONSTRAINTS ALL DEFERRED;

-- ---------- fixtures (demo), entered as setup (nobody acting) ----------
INSERT INTO app_user (full_name) VALUES ('DEMO DPO Owner Two'), ('DEMO DPO Owner'), ('DEMO DPO Purchase'), ('DEMO DPO Stores'), ('DEMO DPO Sales'), ('DEMO DPO Viewer'), ('DEMO DPO Head');
INSERT INTO user_role (user_id, role_id)
SELECT u.id, r.id FROM app_user u JOIN role r ON r.key = CASE u.full_name WHEN 'DEMO DPO Owner Two' THEN 'owner' WHEN 'DEMO DPO Owner' THEN 'owner' WHEN 'DEMO DPO Purchase' THEN 'purchase'
                                                      WHEN 'DEMO DPO Stores' THEN 'stores_dispatch' WHEN 'DEMO DPO Sales' THEN 'sales'
                                                      WHEN 'DEMO DPO Head' THEN 'accounts_head' ELSE 'view_only' END
 WHERE u.full_name LIKE 'DEMO DPO %';
CREATE FUNCTION pg_temp.uid(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.app_user WHERE full_name = n $$;
CREATE FUNCTION pg_temp.act(n text) RETURNS void LANGUAGE sql AS $$ SELECT set_config('erp.user_id', coalesce(pg_temp.uid(n)::text, ''), false) $$;
CREATE FUNCTION pg_temp.p(c text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.product WHERE erp.product_label(id) = c $$;
CREATE FUNCTION pg_temp.v(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = n $$;
CREATE FUNCTION pg_temp.po(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.purchase_order WHERE note = n $$;
CREATE FUNCTION pg_temp.req(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.purchase_requisition WHERE note = n $$;

SELECT pg_temp.act('');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) VALUES
  ('7228', 'HSN', 'DEMO Bars and rods of other alloy steel', 'verified', pg_temp.uid('DEMO DPO Owner'), now()),
  ('7225', 'HSN', 'DEMO Flat-rolled alloy steel', 'verified', pg_temp.uid('DEMO DPO Owner'), now());
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT id, 18, daterange(DATE '2017-07-01', NULL), pg_temp.uid('DEMO DPO Owner'), now() FROM hsn_code;
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing steel'), ('D2', 'TOOL', 'DEMO Cold work');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level)
SELECT g.id, 'ROUND', 50, h.id, 'mm', 30000 FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT id, 1, 5500 FROM product;
INSERT INTO product (grade_id, shape_code, thickness_mm, hsn_id, reorder_basis, reorder_level)
SELECT g.id, 'PLATE', 20, h.id, 'kg', 1000 FROM grade g, hsn_code h WHERE g.code = 'D2' AND h.code = '7225';
INSERT INTO product (grade_id, shape_code, od_mm, id_mm, height_mm, hsn_id, reorder_basis, reorder_level)
SELECT g.id, 'RING', 200, 100, 50, h.id, 'pcs', 10 FROM grade g, hsn_code h WHERE g.code = 'D2' AND h.code = '7228';
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, is_active, status_reason)
SELECT g.id, 'ROUND', 80, h.id, false, 'DEMO no longer stocked' FROM grade g, hsn_code h WHERE g.code = 'EN31' AND h.code = '7228';
INSERT INTO product_mill_length (product_id, seq, length_mm) SELECT pg_temp.p('EN31 Round Ø80'), 1, 6000;

INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, credit_days)
VALUES ('DEMO DPO Mumbai Alloys', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AADCD1234E1Z'), 'AADCD1234E', '27', 45),
       ('DEMO DPO Gujarat Mills', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('24AADCG5678F1Z'), 'AADCG5678F', '24', 30),
       ('DEMO DPO Grinders', ARRAY[list_entry_id('vendor_type', 'Machining & Grinding')], pg_temp.gstin('27AADCH2222G1Z'), 'AADCH2222G', '27', 15);
INSERT INTO vendor (legal_name, type_ids, gstin, pan, state_code, purchase_hold, purchase_hold_reason)
VALUES ('DEMO DPO Held Supplier', ARRAY[list_entry_id('vendor_type', 'Supplier')], pg_temp.gstin('27AADCJ3333H1Z'), 'AADCJ3333H', '27', true, 'DEMO quality complaints');
INSERT INTO vendor (legal_name, type_ids, is_unregistered, state_code)
VALUES ('DEMO DPO Unregistered Trader', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '27');
INSERT INTO vendor (legal_name, type_ids, is_overseas, state_code, country_code)
VALUES ('DEMO DPO Nordic Steel', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '96', 'SE');


SET CONSTRAINTS ALL DEFERRED;
CREATE FUNCTION pg_temp.v2(n text) RETURNS bigint LANGUAGE sql AS $$ SELECT id FROM erp.vendor WHERE legal_name = n $$;

-- ---------- 2R1-O03: unregistered suppliers (owner, 12 Nov 2026) ----------
SELECT pg_temp.eq('2R1-O03', 'An unregistered supplier in India can be used on a purchase order', vendor_po_problem(pg_temp.v('DEMO DPO Unregistered Trader')), NULL::text);
SELECT pg_temp.act('DEMO DPO Purchase');
SELECT pg_temp.ok('2R1-O03', 'Purchase makes a draft order to the unregistered supplier',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note) VALUES (1, pg_temp.v('DEMO DPO Unregistered Trader'), DATE '2026-11-12', DATE '2026-11-14', 0, 'paid', pg_temp.uid('DEMO DPO Purchase'), false, 'DEMO UNREG')$q$);
SELECT pg_temp.refused('2R1-O03', 'An overseas supplier stays refused until the import questions are answered',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state) VALUES (1, pg_temp.v('DEMO DPO Nordic Steel'), DATE '2026-11-12', DATE '2026-11-14', 0, 'paid', pg_temp.uid('DEMO DPO Purchase'), false)$q$, 'overseas');

-- ---------- 2R1-O13: a draft sent before the rate is final ----------
SELECT pg_temp.ok('2R1-O13', 'A draft with a line but no rate',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note) VALUES (1, pg_temp.v('DEMO DPO Mumbai Alloys'), DATE '2026-11-12', DATE '2026-11-14', 45, 'paid', pg_temp.uid('DEMO DPO Purchase'), false, 'DEMO DRAFT1');
     INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, hsn_id) VALUES (pg_temp.po('DEMO DRAFT1'), 1, pg_temp.p('EN31 Round Ø50'), 2000, 'kg', 2000, (SELECT hsn_id FROM product WHERE id = pg_temp.p('EN31 Round Ø50')))$q$);
SELECT pg_temp.refused('2R1-O13', 'A draft send without its draft reference (DPO) is refused',
  $q$INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by, draft) VALUES (pg_temp.po('DEMO DRAFT1'), 0, 'whatsapp', now(), pg_temp.uid('DEMO DPO Purchase'), true)$q$, 'draft reference');
SELECT pg_temp.refused('2R1-O13', 'A draft is never sent as a confirmed order',
  $q$INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by) VALUES (pg_temp.po('DEMO DRAFT1'), 0, 'whatsapp', now(), pg_temp.uid('DEMO DPO Purchase'))$q$, 'Only a confirmed order');
SELECT pg_temp.refused('2R1-O13', 'A draft reference needs the wording of the rate column ("As negotiated" or "Through broker")',
  $q$WITH n AS (SELECT * FROM next_document_number('purchase_order_draft', 'purchase_order_draft', DATE '2026-11-12', pg_temp.uid('DEMO DPO Purchase')))
     UPDATE purchase_order SET draft_number = n.formatted, draft_document_number_id = n.id FROM n WHERE note = 'DEMO DRAFT1'$q$, 'purchase_order_draft_numbered');
SELECT pg_temp.eq('2R1-O13', 'The refused attempt left no gap in the DPO series', (SELECT count(*) FROM document_number WHERE series_key = 'purchase_order_draft'), 0::bigint);
SELECT pg_temp.ok('2R1-O13', 'The first draft send gives DPO/26-27/0001 ("Through broker") and is recorded',
  $q$WITH n AS (SELECT * FROM next_document_number('purchase_order_draft', 'purchase_order_draft', DATE '2026-11-12', pg_temp.uid('DEMO DPO Purchase')))
     UPDATE purchase_order SET draft_number = n.formatted, draft_document_number_id = n.id, draft_rate_wording = 'through_broker' FROM n WHERE note = 'DEMO DRAFT1';
     INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by, draft) VALUES (pg_temp.po('DEMO DRAFT1'), 0, 'whatsapp', now(), pg_temp.uid('DEMO DPO Purchase'), true)$q$);
SELECT pg_temp.eq('2R1-O13', 'The draft reference is DPO/26-27/0001', (SELECT draft_number FROM purchase_order WHERE note = 'DEMO DRAFT1'), 'DPO/26-27/0001');
SELECT pg_temp.eq('2R1-O13', 'A draft sent stays a draft, without a PO number', (SELECT status || '/' || coalesce(number, '—') FROM purchase_order WHERE note = 'DEMO DRAFT1'), 'draft/—');
SELECT pg_temp.refused('2R1-O13', 'The draft reference never changes',
  $q$UPDATE purchase_order SET draft_number = 'DPO/26-27/0099' WHERE note = 'DEMO DRAFT1'$q$, 'given once');
SELECT pg_temp.refused('2R1-O13', 'The vendor of a draft already sent cannot be changed',
  $q$UPDATE purchase_order SET vendor_id = pg_temp.v('DEMO DPO Gujarat Mills') WHERE note = 'DEMO DRAFT1'$q$, 'already sent to its vendor');
SELECT pg_temp.ok('2R1-O13', 'The draft is changed (2500 kg) and sent again; both sends are kept',
  $q$UPDATE purchase_order_line SET quantity = 2500, weight_kg = 2500 WHERE po_id = pg_temp.po('DEMO DRAFT1');
     INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by, draft) VALUES (pg_temp.po('DEMO DRAFT1'), 0, 'email', now(), pg_temp.uid('DEMO DPO Purchase'), true)$q$);
SELECT pg_temp.eq('2R1-O10', 'Two draft sends recorded, each with who, how and when', (SELECT count(*) FROM purchase_order_send WHERE po_id = pg_temp.po('DEMO DRAFT1') AND draft AND recorded_by IS NOT NULL), 2::bigint);
SELECT pg_temp.refused('2R1-O13', 'A draft without rates cannot be confirmed',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO DRAFT1'), review_version('purchase_order', pg_temp.po('DEMO DRAFT1')));
     UPDATE purchase_order_line SET hsn_rate_id = gst_rate_line_on(hsn_id, DATE '2026-11-12'), gst_rate = 18 WHERE po_id = pg_temp.po('DEMO DRAFT1');
     WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-11-12', pg_temp.uid('DEMO DPO Purchase')))
     UPDATE purchase_order SET status = 'confirmed', number = n.formatted, document_number_id = n.id, confirmed_by = pg_temp.uid('DEMO DPO Purchase'), confirmed_at = now()
       FROM n WHERE note = 'DEMO DRAFT1'$q$, 'enter the rate');
SELECT pg_temp.eq('2R1-O09', 'The refused Confirm used no PO number (gap-free)', (SELECT count(*) FROM document_number WHERE series_key = 'purchase_order'), 0::bigint);
-- The rate is settled: 2500 kg × ₹95.50 = ₹2,38,750 + 18% = ₹2,81,725, above the ₹1,00,000 limit set here.
SELECT pg_temp.act('DEMO DPO Owner');
UPDATE purchase_settings SET po_approval_limit = 100000.00;
SELECT pg_temp.act('DEMO DPO Purchase');
UPDATE purchase_order_line SET rate = 95.50, rate_basis = 'per_kg', hsn_rate_id = gst_rate_line_on(hsn_id, DATE '2026-11-12'), gst_rate = 18 WHERE po_id = pg_temp.po('DEMO DRAFT1');
SELECT pg_temp.refused('2R1-O04', 'Purchase confirming the settled draft above the limit cannot approve it at the same time',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO DRAFT1'), review_version('purchase_order', pg_temp.po('DEMO DRAFT1')));
     WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-11-12', pg_temp.uid('DEMO DPO Purchase')))
     UPDATE purchase_order SET status = 'confirmed', approval = 'approved', approved_by = pg_temp.uid('DEMO DPO Purchase'), approved_at = now(), number = n.formatted, document_number_id = n.id,
            confirmed_by = pg_temp.uid('DEMO DPO Purchase'), confirmed_at = now() FROM n WHERE note = 'DEMO DRAFT1'$q$, 'Only an Owner');
SELECT pg_temp.ok('2R1-O04', 'Purchase confirms the settled draft: PO/26-27/0001, waiting for the Owner (O04 at Confirm, when the value is known)',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO DRAFT1'), review_version('purchase_order', pg_temp.po('DEMO DRAFT1')));
     WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-11-12', pg_temp.uid('DEMO DPO Purchase')))
     UPDATE purchase_order SET status = 'confirmed', approval = 'pending', number = n.formatted, document_number_id = n.id, confirmed_by = pg_temp.uid('DEMO DPO Purchase'), confirmed_at = now()
       FROM n WHERE note = 'DEMO DRAFT1'$q$);
SELECT pg_temp.eq('2R1-O13', 'The confirmed order keeps its draft reference beside its PO number', (SELECT number || ' against ' || draft_number FROM purchase_order WHERE note = 'DEMO DRAFT1'), 'PO/26-27/0001 against DPO/26-27/0001');
SELECT pg_temp.refused('2R1-O10', 'A confirmed order is no longer sent as a draft',
  $q$INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by, draft) VALUES (pg_temp.po('DEMO DRAFT1'), 0, 'email', now(), pg_temp.uid('DEMO DPO Purchase'), true)$q$, 'Only a draft');
SELECT pg_temp.refused('2R1-O04', 'The order still waits for the Owner before it is sent',
  $q$INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by) VALUES (pg_temp.po('DEMO DRAFT1'), 0, 'email', now(), pg_temp.uid('DEMO DPO Purchase'))$q$, 'approval');

-- ---------- 2R1-O04: the Owner's own large order ----------
SELECT pg_temp.act('DEMO DPO Owner');
SELECT pg_temp.ok('2R1-O04', 'The Owner makes an order of ₹2,81,725 with GST',
  $q$INSERT INTO purchase_order (company_id, vendor_id, po_date, delivery_date, payment_days, freight_terms, created_by, inter_state, note) VALUES (1, pg_temp.v('DEMO DPO Mumbai Alloys'), DATE '2026-11-12', DATE '2026-11-14', 45, 'paid', pg_temp.uid('DEMO DPO Owner'), false, 'DEMO OWNER BIG');
     INSERT INTO purchase_order_line (po_id, line_no, product_id, quantity, unit, weight_kg, rate, rate_basis, hsn_id, hsn_rate_id, gst_rate) VALUES (pg_temp.po('DEMO OWNER BIG'), 1, pg_temp.p('EN31 Round Ø50'), 2500, 'kg', 2500, 95.50, 'per_kg',
       (SELECT hsn_id FROM product WHERE id = pg_temp.p('EN31 Round Ø50')), gst_rate_line_on((SELECT hsn_id FROM product WHERE id = pg_temp.p('EN31 Round Ø50')), DATE '2026-11-12'), 18)$q$);
SELECT pg_temp.refused('2R1-O04', 'The Owner cannot record another person as the approver of his Confirm',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO OWNER BIG'), review_version('purchase_order', pg_temp.po('DEMO OWNER BIG')));
     WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-11-12', pg_temp.uid('DEMO DPO Owner')))
     UPDATE purchase_order SET status = 'confirmed', approval = 'approved', approved_by = pg_temp.uid('DEMO DPO Owner Two'), approved_at = now(), number = n.formatted, document_number_id = n.id,
            confirmed_by = pg_temp.uid('DEMO DPO Owner'), confirmed_at = now() FROM n WHERE note = 'DEMO OWNER BIG'$q$, 'Only an Owner');
SELECT pg_temp.ok('2R1-O04', 'The Owner''s own Confirm above the limit is his approval: no separate Approve step',
  $q$SELECT require_reviewed('purchase_order', pg_temp.po('DEMO OWNER BIG'), review_version('purchase_order', pg_temp.po('DEMO OWNER BIG')));
     WITH n AS (SELECT * FROM next_document_number('purchase_order', 'purchase_order', DATE '2026-11-12', pg_temp.uid('DEMO DPO Owner')))
     UPDATE purchase_order SET status = 'confirmed', approval = 'approved', approved_by = pg_temp.uid('DEMO DPO Owner'), approved_at = now(), approval_note = 'Confirmed by an Owner',
            number = n.formatted, document_number_id = n.id, confirmed_by = pg_temp.uid('DEMO DPO Owner'), confirmed_at = now() FROM n WHERE note = 'DEMO OWNER BIG'$q$);
SELECT pg_temp.ok('2R1-O04', 'The Owner''s own large order is sent at once',
  $q$INSERT INTO purchase_order_send (po_id, revision, via, sent_at, recorded_by) VALUES (pg_temp.po('DEMO OWNER BIG'), 0, 'email', now(), pg_temp.uid('DEMO DPO Owner'))$q$);
SELECT pg_temp.eq('2R1-O04', 'It is in the activity log, approved by the Owner who confirmed it',
  (SELECT count(*) FROM activity_log a WHERE a.table_name = 'purchase_order' AND a.record_id = pg_temp.po('DEMO OWNER BIG')::text AND a.changes->'approval'->>'new' = 'approved' AND a.user_id = pg_temp.uid('DEMO DPO Owner')), 1::bigint);

-- ---------- 2R1-O06: holidays ----------
SELECT pg_temp.act('DEMO DPO Purchase');
SELECT pg_temp.refused('2R1-O06', 'Purchase cannot add a holiday (company.settings, Owners)',
  $q$INSERT INTO public_holiday (company_id, holiday_date, name, created_by) VALUES (1, DATE '2026-11-09', 'DEMO Diwali', pg_temp.uid('DEMO DPO Purchase'))$q$, 'keep the holiday list');
SELECT pg_temp.act('DEMO DPO Owner');
SELECT pg_temp.ok('2R1-O06', 'An Owner adds Mon 9 Nov and Tue 10 Nov 2026 as holidays',
  $q$INSERT INTO public_holiday (company_id, holiday_date, name, created_by) VALUES (1, DATE '2026-11-09', 'DEMO Diwali', pg_temp.uid('DEMO DPO Owner')), (1, DATE '2026-11-10', 'DEMO Diwali (2nd day)', pg_temp.uid('DEMO DPO Owner'))$q$);
SELECT pg_temp.eq('2R1-O06', 'From Saturday 7 Nov the next working day skips the Sunday and both holidays: Wednesday 11 Nov', next_working_day(DATE '2026-11-07'), DATE '2026-11-11');
SELECT pg_temp.refused('2R1-O06', 'The same day twice is refused', $q$INSERT INTO public_holiday (company_id, holiday_date, name, created_by) VALUES (1, DATE '2026-11-09', 'DEMO again', pg_temp.uid('DEMO DPO Owner'))$q$, 'public_holiday_date_uq');
SELECT pg_temp.refused('2R1-O06', 'A holiday is never deleted', $q$DELETE FROM public_holiday WHERE holiday_date = DATE '2026-11-10'$q$, 'never deleted');
SELECT pg_temp.refused('2R1-O06', 'A holiday is deactivated only with a reason', $q$UPDATE public_holiday SET is_active = false WHERE holiday_date = DATE '2026-11-10'$q$, 'public_holiday_reason');
SELECT pg_temp.ok('2R1-O06', 'The Owner deactivates 10 Nov with a reason', $q$UPDATE public_holiday SET is_active = false, status_reason = 'DEMO office open' WHERE holiday_date = DATE '2026-11-10'$q$);
SELECT pg_temp.eq('2R1-O06', 'Now the next working day after Saturday 7 Nov is Tuesday 10 Nov', next_working_day(DATE '2026-11-07'), DATE '2026-11-10');
SELECT pg_temp.refused('2R1-O06', 'A holiday''s date never changes', $q$UPDATE public_holiday SET holiday_date = DATE '2026-11-12' WHERE holiday_date = DATE '2026-11-09'$q$, 'date never changes');

-- ---------- summary ----------
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;

ROLLBACK;
