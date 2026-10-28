-- DEMO DATA ONLY — loaded by `npm run demo:load` after demo_parties.sql and
-- demo_tax.sql, in the same transaction, never on a real server (see
-- docs/ops/demo_data.md). Phase 2b2: grades and products.
--
-- Every grade's description starts with "DEMO " (or its code does), so the demo
-- lock finds them. The grade codes themselves are the usual ones (EN31, P20 …)
-- so the screens look as they will with real data.
--
--   8 grades: EN31 (alloy, also written 535A99), P20 and DEMO 2311 (tool, both
--   DIN 1.2311, approved as equivalent), H13 (DIN 1.2344), D2, SS 304 (also
--   written AISI 304), EN8 and Inconel 718 (other: density on each product)
--   7 products in six shapes: EN31 Round Ø50, EN31 Hex AF 20, P20 Flat 100 × 50,
--   P20 Block 200 × 100 (sold by the piece; each block's length per piece), D2 Plate 20 thick (Nesting),
--   SS 304 Seamless tube OD 50 × 5, Inconel 718 Round Ø40 (8.19 g/cm³)
--   Minimum usable size: rounds 100 mm, flats 150 mm, plates 100 × 100 mm (RM02)

SET search_path = erp, public;
SELECT set_config('erp.reason', 'Demo data loaded by npm run demo:load', true);

-- ---------- grades (P03) and their other spellings (P04) ----------
INSERT INTO grade (code, material_code, din_number, description, created_by)
SELECT g.code, g.material, g.din, g.description, u.id
  FROM (VALUES
    ('EN31',        'ALLOY',     NULL,     'DEMO Bearing steel'),
    ('P20',         'TOOL',      '1.2311', 'DEMO Plastic mould steel'),
    ('DEMO 2311',   'TOOL',      '1.2311', 'DEMO Mould steel from another mill'),
    ('H13',         'TOOL',      '1.2344', 'DEMO Hot work die steel'),
    ('D2',          'TOOL',      '1.2379', 'DEMO Cold work die steel'),
    ('SS 304',      'STAINLESS', NULL,     'DEMO Austenitic stainless steel'),
    ('EN8',         'CARBON',    NULL,     'DEMO Medium carbon steel'),
    ('INCONEL 718', 'OTHER',     NULL,     'DEMO Nickel alloy')
  ) AS g(code, material, din, description)
 CROSS JOIN app_user u WHERE u.full_name = 'DEMO Data Loader';

INSERT INTO grade_alias (alias_key, alias, grade_id, created_by)
SELECT grade_key(a.alias), a.alias, g.id, (SELECT id FROM app_user WHERE full_name = 'DEMO Data Loader')
  FROM (VALUES ('EN31', '535A99'), ('SS 304', 'AISI 304'), ('EN8', '080M40')) AS a(code, alias)
  JOIN grade g ON g.code = a.code;

-- P20 = DEMO 2311 (same DIN number), approved by the demo set-up (P04).
INSERT INTO grade_equivalent (grade_a, grade_b, note, proposed_by, status, decided_by, decided_at)
SELECT least(a.id, b.id), greatest(a.id, b.id), 'DEMO mill certificate', u.id, 'approved', u.id, now()
  FROM grade a, grade b, app_user u WHERE a.code = 'P20' AND b.code = 'DEMO 2311' AND u.full_name = 'DEMO Data Loader';

-- ---------- products (P02, P06–P14, CT12) ----------
INSERT INTO product (grade_id, shape_code, dia_mm, width_mm, thickness_mm, af_mm, od_mm, wall_mm, length_mm, density, hsn_id, buy_unit, sell_unit, reorder_basis, reorder_level, nesting, created_by)
SELECT g.id, p.shape, p.dia, p.width, p.thickness, p.af, p.od, p.wall, p.len, p.density, h.id, p.buy, p.sell, p.basis, p.lvl, p.nesting, u.id
  FROM (VALUES
    ('EN31',        'ROUND',         50,   NULL, NULL, NULL, NULL, NULL, NULL::numeric, NULL::numeric, '7228', 'kg', 'kg',  'mm', 30000, false),
    ('EN31',        'HEX',           NULL, NULL, NULL, 20,   NULL, NULL, NULL, NULL,          '7228', 'kg', 'kg',  NULL, NULL,  false),
    ('P20',         'FLAT',          NULL, 100,  50,   NULL, NULL, NULL, NULL, NULL,          '7228', 'kg', 'kg',  'mm', 20000, false),
    ('P20',         'BLOCK',         NULL, 200,  100,  NULL, NULL, NULL, NULL, NULL,          '7224', 'kg', 'pcs', 'mm', 2000,  false),
    ('D2',          'PLATE',         NULL, NULL, 20,   NULL, NULL, NULL, NULL, NULL,          '7225', 'kg', 'kg',  'kg', 1000,  true),
    ('SS 304',      'SEAMLESS_TUBE', NULL, NULL, NULL, NULL, 50,   5,    NULL, NULL,          '7219', 'kg', 'm',   NULL, NULL,  false),
    ('INCONEL 718', 'ROUND',         40,   NULL, NULL, NULL, NULL, NULL, NULL, 8.19,          '7228', 'kg', 'kg',  NULL, NULL,  false)
  ) AS p(grade, shape, dia, width, thickness, af, od, wall, len, density, hsn, buy, sell, basis, lvl, nesting)
  JOIN grade g ON g.code = p.grade JOIN hsn_code h ON h.code = p.hsn
 CROSS JOIN app_user u WHERE u.full_name = 'DEMO Data Loader';

-- Mill lengths of the bars and the tube (P09): the first is the PO default.
INSERT INTO product_mill_length (product_id, seq, length_mm)
SELECT p.id, m.seq, m.len
  FROM (VALUES ('EN31 Round Ø50', 1, 5500), ('EN31 Round Ø50', 2, 6000), ('EN31 Hex AF 20', 1, 3000),
               ('P20 Flat 100 × 50', 1, 2200), ('P20 Flat 100 × 50', 2, 3000),
               ('SS 304 Seamless tube OD 50 × 5 wall', 1, 6000), ('INCONEL 718 Round Ø40', 1, 3000)) AS m(label, seq, len)
  JOIN product p ON product_label(p.id) = m.label;

-- Tally stock items (P14): same HSN and unit.
INSERT INTO product_tally_item (company_id, product_id, stock_item_id)
SELECT (SELECT min(id) FROM company), p.id, s.id
  FROM (VALUES ('EN31 Round Ø50', 'DEMO Alloy Steel Bars 7228'), ('P20 Flat 100 × 50', 'DEMO Alloy Steel Bars 7228'),
               ('P20 Block 200 × 100', 'DEMO Tool Steel Blocks 7224')) AS l(label, item)
  JOIN product p ON product_label(p.id) = l.label JOIN tally_stock_item s ON s.name = l.item;

-- The Owner's minimum usable length per shape (RM02).
UPDATE shape SET min_usable_mm = 100 WHERE code = 'ROUND';
UPDATE shape SET min_usable_mm = 150 WHERE code = 'FLAT';
UPDATE shape SET min_usable_width_mm = 100, min_usable_mm = 100 WHERE code = 'PLATE';

SELECT set_config('erp.reason', '', true);
