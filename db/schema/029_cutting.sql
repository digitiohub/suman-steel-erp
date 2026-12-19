-- =============================================================================
-- 029 — Cutting, weighing, remnants and scrap (Phase 5a)
--
-- Rules: docs/blueprint/Operations.md CT01–CT10, RM01–RM05; Sales S08, S13, L09, L12.
-- Links: a cutting job is for a line of a confirmed sales order (028); it takes a bar from stock (020); weighing the
-- cut pieces is when stock goes down (L12): the bar goes out, the cut pieces and the remnant come in as pieces of
-- their own, each keeping the bar's heat, MTC, cost per kg and age (RM01, RM04). The challan (030) then sends them.
-- Changes to merged objects: stock_piece and stock_movement get new sources and kinds (their CHECK constraints are
-- widened, never narrowed: every earlier row still passes); the two stock guards are replaced to allow them.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Machines (CT05, CT07): one saw-blade allowance per machine
-- -----------------------------------------------------------------------------
CREATE TABLE machine (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code         text NOT NULL CONSTRAINT machine_code_key UNIQUE CONSTRAINT machine_code_check CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  name         text NOT NULL CONSTRAINT machine_name_check CHECK (btrim(name) <> '' AND length(name) <= 60),
  kerf_mm      numeric(6,2) NOT NULL CONSTRAINT machine_kerf_check CHECK (kerf_mm >= 0 AND kerf_mm <= 50),
  is_active    boolean NOT NULL DEFAULT true,
  row_version  bigint NOT NULL DEFAULT 1
);
-- [PENDING CT05-machines] the owner gives the real machines and blades; one bandsaw at 3 mm (his example) to start.
INSERT INTO machine (code, name, kerf_mm) VALUES ('BS-1', 'Bandsaw 1', 3.00);
CREATE FUNCTION machine_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('company.settings', 'change the machine list');
  RETURN NEW;
END $$;
CREATE TRIGGER machine_guard BEFORE INSERT OR UPDATE ON machine FOR EACH ROW EXECUTE FUNCTION machine_guard();
CREATE TRIGGER machine_no_delete BEFORE DELETE ON machine FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_machine_row_version BEFORE UPDATE ON machine FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 2. Cutting jobs (CT01–CT10)
-- -----------------------------------------------------------------------------
CREATE TABLE cutting_job (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id      smallint NOT NULL REFERENCES company,
  order_line_id   bigint NOT NULL REFERENCES sales_order_line,                    -- CT01
  piece_id        bigint NOT NULL REFERENCES stock_piece,                         -- the bar or remnant cut (CT03)
  machine_id      bigint NOT NULL REFERENCES machine,
  machine_reason  text CONSTRAINT cutting_job_machine_reason_check CHECK (length(machine_reason) <= 200),
  operator_id     bigint REFERENCES app_user,                                    -- CT07: compulsory before the cut
  cut_length_mm   numeric(10,2) NOT NULL CONSTRAINT cutting_job_length_check CHECK (cut_length_mm > 0),
  cut_width_mm    numeric(10,2) CONSTRAINT cutting_job_width_check CHECK (cut_width_mm > 0),
  pieces          integer NOT NULL CONSTRAINT cutting_job_pieces_check CHECK (pieces BETWEEN 1 AND 1000),
  kerf_mm         numeric(6,2) NOT NULL,                                          -- the machine's, when planned
  status          text NOT NULL DEFAULT 'planned' CONSTRAINT cutting_job_status_check CHECK (status IN ('planned', 'released', 'weighed', 'cancelled')),
  bar_kg          numeric(14,3),                                                  -- what the bar weighed before (its stock)
  cut_kg          numeric(14,3),                                                  -- the cut pieces on the scale (CT09)
  remnant_kg      numeric(14,3),
  scrap_kg        numeric(14,3),                                                  -- end pieces below the minimum length (RM02, RM05)
  loss_kg         numeric(14,3),                                                  -- CT10: what the saw took (negative: a gain)
  note            text CONSTRAINT cutting_job_note_check CHECK (length(note) <= 300),
  status_reason   text CONSTRAINT cutting_job_reason_check CHECK (length(status_reason) <= 300),
  planned_by      bigint NOT NULL REFERENCES app_user,
  planned_at      timestamptz NOT NULL DEFAULT now(),
  released_by     bigint REFERENCES app_user,
  weighed_by      bigint REFERENCES app_user,
  weighed_at      timestamptz,
  row_version     bigint NOT NULL DEFAULT 1,
  CONSTRAINT cutting_job_weighed CHECK ((status = 'weighed') = (weighed_at IS NOT NULL) AND (status <> 'weighed' OR (operator_id IS NOT NULL AND cut_kg IS NOT NULL)))
);
CREATE INDEX cutting_job_line_ix ON cutting_job (order_line_id);
CREATE INDEX cutting_job_piece_ix ON cutting_job (piece_id) WHERE status IN ('planned', 'released');

