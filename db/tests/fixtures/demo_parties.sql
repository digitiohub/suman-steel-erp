-- DEMO DATA ONLY — loaded by `npm run demo:load`, never on a real server.
-- The loader refuses to run unless ERP_ENV=demo and the database name ends
-- in _demo; it wraps this file in one transaction. See docs/ops/demo_data.md.
--
-- Every name starts with "DEMO ". GSTINs and PANs are invented (the check
-- digit is correct so the screens accept them); phones are 90000 0000x;
-- emails use the reserved example.test domain.
--
--   6 customers: one with 2 plants, its Gujarat branch (same PAN, linked),
--                one unregistered, one blocked, one without a credit limit yet,
--                one overseas (export) customer in the United Arab Emirates, which
--                also has a delivery address in India ("Consignee in India")
--   6 vendors:   supplier, machining & grinding, transporter, broker,
--                MSME micro manufacturer, one overseas (import) supplier in Sweden
--   2 freight contracts and 2 vehicles for the transporter
-- Customer categories, contact designations and vendor types come from the
-- editable lists (owner, 25 Oct 2026); demo contacts use them.

SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

-- ---------- customers ----------
CREATE TEMP TABLE demo_customer (name text, gstin text, state char(2), unregistered boolean, status text, status_reason text, category text) ON COMMIT DROP;
INSERT INTO demo_customer VALUES
  ('DEMO Pune Precision Dies Pvt Ltd', '27AAPCP9001K1Z0', '27', false, 'active', NULL, 'Die & Mould maker'),
  ('DEMO Pune Precision Dies Pvt Ltd', '24AAPCP9001K1Z6', '24', false, 'active', NULL, 'Die & Mould maker'),
  ('DEMO Kolhapur Forgings LLP',       '27AADFK9002L1Z8', '27', false, 'active', NULL, 'Forging'),
  ('DEMO Bharat Moulds Pvt Ltd',       '27AAKCB9003M1ZD', '27', false, 'blocked', 'DEMO: cheque bounced on 12 Oct', 'Die & Mould maker'),
  ('DEMO Shree Ganesh Tools',          NULL,              '27', true,  'active', NULL, 'Trader');
INSERT INTO customer (legal_name, is_unregistered, gstin, pan, state_code, status, status_reason, category_id)
SELECT name, unregistered, gstin, substr(gstin, 3, 10), state, status, status_reason, list_entry_id('customer_category', category) FROM demo_customer;

-- An overseas (export) customer: no GSTIN, no PAN, GST state 96, a country (owner, 25 Oct 2026).
INSERT INTO customer (legal_name, is_overseas, state_code, country_code, category_id)
VALUES ('DEMO Gulf Tooling LLC', true, '96', 'AE', list_entry_id('customer_category', 'Die & Mould maker'));

-- plants: customer GSTIN (or name for the unregistered one), plant name, credit
CREATE TEMP TABLE demo_plant (gstin text, cname text, site_no int, plant text, basis text, days int, credit_limit numeric,
                              line1 text, city text, state char(2), pin text, contact text, mobile text, email text,
                              designation text DEFAULT 'Purchase', country char(2)) ON COMMIT DROP;
INSERT INTO demo_plant VALUES
  ('27AAPCP9001K1Z0', NULL, 1, 'DEMO Pune Precision Dies — Bhosari Plant', 'credit', 30, 300000,
   'Plot T-21, MIDC Bhosari', 'Pune', '27', '411026', 'DEMO Anil Purchaser', '9000000001', 'bhosari@example.test'),
  ('27AAPCP9001K1Z0', NULL, 2, 'DEMO Pune Precision Dies — Chakan Plant', 'credit', 45, 500000,
   'Gat 118, Chakan Industrial Area Phase II', 'Pune', '27', '410501', 'DEMO Meena Stores', '9000000002', 'chakan@example.test'),
  ('24AAPCP9001K1Z6', NULL, 1, 'DEMO Pune Precision Dies — Sanand Plant', 'credit', 45, 400000,
   'Plot 44, GIDC Sanand II', 'Ahmedabad', '24', '382110', 'DEMO Kiran Shah', '9000000003', 'sanand@example.test'),
  ('27AADFK9002L1Z8', NULL, 1, 'DEMO Kolhapur Forgings LLP', 'credit', 30, NULL,
   'B-12, Shiroli MIDC', 'Kolhapur', '27', '416122', 'DEMO Suresh Patil', '9000000004', NULL),
  ('27AAKCB9003M1ZD', NULL, 1, 'DEMO Bharat Moulds Pvt Ltd', 'credit', 60, 200000,
   'Gala 7, Vasai East Industrial Estate', 'Vasai', '27', '401208', 'DEMO Ramesh Rao', '9000000005', 'accounts@example.test'),
  (NULL, 'DEMO Shree Ganesh Tools', 1, 'DEMO Shree Ganesh Tools', 'advance', NULL, NULL,
   'Shop 3, Kalher Road', 'Bhiwandi', '27', '421302', 'DEMO Ganesh', '9000000006', NULL);
