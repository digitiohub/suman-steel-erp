-- =============================================================================
-- 025 — Structural sections: Channel (ISMC), Angle (ISA) and Beam (ISMB) (Phase 4a1)
--
-- Rules: docs/blueprint/Masters.md P06, P08; owner, 24 Nov 2026 ("the weight per metre of each section is typed in
-- by Purchase or an Owner; the program contains no section tables").
--   * a structural product carries its own weight per metre (kg, 3 decimals): weight = kg per metre × length
--   * one product per grade and section: the weight per metre is not part of the size, so a typing mistake in it
--     is corrected on the product (product.edit, logged), never by adding the section a second time
-- Every earlier product keeps its size, name and weight.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

ALTER TABLE shape DROP CONSTRAINT shape_code_known, DROP CONSTRAINT shape_dims_known;
ALTER TABLE shape
  ADD CONSTRAINT shape_code_known CHECK (code IN ('ROUND', 'FLAT', 'SQUARE', 'HEX', 'PLATE', 'BLOCK', 'RING', 'CIRCLE',
                                                  'ROUND_PIPE', 'SEAMLESS_TUBE', 'SQUARE_PIPE', 'RECT_PIPE', 'CHANNEL', 'ANGLE', 'BEAM')),
  ADD CONSTRAINT shape_dims_known CHECK ((dims || piece_dims) <@ ARRAY['dia', 'width', 'thickness', 'side', 'af', 'od', 'id', 'height', 'wall', 'length', 'kgm']
                                         AND cardinality(dims) >= 1);
INSERT INTO shape (code, name, formula, dims, piece_dims, per, nesting_allowed, mill_lengths, reorder_unit, sort_order) VALUES
  ('CHANNEL', 'Channel (ISMC)', 'kg per metre × L', '{height,kgm}',                 '{}', 'length', false, 'required', 'mm', 13),
  ('ANGLE',   'Angle (ISA)',    'kg per metre × L', '{width,height,thickness,kgm}', '{}', 'length', false, 'required', 'mm', 14),
  ('BEAM',    'Beam (ISMB)',    'kg per metre × L', '{height,kgm}',                 '{}', 'length', false, 'required', 'mm', 15);

ALTER TABLE product
  ADD COLUMN kg_per_m numeric(8,3) CONSTRAINT product_kg_per_m_check CHECK (kg_per_m > 0),
  ADD CONSTRAINT product_kg_per_m_structural CHECK ((shape_code IN ('CHANNEL', 'ANGLE', 'BEAM')) = (kg_per_m IS NOT NULL));

CREATE OR REPLACE FUNCTION dim_label(p_dim text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_dim
    WHEN 'dia' THEN 'diameter D' WHEN 'width' THEN 'width W' WHEN 'thickness' THEN 'thickness T' WHEN 'side' THEN 'side S'
    WHEN 'af' THEN 'across flats AF' WHEN 'od' THEN 'outer diameter OD' WHEN 'id' THEN 'inner diameter ID'
    WHEN 'height' THEN 'height H' WHEN 'wall' THEN 'wall thickness t' WHEN 'length' THEN 'length L'
    WHEN 'kgm' THEN 'weight per metre' ELSE p_dim END
$$;

-- As in 014, with the weight per metre and the angle's thickness.
CREATE OR REPLACE FUNCTION size_problem(p_shape text, p_dims jsonb, p_with_piece boolean DEFAULT false) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE
  s erp.shape; need text[]; k text; d jsonb := jsonb_strip_nulls(coalesce(p_dims, '{}'));
  od numeric; idia numeric; wall numeric; side numeric; w numeric; h numeric;
BEGIN
  SELECT * INTO s FROM erp.shape WHERE code = p_shape;
  IF s.code IS NULL THEN RETURN jsonb_build_object('dim', 'shape', 'message', 'Choose the shape from the list.'); END IF;
  need := s.dims || CASE WHEN p_with_piece THEN s.piece_dims ELSE '{}'::text[] END;
  FOREACH k IN ARRAY need LOOP
    IF d->>k IS NULL THEN
      RETURN jsonb_build_object('dim', k, 'message', 'Enter the ' || erp.dim_label(k) || CASE k WHEN 'kgm' THEN ' in kg.' ELSE ' in mm.' END);
    END IF;
    IF (d->>k)::numeric <= 0 THEN
      RETURN jsonb_build_object('dim', k, 'message', 'The ' || erp.dim_label(k) || CASE k WHEN 'kgm' THEN ' must be more than 0 kg.' ELSE ' must be more than 0 mm.' END);
    END IF;
  END LOOP;
  FOR k IN SELECT jsonb_object_keys(d) LOOP
    IF NOT k = ANY (need) THEN
      RETURN jsonb_build_object('dim', k, 'message', 'A ' || lower(s.name) || ' has no ' || erp.dim_label(k) || '.');
    END IF;
  END LOOP;
  od := (d->>'od')::numeric; idia := (d->>'id')::numeric; wall := (d->>'wall')::numeric;
  side := (d->>'side')::numeric; w := (d->>'width')::numeric; h := (d->>'height')::numeric;
  IF p_shape = 'RING' AND idia >= od THEN
    RETURN jsonb_build_object('dim', 'id', 'message', 'The inner diameter ID must be smaller than the outer diameter OD.');
  END IF;
  IF p_shape IN ('ROUND_PIPE', 'SEAMLESS_TUBE') AND 2 * wall >= od THEN
    RETURN jsonb_build_object('dim', 'wall', 'message', 'The wall thickness t must be less than half the outer diameter OD.');
  END IF;
  IF p_shape = 'SQUARE_PIPE' AND 2 * wall >= side THEN
    RETURN jsonb_build_object('dim', 'wall', 'message', 'The wall thickness t must be less than half the side S.');
  END IF;
  IF p_shape = 'RECT_PIPE' AND 2 * wall >= least(w, h) THEN
    RETURN jsonb_build_object('dim', 'wall', 'message', 'The wall thickness t must be less than half the smaller side (width W or height H).');
  END IF;
  IF p_shape = 'ANGLE' AND (d->>'thickness')::numeric >= least(w, h) THEN
    RETURN jsonb_build_object('dim', 'thickness', 'message', 'The thickness T must be less than the smaller leg (width W or height H).');
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION size_label(p_shape text, p_dims jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  dia text := trim_scale((p_dims->>'dia')::numeric)::text;      w text := trim_scale((p_dims->>'width')::numeric)::text;
  t text := trim_scale((p_dims->>'thickness')::numeric)::text;  s text := trim_scale((p_dims->>'side')::numeric)::text;
  af text := trim_scale((p_dims->>'af')::numeric)::text;        od text := trim_scale((p_dims->>'od')::numeric)::text;
  idia text := trim_scale((p_dims->>'id')::numeric)::text;      h text := trim_scale((p_dims->>'height')::numeric)::text;
  wall text := trim_scale((p_dims->>'wall')::numeric)::text;    len text := trim_scale((p_dims->>'length')::numeric)::text;
BEGIN
  RETURN CASE p_shape
    WHEN 'ROUND'         THEN 'Round Ø' || dia
    WHEN 'FLAT'          THEN 'Flat ' || w || ' × ' || t
    WHEN 'SQUARE'        THEN 'Square ' || s
    WHEN 'HEX'           THEN 'Hex AF ' || af
    WHEN 'PLATE'         THEN 'Plate ' || t || ' thick' || coalesce(' (' || w || ' × ' || len || ')', '')
    WHEN 'BLOCK'         THEN 'Block ' || w || ' × ' || t || coalesce(' × ' || len, '')
    WHEN 'RING'          THEN 'Ring OD ' || od || ' × ID ' || idia || ' × H ' || h
    WHEN 'CIRCLE'        THEN 'Circle Ø' || dia || ' × ' || t
    WHEN 'ROUND_PIPE'    THEN 'Round pipe OD ' || od || ' × ' || wall || ' wall'
    WHEN 'SEAMLESS_TUBE' THEN 'Seamless tube OD ' || od || ' × ' || wall || ' wall'
    WHEN 'SQUARE_PIPE'   THEN 'Square pipe ' || s || ' × ' || wall || ' wall'
    WHEN 'RECT_PIPE'     THEN 'Rectangle pipe ' || w || ' × ' || h || ' × ' || wall || ' wall'
    WHEN 'CHANNEL'       THEN 'Channel ISMC ' || h
    WHEN 'ANGLE'         THEN 'Angle ISA ' || w || ' × ' || h || ' × ' || t
    WHEN 'BEAM'          THEN 'Beam ISMB ' || h
  END;
END $$;

CREATE OR REPLACE FUNCTION product_dims(p erp.product) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('dia', p.dia_mm, 'width', p.width_mm, 'thickness', p.thickness_mm, 'side', p.side_mm,
         'af', p.af_mm, 'od', p.od_mm, 'id', p.id_mm, 'height', p.height_mm, 'wall', p.wall_mm, 'length', p.length_mm, 'kgm', p.kg_per_m))
$$;

-- The three weight functions: a structural section is its weight per metre × length; every other shape is unchanged.
CREATE OR REPLACE FUNCTION shape_weight_kg(p_shape text, p_dims jsonb, p_length_mm numeric, p_density numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_shape IN ('CHANNEL', 'ANGLE', 'BEAM') THEN round((p_dims->>'kgm')::numeric * p_length_mm / 1000, 3)
              ELSE round(erp.shape_volume_mm3(p_shape, p_dims, p_length_mm) * p_density / 1000000, 3) END
$$;
CREATE OR REPLACE FUNCTION calc_weight_kg(p_product bigint, p_length_mm numeric, p_pieces integer DEFAULT 1) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p.kg_per_m IS NOT NULL THEN round(p.kg_per_m * p_length_mm / 1000 * p_pieces, 3)
              ELSE round(erp.shape_volume_mm3(p.shape_code, erp.product_dims(p), p_length_mm) * erp.product_density(p.id) / 1000000 * p_pieces, 3) END
    FROM erp.product p WHERE p.id = p_product
$$;
CREATE OR REPLACE FUNCTION piece_calc_weight_kg(p_product bigint, p_pieces integer, p_length numeric, p_width numeric, p_section jsonb DEFAULT NULL)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p.kg_per_m IS NOT NULL THEN erp.calc_weight_kg(p.id, p_length, p_pieces)
              ELSE round(erp.shape_volume_mm3(p.shape_code,
                 erp.product_dims(p) || coalesce(p_section, '{}'::jsonb)
                   || CASE WHEN p.shape_code = 'PLATE' THEN jsonb_build_object('width', p_width, 'length', p_length) ELSE '{}'::jsonb END,
                 CASE WHEN s.per = 'length' THEN p_length END)
               * erp.product_density(p.id) / 1000000 * p_pieces, 3) END
    FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.id = p_product
$$;