-- -----------------------------------------------------------------------------
-- 3. Stock: cut pieces and remnants are pieces of their own; the bar goes out by a 'cut' movement
-- -----------------------------------------------------------------------------
ALTER TABLE stock_piece
  ADD COLUMN parent_piece_id bigint REFERENCES stock_piece,
  ADD COLUMN cutting_job_id  bigint REFERENCES cutting_job,
  DROP CONSTRAINT stock_piece_source_check,
  DROP CONSTRAINT stock_piece_from;
ALTER TABLE stock_piece
  ADD CONSTRAINT stock_piece_source_check CHECK (source IN ('grn', 'opening', 'cut', 'remnant')),
  ADD CONSTRAINT stock_piece_from CHECK ((source = 'grn') = (grn_line_id IS NOT NULL) AND (source = 'opening') = (opening_line_id IS NOT NULL)
                                         AND (source IN ('cut', 'remnant')) = (parent_piece_id IS NOT NULL AND cutting_job_id IS NOT NULL));
CREATE INDEX stock_piece_parent_ix ON stock_piece (parent_piece_id) WHERE parent_piece_id IS NOT NULL;
-- A received bar's number is a bar number given once (P01); a cut piece or remnant is numbered from its bar (RM01). The
-- foreign key moves to a column that holds the number only for received bars, so it still guards every one of them.
ALTER TABLE stock_piece
  ADD COLUMN bar_ref text GENERATED ALWAYS AS (CASE WHEN source IN ('grn', 'opening') THEN number END) STORED CONSTRAINT stock_piece_bar_ref_fkey REFERENCES bar_number (number);
ALTER TABLE stock_piece DROP CONSTRAINT stock_piece_number_fkey;

ALTER TABLE stock_movement
  ADD COLUMN cutting_job_id bigint REFERENCES cutting_job,
  DROP CONSTRAINT stock_movement_kind_check,
  DROP CONSTRAINT stock_movement_source;
ALTER TABLE stock_movement
  ADD CONSTRAINT stock_movement_kind_check CHECK (kind IN ('receipt', 'opening', 'qc', 'return', 'reversal', 'sale', 'cut', 'cut_piece', 'transfer', 'challan')),
  ADD CONSTRAINT stock_movement_source CHECK ((kind = 'receipt') = (grn_id IS NOT NULL) AND (kind = 'opening') = (opening_batch_id IS NOT NULL)
                                              AND (kind = 'qc') = (qc_mark_id IS NOT NULL) AND (kind = 'return') = (vendor_return_id IS NOT NULL)
                                              AND (kind = 'reversal') = (grn_reversal_id IS NOT NULL) AND (kind IN ('cut', 'cut_piece')) = (cutting_job_id IS NOT NULL)),
  ADD CONSTRAINT stock_movement_cut CHECK ((kind <> 'cut' OR (pieces < 0 AND weight_kg < 0)) AND (kind <> 'cut_piece' OR (pieces > 0 AND weight_kg > 0)));

