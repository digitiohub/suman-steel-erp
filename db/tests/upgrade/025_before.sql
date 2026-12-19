-- Realistic demo data as the version before migration 025 (structural sections) wrote it: a round bar, a plate and a
-- pipe, with a reorder level. Used by 025_after_test.sql. Invented demo data only; entered as setup (nobody acting).
BEGIN;
SET search_path = erp, public;
INSERT INTO app_user (full_name) VALUES ('DEMO Upgrade25');
INSERT INTO hsn_code (code, kind, description, status, verified_by, verified_at) SELECT '7228', 'HSN', 'DEMO Bars', 'verified', id, now() FROM app_user WHERE full_name = 'DEMO Upgrade25';
INSERT INTO grade (code, material_code, description) VALUES ('EN31', 'ALLOY', 'DEMO Bearing');
INSERT INTO product (grade_id, shape_code, dia_mm, hsn_id, reorder_basis, reorder_level) SELECT g.id, 'ROUND', 50, h.id, 'mm', 30000 FROM grade g, hsn_code h;
INSERT INTO product (grade_id, shape_code, thickness_mm, hsn_id) SELECT g.id, 'PLATE', 20, h.id FROM grade g, hsn_code h;
INSERT INTO product (grade_id, shape_code, od_mm, wall_mm, hsn_id) SELECT g.id, 'ROUND_PIPE', 60.3, 3.91, h.id FROM grade g, hsn_code h;
CREATE TABLE public.demo_before AS SELECT p.id, product_label(p.id) AS label, p.size_key, calc_weight_kg(p.id, 1000, 3) AS bar,
       product_piece_weight_kg(p.id, CASE WHEN p.shape_code = 'PLATE' THEN '{"width": 1000, "length": 2000}'::jsonb ELSE '{}' END) AS piece FROM product p;
COMMIT;