UPDATE demo_plant SET designation = 'Owner' WHERE cname = 'DEMO Shree Ganesh Tools';
-- Abroad: a country and no PIN (the UAE has no postal codes); reached by email.
INSERT INTO demo_plant (gstin, cname, site_no, plant, basis, days, credit_limit, line1, city, state, pin, contact, mobile, email, designation, country) VALUES
  (NULL, 'DEMO Gulf Tooling LLC', 1, 'DEMO Gulf Tooling LLC', 'advance', NULL, NULL,
   'Warehouse 7, Al Quoz Industrial Area 3', 'Dubai', '96', NULL, 'DEMO Gulf Buyer', NULL, 'gulf@example.test', 'Purchase', 'AE');

INSERT INTO customer_site (customer_id, site_no, plant_name, credit_basis, credit_days, credit_limit)
SELECT c.id, p.site_no, p.plant, p.basis, p.days, p.credit_limit
  FROM demo_plant p JOIN customer c ON (c.gstin = p.gstin) OR (p.gstin IS NULL AND c.gstin IS NULL AND c.legal_name = p.cname);

INSERT INTO address (customer_site_id, kind, is_default, line1, city, state_code, pincode, country_code)
SELECT s.id, k.kind, true, p.line1, p.city, p.state, p.pin, p.country
  FROM demo_plant p JOIN customer_site s ON s.plant_name = p.plant AND s.site_no = p.site_no
 CROSS JOIN (VALUES ('billing'), ('delivery')) k(kind);

-- WhatsApp is the mobile ("Same as mobile", ticked by default).
-- The overseas customer's goods may be delivered to a consignee in India (owner, 25 Oct 2026):
-- an Indian state and PIN, no country. Its billing address stays abroad.
INSERT INTO address (customer_site_id, kind, is_default, line1, line2, city, state_code, pincode)
SELECT s.id, 'delivery', false, 'DEMO Consignee godown, Gala 14', 'Rahnal Village', 'Bhiwandi', '27', '421302'
  FROM customer_site s WHERE s.plant_name = 'DEMO Gulf Tooling LLC';

INSERT INTO contact (customer_site_id, name, designation_id, mobile, whatsapp, email, is_primary)
SELECT s.id, p.contact, list_entry_id('contact_designation', p.designation), p.mobile, p.mobile, p.email, true
  FROM demo_plant p JOIN customer_site s ON s.plant_name = p.plant AND s.site_no = p.site_no;

-- ---------- vendors ----------
INSERT INTO vendor (legal_name, type_ids, is_unregistered, gstin, pan, state_code, credit_days, msme_udyam, msme_size, msme_activity)
SELECT d.name, ARRAY(SELECT list_entry_id('vendor_type', t) FROM unnest(d.types) AS t), d.unregistered, d.gstin, d.pan, d.state, d.days, d.udyam, d.size, d.activity
  FROM (VALUES
    ('DEMO Gujarat Steel Mills Pvt Ltd', ARRAY['Supplier'],             false, '24AAECM9101A1Z4', 'AAECM9101A', '24', 30, NULL, NULL, NULL),
    ('DEMO Precision Machining Works',   ARRAY['Machining & Grinding'], false, '27AAFFM9102B1ZO', 'AAFFM9102B', '27', 15, NULL, NULL, NULL),
    ('DEMO Roadways',                    ARRAY['Transporter'],          false, '27AAGFR9103C1ZF', 'AAGFR9103C', '27', 30, NULL, NULL, NULL),
    ('DEMO Steel Brokers',               ARRAY['Broker'],               true,  NULL, NULL, '27', 0, NULL, NULL, NULL),
    ('DEMO Heat Treat Industries',       ARRAY['Machining & Grinding'], false, '27AAHFH9105E1ZI', 'AAHFH9105E', '27', 15,
                                                                        'UDYAM-MH-26-0000001', 'micro', 'manufacturing')
  ) AS d(name, types, unregistered, gstin, pan, state, days, udyam, size, activity);

