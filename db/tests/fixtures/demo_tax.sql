-- DEMO DATA ONLY — loaded by `npm run demo:load` after demo_parties.sql, in the
-- same transaction, never on a real server (see docs/ops/demo_data.md).
-- Phase 2b1: HSN/SAC codes with their GST rates, charges, a Tally ledger list
-- and Tally stock items. Every description and name starts with "DEMO ".
--
--   HSN 7224, 7228, 7225, 7219, 7208 — steel (verified, 18%); 7226 provisional
--   SAC 996511 freight (5%), 998540 packing (18%), 996331 food (5%) — verified
--   3 charges: FRT freight inward (confirmed by the CA), PKG packing, FOOD hotel
--   and food (GST not claimable) — the last two wait for the CA
--   17 Tally ledgers (GST, freight, round-off, expenses); none mapped yet, so the
--   GST ledgers screen starts with every head waiting
--   3 Tally stock items (kg), one per steel HSN
--
-- Verifying a code or recording the CA needs a person: an inactive
-- "DEMO Data Loader" user stands for the demo set-up.

SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

INSERT INTO app_user (full_name, is_active, disabled_reason) VALUES ('DEMO Data Loader', false, 'DEMO: stands for the demo set-up; never logs in');

-- ---------- HSN / SAC codes (G04) and their rates (G05) ----------
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
SELECT c.code, c.kind, c.description, c.status,
       CASE WHEN c.status = 'verified' THEN u.id END, CASE WHEN c.status = 'verified' THEN now() END
  FROM (VALUES
    ('7224',   'HSN', 'DEMO Other alloy steel in ingots and semi-finished forms', 'verified'),
    ('7228',   'HSN', 'DEMO Bars and rods of other alloy steel',                  'verified'),
    ('7225',   'HSN', 'DEMO Flat-rolled products of other alloy steel, 600 mm or wider', 'verified'),
    ('7219',   'HSN', 'DEMO Flat-rolled products of stainless steel',             'verified'),
    ('7208',   'HSN', 'DEMO Flat-rolled products of iron, hot-rolled',            'verified'),
    ('7226',   'HSN', 'DEMO Flat-rolled alloy steel under 600 mm (to be checked)', 'provisional'),
    ('996511', 'SAC', 'DEMO Road transport of goods (freight)',                    'verified'),
    ('998540', 'SAC', 'DEMO Packing services',                                     'verified'),
    ('996331', 'SAC', 'DEMO Food and beverage services (hotel)',                   'verified')
  ) AS c(code, kind, description, status)
 CROSS JOIN app_user u WHERE u.full_name = 'DEMO Data Loader';

-- Usable lines: made usable by the (demo) approver (owner's answer, 26 Oct 2026).
INSERT INTO hsn_rate (hsn_id, gst_rate, effective, approved_by, approved_at)
SELECT h.id, r.rate, daterange(DATE '2017-07-01', NULL), (SELECT id FROM app_user WHERE full_name = 'DEMO Data Loader'), now()
  FROM hsn_code h JOIN (VALUES
    ('7224', 18), ('7228', 18), ('7225', 18), ('7219', 18), ('7208', 18), ('7226', 18),
    ('996511', 5), ('998540', 18), ('996331', 5)) r(code, rate) ON r.code = h.code;

-- ---------- Tally ledgers (TL05): the ledger list as exported from Tally ----------
INSERT INTO tally_ledger (company_id, name, tally_group)
SELECT c.id, l.name, l.grp FROM company c CROSS JOIN (VALUES
  ('DEMO Input CGST',          'Duties & Taxes'),
  ('DEMO Input SGST',          'Duties & Taxes'),
  ('DEMO Input IGST',          'Duties & Taxes'),
  ('DEMO Output CGST',         'Duties & Taxes'),
  ('DEMO Output SGST',         'Duties & Taxes'),
  ('DEMO Output IGST',         'Duties & Taxes'),
  ('DEMO RCM CGST Payable',    'Duties & Taxes'),
  ('DEMO RCM SGST Payable',    'Duties & Taxes'),
  ('DEMO RCM IGST Payable',    'Duties & Taxes'),
  ('DEMO TDS Payable',         'Duties & Taxes'),
  ('DEMO TCS Payable',         'Duties & Taxes'),
  ('DEMO Freight Inward',      'Purchase Accounts'),
  ('DEMO Purchase Steel',      'Purchase Accounts'),
  ('DEMO Sales Steel',         'Sales Accounts'),
  ('DEMO Round Off',           'Indirect Expenses'),
  ('DEMO Packing Charges',     'Indirect Expenses'),
  ('DEMO Staff Welfare',       'Indirect Expenses')) AS l(name, grp);

-- ---------- Charges (G07, G08, G10, G11, Purchase F01) ----------
INSERT INTO charge (code, name, sac_id, applies_to, add_to_landed_cost, itc_blocked, reverse_charge, purchase_ledger_id, sales_ledger_id)
SELECT x.code, x.name, h.id, x.applies_to, x.landed, x.itc_blocked, x.rcm,
       (SELECT id FROM tally_ledger WHERE name = x.purchase_ledger), (SELECT id FROM tally_ledger WHERE name = x.sales_ledger)
  FROM (VALUES
    ('FRT',  'DEMO Freight inward',  '996511', 'purchase', true,  false, true,  'DEMO Freight Inward',  NULL),
    ('PKG',  'DEMO Packing',         '998540', 'both',     true,  false, false, 'DEMO Packing Charges', NULL),
    ('FOOD', 'DEMO Hotel and food',  '996331', 'purchase', false, true,  false, 'DEMO Staff Welfare',   NULL)
  ) AS x(code, name, sac, applies_to, landed, itc_blocked, rcm, purchase_ledger, sales_ledger)
  JOIN hsn_code h ON h.code = x.sac;

-- Freight was checked by the (demo) CA: its SAC and GST settings are locked (G08).
UPDATE charge SET confirmed_by = u.id, confirmed_at = now(), ca_note = 'DEMO CA: road freight under reverse charge, mail of 20 Oct 2026', ca_date = DATE '2026-10-20'
  FROM app_user u WHERE u.full_name = 'DEMO Data Loader' AND charge.code = 'FRT';

-- ---------- Tally stock items (P14, TL06): one per HSN, in kg ----------
INSERT INTO tally_stock_item (company_id, name, hsn_id, unit)
SELECT (SELECT min(id) FROM company), s.name, h.id, 'kg'
  FROM (VALUES ('DEMO Alloy Steel Bars 7228', '7228'), ('DEMO Tool Steel Blocks 7224', '7224'), ('DEMO Stainless Flats 7219', '7219')) AS s(name, code)
  JOIN hsn_code h ON h.code = s.code;

SELECT set_config('erp.reason', '', true);