-- The first piece a piece came from (RM01, RM03): a remnant of a remnant still belongs to the first bar.
CREATE FUNCTION piece_root(p_piece bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  WITH RECURSIVE up(id, parent) AS (SELECT id, parent_piece_id FROM erp.stock_piece WHERE id = p_piece
                                   UNION ALL SELECT p.id, p.parent_piece_id FROM erp.stock_piece p JOIN up ON p.id = up.parent)
  SELECT id FROM up WHERE parent IS NULL
$$;

-- RM03: a hold on the first bar — or on any bar of its heat — holds every piece cut from it.
CREATE FUNCTION piece_held(p_piece bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM erp.stock_piece r JOIN erp.stock_piece h ON h.product_id = r.product_id AND erp.heat_key(h.heat_no) = erp.heat_key(r.heat_no)
                  WHERE r.id = erp.piece_root(p_piece) AND r.heat_no IS NOT NULL AND coalesce(erp.piece_location(h.id), '') IN ('qc_hold', 'rejected'))
      OR coalesce(erp.piece_location(erp.piece_root(p_piece)), '') IN ('qc_hold', 'rejected')
$$;

-- A piece that can be cut or sent: in Main stock, not held (RM03), not planned for another cut.
CREATE FUNCTION piece_free(p_piece bigint, p_except_job bigint DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT erp.piece_location(p_piece) = 'main' AND NOT erp.piece_held(p_piece)
     AND NOT EXISTS (SELECT 1 FROM erp.cutting_job j WHERE j.piece_id = p_piece AND j.status IN ('planned', 'released') AND j.id IS DISTINCT FROM p_except_job)
$$;

-- CT03: the products a line may be cut from: the same product, or the same shape and size in an approved equivalent grade (P05).
CREATE FUNCTION products_for(p_product bigint) RETURNS SETOF bigint LANGUAGE sql STABLE AS $$
  SELECT p_product
  UNION
  SELECT q.id FROM erp.product p JOIN erp.product q ON q.shape_code = p.shape_code AND q.size_key = p.size_key AND q.id <> p.id
   WHERE p.id = p_product AND q.grade_id IN (SELECT erp.grades_equivalent_to(p.grade_id))
$$;

-- An order line as the workshop reads it: the size to cut (the rough size when it is machined) and both sizes in words.
CREATE VIEW sales_order_line_work AS
SELECT l.id, (coalesce(l.rough_dims, l.dims)->>'length')::numeric AS length_mm,
       CASE WHEN p.shape_code = 'PLATE' THEN coalesce(coalesce(l.rough_dims, l.dims)->>'width', l.dims->>'side')::numeric END AS width_mm,
       erp.size_label(l.shape_code, l.dims) || CASE WHEN l.dims ? 'length' AND l.shape_code NOT IN ('PLATE', 'BLOCK') THEN ' × ' || trim_scale((l.dims->>'length')::numeric) ELSE '' END AS finish_size,
       erp.size_label(l.shape_code, l.rough_dims) || CASE WHEN l.rough_dims ? 'length' AND l.shape_code NOT IN ('PLATE', 'BLOCK') THEN ' × ' || trim_scale((l.rough_dims->>'length')::numeric) ELSE '' END AS rough_size
  FROM erp.sales_order_line l LEFT JOIN erp.product p ON p.id = l.product_id;

-- N10: a bar kept for another order line is not cut or sent for this one.
CREATE FUNCTION piece_kept_elsewhere(p_piece bigint, p_line bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM erp.stock_reservation r WHERE r.piece_id = p_piece AND r.released_at IS NULL AND r.order_line_id IS DISTINCT FROM p_line)
$$;
CREATE FUNCTION release_kept_piece(p_piece bigint, p_why text) RETURNS void LANGUAGE sql AS $$
  UPDATE erp.stock_reservation SET released_at = now(), released_by = erp.actor_id(), release_reason = p_why WHERE piece_id = p_piece AND released_at IS NULL
$$;

-- CT03, CT04: the bars that fit a cut — remnants first, the smallest that fits, then the oldest full bar.
CREATE FUNCTION cutting_suggestions(p_line bigint, p_length numeric, p_pieces integer, p_kerf numeric)
RETURNS TABLE (piece_id bigint, number text, product text, length_mm numeric, weight_kg numeric, remnant boolean, received_on date) LANGUAGE sql STABLE AS $$
  SELECT sp.id, sp.number, erp.product_label(sp.product_id), sp.length_mm, b.weight_kg, sp.source = 'remnant', sp.received_on
    FROM erp.sales_order_line l
    JOIN erp.stock_piece sp ON sp.product_id IN (SELECT erp.products_for(l.product_id))
    JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0
   WHERE l.id = p_line AND erp.piece_free(sp.id) AND NOT erp.piece_kept_elsewhere(sp.id, l.id)
     AND (sp.length_mm IS NULL OR sp.length_mm >= (p_length + p_kerf) * p_pieces - p_kerf)
   ORDER BY sp.source = 'remnant' DESC, CASE WHEN sp.source = 'remnant' THEN sp.length_mm END, sp.received_on, sp.id
   LIMIT 20
$$;

CREATE FUNCTION cutting_job_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o erp.sales_order; ln erp.sales_order_line; sp erp.stock_piece; nested boolean := erp.po_marked('nest_cut', NEW.piece_id);   -- 044: a part of a weighed nest
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A cutting job is never deleted: cancel it with a reason' USING ERRCODE = 'restrict_violation'; END IF;
  SELECT * INTO ln FROM erp.sales_order_line WHERE id = NEW.order_line_id;
  SELECT * INTO o FROM erp.sales_order WHERE id = ln.order_id;
  SELECT * INTO sp FROM erp.stock_piece WHERE id = NEW.piece_id;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('stock.cut', 'plan a cut');
    IF o.status NOT IN ('confirmed', 'held') THEN RAISE EXCEPTION 'Only a confirmed order is cut (S08)' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.status <> 'planned' OR NEW.weighed_at IS NOT NULL THEN RAISE EXCEPTION 'A cutting job starts as a plan (CT02)' USING ERRCODE = 'restrict_violation'; END IF;
    NEW.kerf_mm := (SELECT kerf_mm FROM erp.machine WHERE id = NEW.machine_id);
  ELSE
    IF (NEW.order_line_id, NEW.company_id, NEW.planned_by, NEW.planned_at) IS DISTINCT FROM (OLD.order_line_id, OLD.company_id, OLD.planned_by, OLD.planned_at) THEN
      RAISE EXCEPTION 'A cutting job stays on its order line' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status IN ('weighed', 'cancelled') THEN RAISE EXCEPTION 'A % cutting job never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
    PERFORM erp.require_actor('stock.cut', 'change a cutting job');
    IF NEW.machine_id IS DISTINCT FROM OLD.machine_id THEN
      NEW.kerf_mm := (SELECT kerf_mm FROM erp.machine WHERE id = NEW.machine_id);
      IF btrim(coalesce(NEW.machine_reason, '')) = '' THEN RAISE EXCEPTION 'Say why the machine is changed (CT07)' USING ERRCODE = 'restrict_violation'; END IF;
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT ((OLD.status = 'planned' AND NEW.status IN ('released', 'cancelled'))
        OR (OLD.status = 'released' AND NEW.status IN ('weighed', 'cancelled', 'planned'))) THEN
      RAISE EXCEPTION 'A % cutting job cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'cancelled' AND btrim(coalesce(NEW.status_reason, '')) = '' THEN RAISE EXCEPTION 'Say why the cut is cancelled' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.status = 'weighed' AND NOT erp.po_marked('cutting_weigh', OLD.id) THEN RAISE EXCEPTION 'A cut is finished only by weighing its pieces (CT09)' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.status = 'cancelled' THEN RETURN NEW; END IF;
  END IF;
  IF o.status = 'held' THEN RAISE EXCEPTION 'Order % is on hold: nothing is cut until it is released (S13)', o.number USING ERRCODE = 'restrict_violation'; END IF;
  IF o.status <> 'confirmed' THEN RAISE EXCEPTION 'Order % is %: it is not cut', o.number, o.status USING ERRCODE = 'restrict_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.products_for(ln.product_id) x WHERE x = sp.product_id) THEN
    RAISE EXCEPTION 'Bar % is %, not the ordered grade and size or an approved equivalent (CT03)', sp.number, erp.product_label(sp.product_id) USING ERRCODE = 'restrict_violation';
  END IF;
  IF nested THEN RETURN NEW; END IF;   -- the nest has checked its plate and every part (CT12)
  IF NOT erp.piece_free(sp.id, NEW.id) THEN
    RAISE EXCEPTION 'Bar % cannot be cut: it is not free in Main stock (held, sold, already planned for another cut, or cut already) (CT03, RM03)', sp.number USING ERRCODE = 'restrict_violation';
  END IF;
  IF erp.piece_kept_elsewhere(sp.id, NEW.order_line_id) THEN
    RAISE EXCEPTION 'Bar % is kept for another order: release it there first (N10)', sp.number USING ERRCODE = 'restrict_violation';
  END IF;
  IF sp.length_mm IS NOT NULL AND sp.length_mm < (NEW.cut_length_mm + NEW.kerf_mm) * NEW.pieces - NEW.kerf_mm THEN
    RAISE EXCEPTION 'Bar % is % mm: too short for % piece(s) of % mm with the % mm blade (CT05)', sp.number, trim_scale(sp.length_mm), NEW.pieces, trim_scale(NEW.cut_length_mm), trim_scale(NEW.kerf_mm)
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'released' AND OLD.status = 'planned' AND NEW.operator_id IS NULL THEN RAISE EXCEPTION 'Choose the operator before releasing the cut (CT07)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cutting_job_guard BEFORE INSERT OR UPDATE OR DELETE ON cutting_job FOR EACH ROW EXECUTE FUNCTION cutting_job_guard();
-- CT02: the Owner hears when a cut that is already on the shop floor is changed, cancelled or taken back, with who and why.
CREATE FUNCTION cutting_released_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
  SELECT 'cut_changed', 'cutting_job', NEW.id, format('The released cut of bar %s was %s by %s: %s', sp.number,
           CASE NEW.status WHEN 'cancelled' THEN 'cancelled' WHEN 'planned' THEN 'taken back to a plan' ELSE 'changed' END,
           coalesce((SELECT full_name FROM erp.app_user WHERE id = erp.actor_id()), 'the system'),
           coalesce(nullif(btrim(NEW.status_reason), ''), nullif(btrim(NEW.machine_reason), ''), nullif(current_setting('erp.reason', true), ''), 'no reason given'))
    FROM erp.stock_piece sp WHERE sp.id = NEW.piece_id;
  RETURN NULL;
END $$;
CREATE TRIGGER cutting_released_changed AFTER UPDATE ON cutting_job FOR EACH ROW
  WHEN (OLD.status = 'released' AND NEW.status <> 'weighed'
        AND (NEW.status, NEW.piece_id, NEW.machine_id, NEW.pieces, NEW.cut_length_mm, NEW.cut_width_mm) IS DISTINCT FROM (OLD.status, OLD.piece_id, OLD.machine_id, OLD.pieces, OLD.cut_length_mm, OLD.cut_width_mm))
  EXECUTE FUNCTION cutting_released_changed();
CREATE TRIGGER zz_cutting_job_row_version BEFORE UPDATE ON cutting_job FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- The next remnant letter of a first bar: 250101001-A, -B … (RM01).
CREATE FUNCTION next_remnant_number(p_root bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT r.number || '-' || chr(ascii('A') + (SELECT count(*)::int FROM erp.stock_piece c WHERE c.source = 'remnant' AND erp.piece_root(c.id) = p_root))
    FROM erp.stock_piece r WHERE r.id = p_root
$$;

-- CT09, CT10, RM01, RM02, RM04: weighing the cut pieces. The bar goes out whole; each cut piece comes in at its scale
-- weight; what is left over above the shape's minimum length is a remnant, below it scrap. Value = kg × the bar's ₹/kg.
CREATE FUNCTION cutting_weigh(p_job bigint, p_weights numeric[], p_remnant_length numeric, p_remnant_kg numeric, p_user bigint)
RETURNS erp.cutting_job LANGUAGE plpgsql AS $$
DECLARE
  j erp.cutting_job; sp erp.stock_piece; b erp.stock_balance; ln erp.sales_order_line; sh erp.shape;
  per_kg numeric; w numeric; i integer := 0; new_id bigint; cut numeric := 0; rem numeric := 0; scrap numeric := 0; root bigint; today date := erp.today_ist();
BEGIN
  SELECT * INTO j FROM erp.cutting_job WHERE id = p_job FOR UPDATE;
  IF j.status <> 'released' THEN RAISE EXCEPTION 'Only a released cut is weighed (CT08)' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('stock.cut', 'weigh cut pieces');
  IF cardinality(p_weights) <> j.pieces THEN RAISE EXCEPTION 'Weigh every piece: % planned, % weighed (CT09)', j.pieces, cardinality(p_weights) USING ERRCODE = 'restrict_violation'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_weights) x WHERE x IS NULL OR x <= 0) THEN RAISE EXCEPTION 'Every piece has its weight in kg (CT09)' USING ERRCODE = 'restrict_violation'; END IF;
  SELECT * INTO sp FROM erp.stock_piece WHERE id = j.piece_id FOR UPDATE;
  SELECT * INTO b FROM erp.stock_balance WHERE piece_id = sp.id AND location = 'main';
  IF NOT FOUND OR b.pieces < 1 THEN RAISE EXCEPTION 'Bar % is not in Main stock any more (CT10)', sp.number USING ERRCODE = 'restrict_violation'; END IF;
  SELECT * INTO ln FROM erp.sales_order_line WHERE id = j.order_line_id;
  SELECT s.* INTO sh FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.id = sp.product_id;
  per_kg := CASE WHEN sp.value IS NOT NULL AND sp.weight_kg > 0 THEN sp.value / sp.weight_kg END;
  root := erp.piece_root(sp.id);
  PERFORM set_config('erp.cutting_weigh', p_job::text, true);
  -- the bar goes out whole (one piece of it: a bundle of several is cut one bar at a time)
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, cutting_job_id, recorded_by)
  VALUES (sp.id, 'cut', today, -1, -round(b.weight_kg / b.pieces, 3), 'main', b.rack_id, p_job, p_user);
  FOREACH w IN ARRAY p_weights LOOP
    i := i + 1;
    cut := cut + w;
    INSERT INTO erp.stock_piece (company_id, product_id, number, pieces, length_mm, width_mm, length_status, weight_kg, calc_weight_kg, rate, rate_basis, value, heat_no, mtc_ref, mtc_pending,
                                 source, parent_piece_id, cutting_job_id, received_on, created_by)
    VALUES (sp.company_id, sp.product_id, sp.number || '/' || j.id || '.' || i, 1, j.cut_length_mm, j.cut_width_mm, 'measured', round(w, 3),
            erp.piece_calc_weight_kg(sp.product_id, 1, j.cut_length_mm, j.cut_width_mm), round(per_kg, 2), CASE WHEN per_kg IS NOT NULL THEN 'per_kg' END, round(w * per_kg, 2),
            sp.heat_no, sp.mtc_ref, sp.mtc_pending, 'cut', sp.id, p_job, sp.received_on, p_user)
    RETURNING id INTO new_id;
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, cutting_job_id, recorded_by)
    VALUES (new_id, 'cut_piece', today, 1, round(w, 3), 'main', b.rack_id, p_job, p_user);
  END LOOP;
  IF p_remnant_kg IS NOT NULL AND p_remnant_kg > 0 THEN
    IF p_remnant_length IS NOT NULL AND p_remnant_length >= coalesce(sh.min_usable_mm, 0) THEN
      rem := p_remnant_kg;
      INSERT INTO erp.stock_piece (company_id, product_id, number, pieces, length_mm, width_mm, length_status, weight_kg, calc_weight_kg, rate, rate_basis, value, heat_no, mtc_ref, mtc_pending,
                                   source, parent_piece_id, cutting_job_id, received_on, created_by)
      VALUES (sp.company_id, sp.product_id, erp.next_remnant_number(root), 1, p_remnant_length, sp.width_mm, 'measured', round(p_remnant_kg, 3),
              erp.piece_calc_weight_kg(sp.product_id, 1, p_remnant_length, sp.width_mm), round(per_kg, 2), CASE WHEN per_kg IS NOT NULL THEN 'per_kg' END, round(p_remnant_kg * per_kg, 2),
              sp.heat_no, sp.mtc_ref, sp.mtc_pending, 'remnant', sp.id, p_job, sp.received_on, p_user)
      RETURNING id INTO new_id;
      INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, cutting_job_id, recorded_by)
      VALUES (new_id, 'cut_piece', today, 1, round(p_remnant_kg, 3), 'main', b.rack_id, p_job, p_user);
    ELSE
      scrap := p_remnant_kg;   -- RM02: below the shape's minimum length it is scrap
    END IF;
  END IF;
  UPDATE erp.cutting_job SET status = 'weighed', weighed_by = p_user, weighed_at = now(), bar_kg = round(b.weight_kg / b.pieces, 3), cut_kg = round(cut, 3),
         remnant_kg = round(rem, 3), scrap_kg = round(scrap, 3), loss_kg = round(b.weight_kg / b.pieces - cut - rem - scrap, 3)
   WHERE id = p_job RETURNING * INTO j;
  PERFORM set_config('erp.cutting_weigh', '', true);
  PERFORM erp.release_kept_piece(sp.id, 'Cut for its order') WHERE b.pieces = 1;
  RETURN j;