-- An overseas (import) supplier: no GSTIN, no PAN, GST state 96, a country (owner, 25 Oct 2026).
INSERT INTO vendor (legal_name, type_ids, is_overseas, state_code, country_code, credit_days)
VALUES ('DEMO Nordic Tool Steel AB', ARRAY[list_entry_id('vendor_type', 'Supplier')], true, '96', 'SE', 60);

INSERT INTO address (vendor_id, kind, is_default, line1, city, state_code, pincode, postal_code, country_code)
SELECT v.id, 'billing', true, a.line1, a.city, v.state_code, a.pin, a.postal, a.country
  FROM vendor v JOIN (VALUES
    ('DEMO Gujarat Steel Mills Pvt Ltd', 'Survey 210, Changodar', 'Ahmedabad', '382213', NULL, NULL),
    ('DEMO Precision Machining Works',   'Unit 5, Andheri Industrial Estate', 'Mumbai', '400053', NULL, NULL),
    ('DEMO Roadways',                    'Transport Nagar, Kalamboli', 'Navi Mumbai', '410218', NULL, NULL),
    ('DEMO Steel Brokers',               'Office 12, Lohar Chawl', 'Mumbai', '400002', NULL, NULL),
    ('DEMO Heat Treat Industries',       'Plot 9, Taloja MIDC', 'Navi Mumbai', '410208', NULL, NULL),
    ('DEMO Nordic Tool Steel AB',        'Bruksgatan 1', 'Hagfors', NULL, '683 01', 'SE')) a(name, line1, city, pin, postal, country) ON a.name = v.legal_name;

INSERT INTO contact (vendor_id, name, designation_id, mobile, whatsapp, email, is_primary)
SELECT v.id, c.name, list_entry_id('contact_designation', 'Sales'), c.mobile, c.mobile, c.email, true
  FROM vendor v JOIN (VALUES
    ('DEMO Gujarat Steel Mills Pvt Ltd', 'DEMO Mills Sales Desk', '9000000007', 'mills@example.test'),
    ('DEMO Precision Machining Works',   'DEMO Prakash', '9000000008', NULL),
    ('DEMO Roadways',                    'DEMO Booking Office', '9000000009', 'booking@example.test'),
    ('DEMO Steel Brokers',               'DEMO Broker', '9000000000', NULL),
    ('DEMO Heat Treat Industries',       'DEMO Harish', '9000000001', NULL),
    -- An international number (+ and the country code) — only for an overseas party.
    ('DEMO Nordic Tool Steel AB',        'DEMO Export Desk', '+469000000002', 'export@example.test')) c(vname, name, mobile, email) ON c.vname = v.legal_name;

-- ---------- freight contracts (draft; an Owner finalizes) ----------
INSERT INTO freight_contract (transporter_id, from_city, to_city, vehicle_type, rate_basis, rate, minimum_charge, effective)
SELECT v.id, f.from_city, f.to_city, f.vehicle, f.basis, f.rate, f.minimum, daterange(f.from_date, f.to_date, '[]')
  FROM vendor v JOIN (VALUES
    ('Mumbai', 'Pune',   'any',        'per_kg',   2.50, 1500.00, DATE '2026-04-01', DATE '2027-03-31'),
    ('Mumbai', 'Nashik', '407 tempo',  'per_trip', 6500.00, NULL, DATE '2026-04-01', DATE '2027-03-31')) f(from_city, to_city, vehicle, basis, rate, minimum, from_date, to_date)
    ON v.legal_name = 'DEMO Roadways';

-- ---------- vehicles of the transporter (type from the Vehicle types list) ----------
INSERT INTO vendor_vehicle (vendor_id, vehicle_no, vehicle_type_id)
SELECT v.id, x.no, list_entry_id('vehicle_type', x.kind) FROM vendor v
 CROSS JOIN (VALUES ('MH04AB1234', '407 tempo'), ('MH43BX5678', 'Truck')) x(no, kind)
 WHERE v.legal_name = 'DEMO Roadways';

SELECT set_config('erp.reason', '', true);
