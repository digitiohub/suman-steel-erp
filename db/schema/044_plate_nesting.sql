-- =============================================================================
-- 044 — Plate nesting (Phase 5)
--
-- Rule: docs/blueprint/Operations.md CT12 — a plate of a product with the "Nesting" tick is cut only from a saved nest:
-- squares, rectangles, circles, rings and custom forms laid out on one plate. The Owner may skip the nest, with a reason.
-- The server works out the layout; this file checks it (inside the plate, nothing overlapping, every part placed).
-- Weighing the nest writes one finished cutting job per part (029), so stock, scrap and the cut reports need nothing new:
-- the plate goes out once, on the first part's job, which also carries the remnants, the scrap and the loss.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE TABLE plate_nest (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id     smallint NOT NULL REFERENCES company,
  piece_id       bigint NOT NULL REFERENCES stock_piece,
  machine_id     bigint NOT NULL REFERENCES machine,
  operator_id    bigint REFERENCES app_user,
  gap_mm         numeric(6,2) NOT NULL CONSTRAINT plate_nest_gap_check CHECK (gap_mm BETWEEN 0 AND 50),        -- between two parts: the blade or torch
  margin_mm      numeric(6,2) NOT NULL DEFAULT 5 CONSTRAINT plate_nest_margin_check CHECK (margin_mm BETWEEN 0 AND 100),   -- left at the plate's edge
  layout         jsonb NOT NULL,                                                   -- [{"part": 1, "x": 5, "y": 5, "w": 200, "h": 100}, …] in mm
  used_pct       numeric(5,2) NOT NULL CONSTRAINT plate_nest_used_check CHECK (used_pct > 0 AND used_pct <= 100),
  status         text NOT NULL DEFAULT 'saved' CONSTRAINT plate_nest_status_check CHECK (status IN ('saved', 'weighed', 'cancelled')),
  note           text CONSTRAINT plate_nest_note_check CHECK (length(note) <= 300),
  status_reason  text CONSTRAINT plate_nest_reason_check CHECK (length(status_reason) <= 300),
  created_by     bigint NOT NULL REFERENCES app_user,
  created_at     timestamptz NOT NULL DEFAULT now(),
  weighed_by     bigint REFERENCES app_user,
  weighed_at     timestamptz,
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT plate_nest_weighed CHECK ((status = 'weighed') = (weighed_at IS NOT NULL)),
  CONSTRAINT plate_nest_cancelled CHECK (status <> 'cancelled' OR btrim(coalesce(status_reason, '')) <> '')
);
CREATE UNIQUE INDEX plate_nest_piece_uq ON plate_nest (piece_id) WHERE status = 'saved';

CREATE TABLE plate_nest_part (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nest_id        bigint NOT NULL REFERENCES plate_nest,
  part_no        smallint NOT NULL CONSTRAINT plate_nest_part_no_check CHECK (part_no BETWEEN 1 AND 99),
  order_line_id  bigint NOT NULL REFERENCES sales_order_line,
  form           text NOT NULL CONSTRAINT plate_nest_part_form_check CHECK (form IN ('square', 'rectangle', 'circle', 'ring', 'custom')),
  length_mm      numeric(10,2) NOT NULL CONSTRAINT plate_nest_part_length_check CHECK (length_mm > 0),   -- the space it takes: for a circle or ring, its outer diameter
  width_mm       numeric(10,2) NOT NULL CONSTRAINT plate_nest_part_width_check CHECK (width_mm > 0),
  inner_mm       numeric(10,2) CONSTRAINT plate_nest_part_inner_check CHECK (inner_mm > 0),              -- a ring's inner diameter
  template       text CONSTRAINT plate_nest_part_template_check CHECK (length(template) <= 120),         -- a custom form: which template or drawing
  quantity       integer NOT NULL CONSTRAINT plate_nest_part_quantity_check CHECK (quantity BETWEEN 1 AND 500),
  cutting_job_id bigint REFERENCES cutting_job,
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT plate_nest_part_uq UNIQUE (nest_id, part_no),
  CONSTRAINT plate_nest_part_square CHECK (form NOT IN ('square', 'circle', 'ring') OR length_mm = width_mm),
  CONSTRAINT plate_nest_part_ring CHECK ((form = 'ring') = (inner_mm IS NOT NULL) AND (inner_mm IS NULL OR inner_mm < length_mm)),
  CONSTRAINT plate_nest_part_custom CHECK (form <> 'custom' OR btrim(coalesce(template, '')) <> '')
);
CREATE INDEX plate_nest_part_line_ix ON plate_nest_part (order_line_id);

