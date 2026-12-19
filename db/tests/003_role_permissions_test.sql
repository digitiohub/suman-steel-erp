-- Tests for db/schema/003_role_permissions.sql — every test names the control it proves.
-- Run with db/tests/run.sh. Everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail)
  VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

CREATE FUNCTION pg_temp.has(role_key text, perm text) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE r.key = role_key AND rp.permission_key = perm)
$$;

SELECT pg_temp.eq('Roles', 'Exactly 63 permissions exist (sales.rfq.create added in Phase 4a2; owner-approved table, 12 Oct 2026; master.approve added 24 Oct 2026; master.list.manage added 25 Oct 2026; tax.approve and company.settings added 25 Oct 2026, step 2b1; grade.manage added 28 Oct 2026, step 2b2; grn.weight.post_with_difference, grn.weight.review, opening_stock.approve, opening_stock.value.approve and stock.rack.manage added 15 Nov 2026, step 3b1; qc.mark, qc.release, vendor_return.create, mtc.attach and grn.reversal.request added 17 Nov 2026, step 3b2; sales.enquiry.create and sales.settings.edit added in Phase 4a1)', (SELECT count(*) FROM permission), 63::bigint);
SELECT pg_temp.eq('Roles', 'The first-draft keys are gone (sales.order.approve, stock.adjust)',
  (SELECT count(*) FROM permission WHERE key IN ('sales.order.approve', 'stock.adjust')), 0::bigint);
SELECT pg_temp.eq('Roles', 'Every permission has a group from the table',
  (SELECT count(*) FROM permission WHERE "group" = 'Other'), 0::bigint);
SELECT pg_temp.eq('Roles', 'The Owner holds every permission',
  (SELECT count(*) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE r.is_owner), (SELECT count(*) FROM permission));
SELECT pg_temp.eq('Roles', 'Margins are Owners only (margin.view, report.profit.view)',
  (SELECT count(*) FROM role_permission WHERE permission_key IN ('margin.view', 'report.profit.view')), 2::bigint);
SELECT pg_temp.eq('Roles', 'Only the Owner approves vendor payments', (SELECT count(*) FROM role_permission WHERE permission_key = 'money.payment.approve'), 1::bigint);
SELECT pg_temp.eq('Roles', 'Accounts head approves purchase bills; Accounts does not',
  pg_temp.has('accounts_head', 'purchase.bill.approve') AND NOT pg_temp.has('accounts', 'purchase.bill.approve'), true);
SELECT pg_temp.eq('Roles', 'Stock adjustment is split: Accounts head enters, only the Owner approves',
  pg_temp.has('accounts_head', 'stock.adjust.enter') AND NOT pg_temp.has('accounts_head', 'stock.adjust.approve'), true);
SELECT pg_temp.eq('Roles', 'Credit override is Accounts head and Owner only',
  (SELECT count(*) FROM role_permission WHERE permission_key = 'customer.credit.override'), 2::bigint);
SELECT pg_temp.eq('Roles', 'Coordinators (Sales, Purchase) see costs but not margins',
  pg_temp.has('sales', 'cost.view') AND pg_temp.has('purchase', 'cost.view') AND NOT pg_temp.has('sales', 'margin.view'), true);
SELECT pg_temp.eq('Roles', 'View only sees, never changes',
  (SELECT count(*) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE r.key = 'view_only' AND rp.permission_key NOT LIKE '%.view'), 0::bigint);
SELECT pg_temp.eq('Roles', 'Cutting operator has exactly product.view, stock.view and stock.cut',
  (SELECT string_agg(rp.permission_key, ',' ORDER BY rp.permission_key) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE r.key = 'cutting_operator'),
  'product.view,stock.cut,stock.view');

\pset footer off
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, left(coalesce(detail, ''), 110) AS detail FROM t_result ORDER BY n;

DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;

ROLLBACK;
