-- Upgrade test for db/schema/015 (Phase 3a): a database built up to 014 with the demo data of 015_before.sql,
-- then upgraded. The older vendors, products and approvals must still be found and used the same way.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

SELECT pg_temp.eq('O04', 'Upgrade: our company gets its purchase settings (₹5 lakh, 5%, no Owner upper limit) until the Owner sets his',
  (SELECT count(*)::text || ':' || min(po_approval_limit)::text || '/' || min(over_receipt_staff_pct)::text FROM purchase_settings), '1:500000.00/5.00');
SELECT pg_temp.eq('V05', 'Upgrade: the older supplier can be used on a purchase order', vendor_po_problem((SELECT id FROM vendor WHERE legal_name = 'DEMO Upgrade Alloys')), NULL::text);
SELECT pg_temp.eq('V05', 'Upgrade: the older transporter cannot (not a material-purchase type)',
  position('material purchase' IN vendor_po_problem((SELECT id FROM vendor WHERE legal_name = 'DEMO Upgrade Roadways'))) > 0, true);
SELECT pg_temp.eq('P09', 'Upgrade: the older product weighs the same on a purchase order line (10 bars × 5500 mm = 847.739 kg)',
  line_weight_kg((SELECT id FROM product LIMIT 1), 'bar', 10, (SELECT length_mm FROM product_mill_length LIMIT 1)), 847.739);
SELECT pg_temp.eq('G05', 'Upgrade: the older GST rate line is found for a purchase order date', gst_rate_line_on((SELECT id FROM hsn_code WHERE code = '7228'), DATE '2026-10-31') IS NOT NULL, true);
SELECT pg_temp.eq('013', 'Upgrade: an approval opened before the update still carries the same version (review_version unchanged for older kinds)',
  (SELECT bool_and(s.v = review_version(s.kind, s.id)) FROM public.upgrade_015_seen s), true);
SELECT pg_temp.eq('P13', 'Upgrade: the older reorder level (30000 mm) proposes 277.442 kg with 12000 mm in stock',
  (SELECT quantity FROM reorder_proposal((SELECT id FROM product LIMIT 1), 12000)), 277.442);
SELECT pg_temp.eq('C06', 'Upgrade: a vendor not used on any document is still "not in use" (a GSTIN typing mistake can be corrected)',
  party_in_use('vendor', (SELECT id FROM vendor WHERE legal_name = 'DEMO Upgrade Alloys')) IS NULL, true);

SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM t_result ORDER BY n;
DO $$
DECLARE f int;
BEGIN
  SELECT count(*) FILTER (WHERE NOT ok) INTO f FROM t_result;
  IF f > 0 THEN RAISE EXCEPTION '% upgrade test(s) failed', f; END IF;
END $$;
ROLLBACK;
