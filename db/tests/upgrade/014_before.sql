-- Data written before migration 014 (grades, products): what an upgraded database may already hold.
-- Invented demo data only.
SET search_path = erp, public;
INSERT INTO grade (code, material_code, description) VALUES
  ('EN31', 'ALLOY', 'DEMO grade before 014'), ('P-20', 'TOOL', 'DEMO grade before 014'), ('D2', 'TOOL', 'DEMO grade before 014');
-- P-20 already had its own code written as an alias, and an extra spelling; D2 had none.
INSERT INTO grade_alias (alias_key, grade_id) SELECT 'P20', id FROM grade WHERE code = 'P-20';
INSERT INTO grade_alias (alias_key, grade_id) SELECT '1.2311', id FROM grade WHERE code = 'P-20';
