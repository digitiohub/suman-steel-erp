-- After migration 025: every earlier product keeps its name, size and weight; a structural section can be added beside them.
\set ON_ERROR_STOP 1
SET search_path = erp, public;
CREATE TEMP TABLE r (name text, ok boolean, detail text);
CREATE FUNCTION pg_temp.eq(name text, got anyelement, want anyelement) RETURNS void LANGUAGE sql AS $$
  INSERT INTO r VALUES (name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want))
$$;
SELECT pg_temp.eq('All three earlier products are there', (SELECT count(*) FROM public.demo_before), 3::bigint);
SELECT pg_temp.eq('None changed its name, size or weight', (SELECT count(*) FROM public.demo_before b JOIN product p USING (id)
   WHERE (b.label, b.size_key, b.bar, b.piece) IS DISTINCT FROM (product_label(p.id), p.size_key, calc_weight_kg(p.id, 1000, 3),
         product_piece_weight_kg(p.id, CASE WHEN p.shape_code = 'PLATE' THEN '{"width": 1000, "length": 2000}'::jsonb ELSE '{}' END))), 0::bigint);
INSERT INTO product (grade_id, shape_code, height_mm, kg_per_m, hsn_id) SELECT g.id, 'BEAM', 200, 25.4, h.id FROM grade g, hsn_code h;
SELECT pg_temp.eq('A beam is added beside them', (SELECT product_label(id) FROM product WHERE shape_code = 'BEAM'), 'EN31 Beam ISMB 200');
SELECT name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, detail FROM r;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM r WHERE NOT ok) THEN RAISE EXCEPTION 'upgrade test 025 failed'; END IF; END $$;