-- What part of its rectangle a form really is, for the weight it should have. A custom form has no worked-out weight.
CREATE FUNCTION nest_form_share(p_form text, p_outer numeric, p_inner numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_form WHEN 'circle' THEN erp.exact_pi() / 4 WHEN 'ring' THEN erp.exact_pi() / 4 * (1 - (p_inner * p_inner) / (p_outer * p_outer)) WHEN 'custom' THEN NULL ELSE 1 END
$$;
CREATE FUNCTION nest_part_kg(p_part bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT round(erp.piece_calc_weight_kg(sp.product_id, 1, p.length_mm, p.width_mm) * erp.nest_form_share(p.form, p.length_mm, p.inner_mm), 3)
    FROM erp.plate_nest_part p JOIN erp.plate_nest n ON n.id = p.nest_id JOIN erp.stock_piece sp ON sp.id = n.piece_id WHERE p.id = p_part
$$;

-- A plate on a saved nest is taken: it is not cut, sent or transferred meanwhile.
CREATE OR REPLACE FUNCTION piece_free(p_piece bigint, p_except_job bigint DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT erp.piece_location(p_piece) = 'main' AND NOT erp.piece_held(p_piece)
     AND NOT EXISTS (SELECT 1 FROM erp.cutting_job j WHERE j.piece_id = p_piece AND j.status IN ('planned', 'released') AND j.id IS DISTINCT FROM p_except_job)
     AND NOT EXISTS (SELECT 1 FROM erp.branch_transfer_line l JOIN erp.branch_transfer t ON t.id = l.transfer_id WHERE l.piece_id = p_piece AND t.status = 'draft')
     AND NOT EXISTS (SELECT 1 FROM erp.plate_nest n WHERE n.piece_id = p_piece AND n.status = 'saved')
$$;

-- Everything wrong with a nest: the plate, the orders, and the layout itself.
CREATE FUNCTION nest_problems(p_nest bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE n erp.plate_nest; sp erp.stock_piece; out text[] := '{}'; r record;
BEGIN
  SELECT * INTO n FROM erp.plate_nest WHERE id = p_nest;
  SELECT * INTO sp FROM erp.stock_piece WHERE id = n.piece_id;
  IF (SELECT shape_code FROM erp.product WHERE id = sp.product_id) <> 'PLATE' THEN out := out || 'Nesting is only for plates (CT12).'::text; RETURN out; END IF;
  IF sp.length_mm IS NULL OR sp.width_mm IS NULL THEN out := out || format('Plate %s has no length and width, so nothing can be laid out on it.', sp.number); RETURN out; END IF;
  IF erp.piece_location(sp.id) IS DISTINCT FROM 'main' OR erp.piece_held(sp.id) THEN out := out || format('Plate %s is not free in Main stock.', sp.number); END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.plate_nest_part WHERE nest_id = p_nest) THEN out := out || 'Add at least one part.'::text; END IF;
  FOR r IN SELECT p.part_no, o.number, o.status, erp.piece_kept_elsewhere(sp.id, p.order_line_id) AS kept, EXISTS (SELECT 1 FROM erp.products_for(l.product_id) x WHERE x = sp.product_id) AS fits
             FROM erp.plate_nest_part p JOIN erp.sales_order_line l ON l.id = p.order_line_id JOIN erp.sales_order o ON o.id = l.order_id WHERE p.nest_id = p_nest ORDER BY p.part_no LOOP
    IF r.status = 'held' THEN out := out || format('Part %s: order %s is on hold (S13).', r.part_no, r.number);
    ELSIF r.status <> 'confirmed' THEN out := out || format('Part %s: order %s is not confirmed (S08).', r.part_no, coalesce(r.number, 'draft')); END IF;
    IF NOT r.fits THEN out := out || format('Part %s: plate %s is not the ordered grade and thickness, or an approved equivalent (CT03).', r.part_no, sp.number); END IF;
    IF r.kept THEN out := out || format('Part %s: plate %s is kept for another order (N10).', r.part_no, sp.number); END IF;
  END LOOP;
  -- the layout: each part as often as asked, at its size or turned a quarter, inside the edge, and the gap between any two
  FOR r IN SELECT p.part_no, p.quantity, count(x.part) AS placed, bool_and((x.w, x.h) = (p.length_mm, p.width_mm) OR (x.w, x.h) = (p.width_mm, p.length_mm)) AS sized
             FROM erp.plate_nest_part p LEFT JOIN jsonb_to_recordset(n.layout) AS x(part int, x numeric, y numeric, w numeric, h numeric) ON x.part = p.part_no
            WHERE p.nest_id = p_nest GROUP BY p.part_no, p.quantity LOOP
    IF r.placed <> r.quantity OR NOT coalesce(r.sized, false) THEN out := out || format('Part %s is not laid out %s times at its size.', r.part_no, r.quantity); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(n.layout) AS a(part int, x numeric, y numeric, w numeric, h numeric)
              WHERE a.x IS NULL OR a.y IS NULL OR a.x < n.margin_mm OR a.y < n.margin_mm OR a.x + a.w > sp.length_mm - n.margin_mm OR a.y + a.h > sp.width_mm - n.margin_mm) THEN
    out := out || 'A part lies outside the plate.'::text;
  END IF;
  IF EXISTS (WITH a AS (SELECT row_number() OVER () AS i, z.* FROM jsonb_to_recordset(n.layout) AS z(part int, x numeric, y numeric, w numeric, h numeric))
             SELECT 1 FROM a JOIN a b ON b.i > a.i WHERE a.x < b.x + b.w + n.gap_mm AND b.x < a.x + a.w + n.gap_mm AND a.y < b.y + b.h + n.gap_mm AND b.y < a.y + a.h + n.gap_mm) THEN
    out := out || 'Two parts lie too close to each other.'::text;
  END IF;
  RETURN out;
END $$;

CREATE FUNCTION plate_nest_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE num text;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A nest is never deleted: cancel it with a reason' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('stock.cut', 'make a nest');
  IF TG_OP = 'INSERT' THEN
    SELECT number INTO num FROM erp.stock_piece WHERE id = NEW.piece_id;
    IF NOT erp.piece_free(NEW.piece_id) THEN RAISE EXCEPTION 'Plate % is not free in Main stock: it is held, sent, or already planned (CT12)', num USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.status <> 'saved' THEN RAISE EXCEPTION 'A nest is first saved (CT12)' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'saved' THEN RAISE EXCEPTION 'A % nest never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF (NEW.piece_id, NEW.machine_id, NEW.gap_mm, NEW.margin_mm, NEW.layout) IS DISTINCT FROM (OLD.piece_id, OLD.machine_id, OLD.gap_mm, OLD.margin_mm, OLD.layout) THEN
    RAISE EXCEPTION 'A saved nest does not change: cancel it and make a new one (CT12)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'weighed' AND NOT erp.po_marked('nest_weigh', OLD.id) THEN RAISE EXCEPTION 'A nest is finished only by weighing its parts (CT09)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER plate_nest_guard BEFORE INSERT OR UPDATE OR DELETE ON plate_nest FOR EACH ROW EXECUTE FUNCTION plate_nest_guard();
CREATE TRIGGER zz_plate_nest_row_version BEFORE UPDATE ON plate_nest FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION plate_nest_part_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT erp.po_marked('nest_save', NEW.nest_id) THEN RAISE EXCEPTION 'The parts of a saved nest do not change: cancel it and make a new one (CT12)' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND erp.po_marked('nest_weigh', OLD.nest_id) AND (to_jsonb(NEW) - 'cutting_job_id' - 'row_version') = (to_jsonb(OLD) - 'cutting_job_id' - 'row_version') THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'The parts of a saved nest do not change: cancel it and make a new one (CT12)' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER plate_nest_part_guard BEFORE INSERT OR UPDATE OR DELETE ON plate_nest_part FOR EACH ROW EXECUTE FUNCTION plate_nest_part_guard();
CREATE TRIGGER zz_plate_nest_part_row_version BEFORE UPDATE ON plate_nest_part FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- Saving: the parts, then every check at once.
CREATE FUNCTION nest_save(p_nest bigint, p_parts jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE problems text[];
BEGIN
  PERFORM set_config('erp.nest_save', p_nest::text, true);
  INSERT INTO erp.plate_nest_part (nest_id, part_no, order_line_id, form, length_mm, width_mm, inner_mm, template, quantity)
  SELECT p_nest, x.part_no, x.order_line_id, x.form, x.length_mm, x.width_mm, x.inner_mm, x.template, x.quantity
    FROM jsonb_to_recordset(p_parts) AS x(part_no smallint, order_line_id bigint, form text, length_mm numeric, width_mm numeric, inner_mm numeric, template text, quantity integer);
  PERFORM set_config('erp.nest_save', '', true);
  problems := erp.nest_problems(p_nest);
  IF cardinality(problems) > 0 THEN RAISE EXCEPTION 'The nest cannot be saved: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation'; END IF;
END $$;

-- CT12: a plate with the Nesting tick is not planned for a single cut, unless an Owner skips the nest with a reason.
ALTER TABLE cutting_job
  ADD COLUMN nest_id bigint REFERENCES plate_nest,
  ADD COLUMN nest_skipped_by bigint REFERENCES app_user,
  ADD COLUMN nest_skip_reason text CONSTRAINT cutting_job_skip_check CHECK (length(nest_skip_reason) <= 300),
  ADD CONSTRAINT cutting_job_skip CHECK ((nest_skipped_by IS NULL) = (btrim(coalesce(nest_skip_reason, '')) = ''));
CREATE FUNCTION cutting_job_nest_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.nest_skipped_by IS NOT NULL THEN PERFORM erp.require_actor('owner', 'cut a plate without a nest'); END IF;
  IF NEW.nest_id IS NOT NULL AND NOT erp.po_marked('nest_weigh', NEW.nest_id) THEN RAISE EXCEPTION 'The cuts of a nest are written by weighing it (CT12)' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.nest_id IS NULL AND NEW.nest_skipped_by IS NULL AND (SELECT p.nesting FROM erp.stock_piece s JOIN erp.product p ON p.id = s.product_id WHERE s.id = NEW.piece_id) THEN
    RAISE EXCEPTION 'This plate is cut only from a saved nest: lay its parts out first, or an Owner skips the nest with a reason (CT12)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cutting_job_nest_guard BEFORE INSERT ON cutting_job FOR EACH ROW EXECUTE FUNCTION cutting_job_nest_guard();

-- CT09, RM01, RM02: weighing a nest. p_weights: {"1": ["1.200", …], …} per part; p_left: [{"length": …, "width": …, "kg": …}].
-- What is left is a remnant when it has the smallest usable length and width of plates (P12); a smaller piece, and the
-- skeleton's weight (p_scrap), is scrap.
CREATE FUNCTION nest_weigh(p_nest bigint, p_weights jsonb, p_left jsonb, p_scrap numeric, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE n erp.plate_nest; sp erp.stock_piece; b erp.stock_balance; pt erp.plate_nest_part; l record; per_kg numeric; plate_kg numeric; w numeric; ws numeric[]; i integer;
        job bigint; first_job bigint; new_id bigint; cut numeric; all_cut numeric := 0; rem numeric := 0; scrap numeric := coalesce(p_scrap, 0); long numeric; short numeric; today date := erp.today_ist();
        problems text[];
BEGIN
  SELECT * INTO n FROM erp.plate_nest WHERE id = p_nest FOR UPDATE;
  PERFORM erp.require_actor('stock.cut', 'weigh the parts of a nest');
  IF n.status <> 'saved' THEN RAISE EXCEPTION 'This nest is % already', n.status USING ERRCODE = 'restrict_violation'; END IF;
  IF n.operator_id IS NULL THEN RAISE EXCEPTION 'Choose the operator who cut it (CT07)' USING ERRCODE = 'restrict_violation'; END IF;
  problems := erp.nest_problems(p_nest);
  IF cardinality(problems) > 0 THEN RAISE EXCEPTION '%', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation'; END IF;
  SELECT * INTO sp FROM erp.stock_piece WHERE id = n.piece_id FOR UPDATE;
  SELECT * INTO b FROM erp.stock_balance WHERE piece_id = sp.id AND location = 'main';
  SELECT coalesce(s.min_usable_mm, 0), coalesce(s.min_usable_width_mm, 0) INTO long, short FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.id = sp.product_id;
  plate_kg := round(b.weight_kg / b.pieces, 3);
  per_kg := CASE WHEN sp.value IS NOT NULL AND sp.weight_kg > 0 THEN sp.value / sp.weight_kg END;
  PERFORM set_config('erp.nest_weigh', p_nest::text, true);
  PERFORM set_config('erp.nest_cut', sp.id::text, true);
  FOR pt IN SELECT * FROM erp.plate_nest_part WHERE nest_id = p_nest ORDER BY part_no LOOP
    SELECT array_agg(round(x::numeric, 3)) INTO ws FROM jsonb_array_elements_text(p_weights -> pt.part_no::text) x;
    IF coalesce(cardinality(ws), 0) <> pt.quantity OR EXISTS (SELECT 1 FROM unnest(ws) x WHERE x <= 0) THEN
      RAISE EXCEPTION 'Part %: weigh every piece: % to weigh, % weighed (CT09)', pt.part_no, pt.quantity, coalesce(cardinality(ws), 0) USING ERRCODE = 'restrict_violation';
    END IF;
    INSERT INTO erp.cutting_job (company_id, order_line_id, piece_id, machine_id, operator_id, cut_length_mm, cut_width_mm, pieces, kerf_mm, note, planned_by, nest_id)
    VALUES (n.company_id, pt.order_line_id, sp.id, n.machine_id, n.operator_id, pt.length_mm, pt.width_mm, pt.quantity, 0, 'Nest ' || p_nest || ', part ' || pt.part_no, p_user, p_nest) RETURNING id INTO job;
    UPDATE erp.cutting_job SET status = 'released', released_by = p_user WHERE id = job;
    PERFORM set_config('erp.cutting_weigh', job::text, true);
    IF first_job IS NULL THEN
      first_job := job;
      INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, cutting_job_id, recorded_by) VALUES (sp.id, 'cut', today, -1, -plate_kg, 'main', b.rack_id, job, p_user);
    END IF;
    cut := 0; i := 0;
    FOREACH w IN ARRAY ws LOOP
      i := i + 1; cut := cut + w;
      INSERT INTO erp.stock_piece (company_id, product_id, number, pieces, length_mm, width_mm, length_status, weight_kg, calc_weight_kg, rate, rate_basis, value, heat_no, mtc_ref, mtc_pending,
                                   source, parent_piece_id, cutting_job_id, received_on, created_by)
      VALUES (sp.company_id, sp.product_id, sp.number || '/' || job || '.' || i, 1, pt.length_mm, pt.width_mm, 'measured', w, erp.nest_part_kg(pt.id), round(per_kg, 2), CASE WHEN per_kg IS NOT NULL THEN 'per_kg' END,
              round(w * per_kg, 2), sp.heat_no, sp.mtc_ref, sp.mtc_pending, 'cut', sp.id, job, sp.received_on, p_user) RETURNING id INTO new_id;
      INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, cutting_job_id, recorded_by) VALUES (new_id, 'cut_piece', today, 1, w, 'main', b.rack_id, job, p_user);
    END LOOP;
    all_cut := all_cut + cut;
    UPDATE erp.plate_nest_part SET cutting_job_id = job WHERE id = pt.id;
    IF job <> first_job THEN
      UPDATE erp.cutting_job SET status = 'weighed', weighed_by = p_user, weighed_at = now(), bar_kg = cut, cut_kg = cut, remnant_kg = 0, scrap_kg = 0, loss_kg = 0 WHERE id = job;
    END IF;
  END LOOP;
  PERFORM set_config('erp.cutting_weigh', first_job::text, true);
  FOR l IN SELECT * FROM jsonb_to_recordset(coalesce(p_left, '[]')) AS x(length numeric, width numeric, kg numeric) LOOP
    IF l.length IS NULL OR l.width IS NULL OR l.kg IS NULL OR least(l.length, l.width, l.kg) <= 0 THEN RAISE EXCEPTION 'A piece that is left needs its length, width and weight (RM02)' USING ERRCODE = 'restrict_violation'; END IF;
    IF greatest(l.length, l.width) < long OR least(l.length, l.width) < short THEN scrap := scrap + round(l.kg, 3); CONTINUE; END IF;
    rem := rem + round(l.kg, 3);
    INSERT INTO erp.stock_piece (company_id, product_id, number, pieces, length_mm, width_mm, length_status, weight_kg, calc_weight_kg, rate, rate_basis, value, heat_no, mtc_ref, mtc_pending,
                                 source, parent_piece_id, cutting_job_id, received_on, created_by)
    VALUES (sp.company_id, sp.product_id, erp.next_remnant_number(erp.piece_root(sp.id)), 1, l.length, l.width, 'measured', round(l.kg, 3), erp.piece_calc_weight_kg(sp.product_id, 1, l.length, l.width),
            round(per_kg, 2), CASE WHEN per_kg IS NOT NULL THEN 'per_kg' END, round(l.kg * per_kg, 2), sp.heat_no, sp.mtc_ref, sp.mtc_pending, 'remnant', sp.id, first_job, sp.received_on, p_user) RETURNING id INTO new_id;
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, cutting_job_id, recorded_by) VALUES (new_id, 'cut_piece', today, 1, round(l.kg, 3), 'main', b.rack_id, first_job, p_user);
  END LOOP;
  UPDATE erp.cutting_job SET status = 'weighed', weighed_by = p_user, weighed_at = now(), remnant_kg = rem, scrap_kg = scrap, loss_kg = plate_kg - all_cut - rem - scrap,
         cut_kg = (SELECT sum(weight_kg) FROM erp.stock_piece WHERE cutting_job_id = first_job AND source = 'cut'),
         bar_kg = plate_kg - all_cut + (SELECT sum(weight_kg) FROM erp.stock_piece WHERE cutting_job_id = first_job AND source = 'cut') WHERE id = first_job;
  PERFORM set_config('erp.cutting_weigh', '', true);
  UPDATE erp.plate_nest SET status = 'weighed', weighed_by = p_user, weighed_at = now() WHERE id = p_nest;
  PERFORM set_config('erp.nest_cut', '', true);
  PERFORM set_config('erp.nest_weigh', '', true);
  PERFORM erp.release_kept_piece(sp.id, 'Cut for its order') WHERE b.pieces = 1;
END $$;

SELECT erp.enable_audit('plate_nest');
SELECT erp.enable_audit('plate_nest_part');
GRANT SELECT, INSERT, UPDATE ON plate_nest, plate_nest_part TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
