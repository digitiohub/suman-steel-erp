-- Realistic demo data as the version before migration 014 (grades and products) wrote it: what an upgraded
-- database may already hold. Used by db/tests/upgrade/014_after_test.sql and server/test/upgrade/.
-- Invented demo data only; entered as setup (nobody acting).
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade Owner');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at)
SELECT x.code, 'HSN', x.d, 'verified', u.id, now() FROM app_user u,
       (VALUES ('7228', 'DEMO Bars and rods of alloy steel'), ('7224', 'DEMO Alloy steel blocks')) x(code, d)
 WHERE u.full_name = 'DEMO Upgrade Owner';
INSERT INTO tally_stock_item (company_id, name, hsn_id, unit) SELECT 1, 'DEMO Old Alloy Bars 7228', id, 'kg' FROM hsn_code WHERE code = '7228';

-- Grades: EN31 with an extra spelling; P-20 whose own code was also written as an alias, and its DIN as a spelling;
-- D2 with no spelling; EN24 made inactive (no reason was kept then).
INSERT INTO grade (code, material_code, din_number, description, is_active) VALUES
  ('EN31', 'ALLOY', NULL, 'DEMO bearing steel (before 014)', true),
  ('P-20', 'TOOL', '1.2311', 'DEMO mould steel (before 014)', true),
  ('D2', 'TOOL', '1.2379', 'DEMO cold-work steel (before 014)', true),
  ('EN24', 'ALLOY', NULL, 'DEMO grade no longer stocked (before 014)', false);
INSERT INTO grade_alias (alias_key, grade_id) SELECT k, id FROM grade, unnest(ARRAY['535A99']) k WHERE code = 'EN31';
INSERT INTO grade_alias (alias_key, grade_id) SELECT k, id FROM grade, unnest(ARRAY['P20', '1.2311']) k WHERE code = 'P-20';

-- Products: rounds and flats as the old four shapes held them, with mill lengths, reorder levels in mm and a Tally link.
INSERT INTO product (grade_id, shape_code, dia_mm, width_mm, thickness_mm, side_mm, hsn_id, reorder_basis, reorder_level, is_active)
SELECT g.id, x.shape, x.dia, x.w, x.t, x.s, h.id, x.basis, x.lvl, x.active
  FROM (VALUES ('EN31', 'ROUND', 50.00, NULL::numeric, NULL::numeric, NULL::numeric, '7228', 'mm', 30000.00, true),
               ('P-20', 'FLAT', NULL, 200.00, 100.00, NULL, '7224', 'mm', 2000.00, true),
               ('D2', 'SQUARE', NULL, NULL, NULL, 40.00, '7228', NULL, NULL, true),
               ('EN24', 'ROUND', 80.00, NULL, NULL, NULL, '7228', NULL, NULL, false)) x(grade, shape, dia, w, t, s, hsn, basis, lvl, active)
  JOIN grade g ON g.code = x.grade JOIN hsn_code h ON h.code = x.hsn
 ORDER BY g.code;
INSERT INTO product_mill_length (product_id, seq, length_mm)
SELECT p.id, m.seq, m.len FROM product p JOIN grade g ON g.id = p.grade_id,
       (VALUES (1, 6000), (2, 5500)) m(seq, len) WHERE g.code = 'EN31';
INSERT INTO product_tally_item (company_id, product_id, stock_item_id)
SELECT 1, p.id, s.id FROM product p JOIN grade g ON g.id = p.grade_id, tally_stock_item s
 WHERE g.code = 'EN31' AND s.name = 'DEMO Old Alloy Bars 7228';

-- An equivalence the previous version stored as approved (it held approved pairs only, with their approver).
INSERT INTO grade_equivalent (grade_a, grade_b, approved_by)
SELECT least(a.id, b.id), greatest(a.id, b.id), u.id FROM grade a, grade b, app_user u
 WHERE a.code = 'P-20' AND b.code = 'D2' AND u.full_name = 'DEMO Upgrade Owner';