END $$;

-- -----------------------------------------------------------------------------
-- 4. The stock guards, widened for cutting (and, in 030, the challan)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION stock_piece_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT ((NEW.source = 'grn' AND erp.po_marked('grn_post', (SELECT grn_id FROM erp.grn_line WHERE id = NEW.grn_line_id)))
         OR (NEW.source = 'opening' AND erp.po_marked('opening_approve', (SELECT batch_id FROM erp.opening_stock_line WHERE id = NEW.opening_line_id)))
         OR (NEW.source IN ('cut', 'remnant') AND erp.po_marked('cutting_weigh', NEW.cutting_job_id))) THEN
      RAISE EXCEPTION 'Stock pieces come only from a posted GRN, approved opening stock or a weighed cut' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.value IS NULL AND (erp.po_marked('rate_fill', (SELECT grn_id FROM erp.grn_line WHERE id = OLD.grn_line_id))
                            OR erp.po_marked('opening_value', (SELECT batch_id FROM erp.opening_stock_line WHERE id = OLD.opening_line_id)))
     AND (to_jsonb(NEW) - 'rate' - 'rate_basis' - 'value' - 'row_version' - 'bar_ref') = (to_jsonb(OLD) - 'rate' - 'rate_basis' - 'value' - 'row_version' - 'bar_ref') THEN
    RETURN NEW;
  END IF;
  IF coalesce(current_setting('erp.mtc_attach', true), '') <> ''
     AND (to_jsonb(NEW) - 'mtc_pending' - 'mtc_ref' - 'heat_no' - 'row_version' - 'bar_ref') = (to_jsonb(OLD) - 'mtc_pending' - 'mtc_ref' - 'heat_no' - 'row_version' - 'bar_ref')
     AND NOT NEW.mtc_pending AND (OLD.heat_no IS NULL OR erp.heat_key(OLD.heat_no) = erp.heat_key(NEW.heat_no))
     AND EXISTS (SELECT 1 FROM erp.mtc_document d WHERE d.id = nullif(current_setting('erp.mtc_attach', true), '')::bigint AND d.heat_key = erp.heat_key(NEW.heat_no)) THEN
    PERFORM erp.require_actor('mtc.attach', 'attach an MTC');
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A stock piece''s record never changes: its movements say where it is and how much is left' USING ERRCODE = 'restrict_violation';
END $$;

CREATE OR REPLACE FUNCTION stock_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A stock movement is permanent: it is never changed or deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.kind IN ('sale', 'cut', 'transfer', 'challan') AND NEW.location <> 'main' THEN
    RAISE EXCEPTION 'Bar % is %: it cannot be % until it is released to Main stock (Q09)',
      (SELECT number FROM erp.stock_piece WHERE id = NEW.piece_id), erp.stock_location_phrase(NEW.location),
      CASE NEW.kind WHEN 'sale' THEN 'sold' WHEN 'cut' THEN 'cut' WHEN 'transfer' THEN 'transferred' ELSE 'put on a challan' END
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.kind = 'return' AND NEW.location <> 'rejected' THEN
    RAISE EXCEPTION 'Bar % is %: only rejected bars go back to the vendor (Q10)', (SELECT number FROM erp.stock_piece WHERE id = NEW.piece_id),
      erp.stock_location_phrase(NEW.location) USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT ((NEW.kind = 'receipt' AND erp.po_marked('grn_post', NEW.grn_id)) OR (NEW.kind = 'opening' AND erp.po_marked('opening_approve', NEW.opening_batch_id))
          OR (NEW.kind = 'qc' AND erp.po_marked('qc_mark', NEW.qc_mark_id)) OR (NEW.kind = 'return' AND erp.po_marked('vendor_return', NEW.vendor_return_id))
          OR (NEW.kind = 'reversal' AND erp.po_marked('grn_reverse', NEW.grn_reversal_id))
          OR (NEW.kind IN ('cut', 'cut_piece') AND erp.po_marked('cutting_weigh', NEW.cutting_job_id))
          OR (NEW.kind = 'challan' AND coalesce(current_setting('erp.challan_stock', true), '') <> '')) THEN
    RAISE EXCEPTION 'A stock movement is written only by the document that causes it' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('machine');
SELECT erp.enable_audit('cutting_job');
GRANT SELECT, INSERT, UPDATE ON machine, cutting_job TO erp_app;
GRANT SELECT ON sales_order_line_work TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
