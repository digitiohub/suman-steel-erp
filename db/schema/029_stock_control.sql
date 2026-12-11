-- =============================================================================
-- 029 — Stock control: adjustments, physical count, rack moves, corrections, stock reports (Phase 5b)
--
-- Rules: docs/blueprint/Operations.md SK01–SK07 (Purchase Q09, Q11 for hold and racks, already built).
-- Links: an adjustment, a counted difference or a correction writes its own stock movement on the bar (020); a rack move
-- records the bar's new rack. Below the limit an adjustment goes through and the Owner gets an alert; above it the Owner
-- approves. A physical count approved by the Owner makes the adjustments for what was missing or weighed differently.
-- Changes to merged objects: stock_movement gets two kinds ('adjust', 'move') and their columns; the stock guard is
-- replaced to allow them. Every earlier row still passes.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE TABLE stock_settings (
  company_id         smallint PRIMARY KEY REFERENCES company,
  adjust_limit_value numeric(14,2) NOT NULL DEFAULT 5000.00 CONSTRAINT stock_settings_limit_check CHECK (adjust_limit_value >= 0),   -- SK01 [PENDING SK01-limit]
  slow_moving_days   smallint NOT NULL DEFAULT 180 CONSTRAINT stock_settings_slow_check CHECK (slow_moving_days BETWEEN 7 AND 3650),       -- SK06 [PENDING SK06-days]
  row_version        bigint NOT NULL DEFAULT 1
);
INSERT INTO stock_settings (company_id) SELECT id FROM company;
CREATE FUNCTION stock_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'The stock settings are never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('company.settings', 'change the stock settings');
  RETURN NEW;
END $$;
CREATE TRIGGER stock_settings_guard BEFORE UPDATE OR DELETE ON stock_settings FOR EACH ROW EXECUTE FUNCTION stock_settings_guard();
CREATE TRIGGER zz_stock_settings_row_version BEFORE UPDATE ON stock_settings FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 1. Physical count (SK02)
-- -----------------------------------------------------------------------------
CREATE TABLE stock_count (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id    smallint NOT NULL REFERENCES company,
  rack_id       bigint REFERENCES rack,                                         -- one rack, or every rack when empty
  status        text NOT NULL DEFAULT 'open' CONSTRAINT stock_count_status_check CHECK (status IN ('open', 'submitted', 'approved', 'cancelled')),
  note          text CONSTRAINT stock_count_note_check CHECK (length(note) <= 300),
  status_reason text CONSTRAINT stock_count_reason_check CHECK (length(status_reason) <= 300),
  created_by    bigint NOT NULL REFERENCES app_user,
  created_at    timestamptz NOT NULL DEFAULT now(),
  submitted_by  bigint REFERENCES app_user,
  approved_by   bigint REFERENCES app_user,
  approved_at   timestamptz,
  row_version   bigint NOT NULL DEFAULT 1
);
CREATE TABLE stock_count_line (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  count_id      bigint NOT NULL REFERENCES stock_count,
  piece_id      bigint NOT NULL REFERENCES stock_piece,
  location      text NOT NULL,
  expected_pieces integer NOT NULL,
  expected_kg   numeric(14,3) NOT NULL,
  found         boolean,                                                        -- null: not checked yet
  counted_kg    numeric(14,3) CONSTRAINT stock_count_line_kg_check CHECK (counted_kg > 0),
  note          text CONSTRAINT stock_count_line_note_check CHECK (length(note) <= 200),
  row_version   bigint NOT NULL DEFAULT 1,
  CONSTRAINT stock_count_line_uq UNIQUE (count_id, piece_id)
);

-- -----------------------------------------------------------------------------
-- 2. Adjustments and corrections (SK01, SK07)
-- -----------------------------------------------------------------------------
CREATE TABLE stock_adjustment (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id     smallint NOT NULL REFERENCES company,
  piece_id       bigint NOT NULL REFERENCES stock_piece,
  kind           text NOT NULL CONSTRAINT stock_adjustment_kind_check CHECK (kind IN ('write_off', 'loss', 'gain', 'correction')),
  location       text NOT NULL,
  pieces         integer NOT NULL DEFAULT 0,                                    -- the change: negative out, positive in
  weight_kg      numeric(14,3) NOT NULL,                                        -- the change in kg
  new_length_mm  numeric(10,2) CONSTRAINT stock_adjustment_length_check CHECK (new_length_mm > 0),   -- SK07: the length measured
  value          numeric(14,2),                                                 -- kg × the bar's ₹/kg; null while its rate is pending
  reason         text NOT NULL CONSTRAINT stock_adjustment_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  count_id       bigint REFERENCES stock_count,
  status         text NOT NULL CONSTRAINT stock_adjustment_status_check CHECK (status IN ('posted', 'pending', 'refused')),
  entered_by     bigint NOT NULL REFERENCES app_user,
  entered_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     bigint REFERENCES app_user,
  decided_at     timestamptz,
  decision_note  text CONSTRAINT stock_adjustment_note_check CHECK (length(decision_note) <= 300),
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT stock_adjustment_change CHECK (weight_kg <> 0 OR pieces <> 0 OR new_length_mm IS NOT NULL),
  CONSTRAINT stock_adjustment_sign CHECK ((kind IN ('write_off', 'loss') AND weight_kg <= 0 AND pieces <= 0) OR (kind = 'gain' AND weight_kg >= 0 AND pieces >= 0) OR kind = 'correction')
);
CREATE INDEX stock_adjustment_piece_ix ON stock_adjustment (piece_id);

-- SK03: every move of a bar to another rack.
CREATE TABLE rack_move (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  piece_id   bigint NOT NULL REFERENCES stock_piece,
  from_rack  bigint REFERENCES rack,
  to_rack    bigint NOT NULL REFERENCES rack,
  reason     text CONSTRAINT rack_move_reason_check CHECK (length(reason) <= 200),
  moved_by   bigint NOT NULL REFERENCES app_user,
  moved_at   timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER rack_move_no_change BEFORE UPDATE OR DELETE ON rack_move FOR EACH ROW EXECUTE FUNCTION forbid_delete();

ALTER TABLE stock_movement
  ADD COLUMN stock_adjustment_id bigint REFERENCES stock_adjustment,
  ADD COLUMN rack_move_id        bigint REFERENCES rack_move,
  DROP CONSTRAINT stock_movement_kind_check,
  DROP CONSTRAINT stock_movement_source;
ALTER TABLE stock_movement
  ADD CONSTRAINT stock_movement_kind_check CHECK (kind IN ('receipt', 'opening', 'qc', 'return', 'reversal', 'sale', 'cut', 'cut_piece', 'transfer', 'challan', 'adjust', 'move')),
  ADD CONSTRAINT stock_movement_source CHECK ((kind = 'receipt') = (grn_id IS NOT NULL) AND (kind = 'opening') = (opening_batch_id IS NOT NULL)
                                              AND (kind = 'qc') = (qc_mark_id IS NOT NULL) AND (kind = 'return') = (vendor_return_id IS NOT NULL)
                                              AND (kind = 'reversal') = (grn_reversal_id IS NOT NULL) AND (kind IN ('cut', 'cut_piece')) = (cutting_job_id IS NOT NULL)
                                              AND (kind = 'adjust') = (stock_adjustment_id IS NOT NULL) AND (kind = 'move') = (rack_move_id IS NOT NULL)),
  ADD CONSTRAINT stock_movement_move CHECK (kind <> 'move' OR (pieces = 0 AND weight_kg = 0));

-- The length of a bar as last measured (SK07), else as received.
CREATE FUNCTION piece_length(p_piece bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT a.new_length_mm FROM erp.stock_adjustment a WHERE a.piece_id = p_piece AND a.status = 'posted' AND a.new_length_mm IS NOT NULL ORDER BY a.id DESC LIMIT 1),
                  (SELECT length_mm FROM erp.stock_piece WHERE id = p_piece))
$$;

CREATE FUNCTION may_adjust(p_user bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_user IS NULL OR erp.user_may(p_user, 'stock.adjust.enter')
$$;

-- Writes the movement of a posted adjustment.
CREATE FUNCTION stock_adjust_write(p_adj bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE a erp.stock_adjustment; rack bigint;
BEGIN
  SELECT * INTO a FROM erp.stock_adjustment WHERE id = p_adj;
  IF a.pieces = 0 AND a.weight_kg = 0 THEN RETURN; END IF;   -- a length correction alone moves no stock
  SELECT b.rack_id INTO rack FROM erp.stock_balance b WHERE b.piece_id = a.piece_id AND b.location = a.location;
  rack := coalesce(rack, (SELECT m.rack_id FROM erp.stock_movement m WHERE m.piece_id = a.piece_id ORDER BY m.id DESC LIMIT 1));
  PERFORM set_config('erp.stock_adjust', p_adj::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, stock_adjustment_id, recorded_by)
  VALUES (a.piece_id, 'adjust', erp.today_ist(), a.pieces, a.weight_kg, a.location, rack, p_adj, p_user);
  PERFORM set_config('erp.stock_adjust', '', true);
END $$;

CREATE FUNCTION stock_adjustment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sp erp.stock_piece; lim numeric; per_kg numeric; have record;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An adjustment is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT erp.may_adjust(erp.actor_id()) AND NOT erp.po_marked('count_approve', NEW.count_id) THEN
      RAISE EXCEPTION 'You do not have permission to adjust stock' USING ERRCODE = 'restrict_violation';
    END IF;
    SELECT * INTO sp FROM erp.stock_piece WHERE id = NEW.piece_id;
    SELECT * INTO have FROM erp.stock_balance WHERE piece_id = NEW.piece_id AND location = NEW.location;
    IF NEW.kind <> 'gain' AND (have IS NULL OR have.pieces + NEW.pieces < 0 OR have.weight_kg + NEW.weight_kg < 0) THEN
      RAISE EXCEPTION 'Bar % does not have that much in %: it cannot go below zero (SK01)', sp.number, erp.stock_location_phrase(NEW.location) USING ERRCODE = 'restrict_violation';
    END IF;
    per_kg := CASE WHEN sp.value IS NOT NULL AND sp.weight_kg > 0 THEN sp.value / sp.weight_kg END;
    NEW.value := round(abs(NEW.weight_kg) * per_kg, 2);
    SELECT adjust_limit_value INTO lim FROM erp.stock_settings WHERE company_id = NEW.company_id;
    -- SK01: up to the limit it goes through (the Owner gets an alert); above it, or with no known value, the Owner approves.
    -- An adjustment from a count the Owner approved, or entered by someone who may approve, goes straight through.
    NEW.status := CASE WHEN erp.po_marked('count_approve', NEW.count_id) OR erp.actor_id() IS NULL OR erp.user_may(erp.actor_id(), 'stock.adjust.approve')
                            OR (NEW.value IS NOT NULL AND NEW.value <= lim) OR NEW.kind = 'correction' AND NEW.weight_kg = 0 THEN 'posted' ELSE 'pending' END;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' OR NEW.status NOT IN ('posted', 'refused')
     OR (to_jsonb(NEW) - 'status' - 'decided_by' - 'decided_at' - 'decision_note' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'decided_by' - 'decided_at' - 'decision_note' - 'row_version') THEN
    RAISE EXCEPTION 'An adjustment only changes when the Owner approves or refuses it, once (SK01)' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('stock.adjust.approve', 'approve a stock adjustment');
  IF erp.actor_id() IS NOT NULL AND erp.actor_id() = OLD.entered_by THEN RAISE EXCEPTION 'The person who entered an adjustment cannot approve it' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.status = 'refused' AND btrim(coalesce(NEW.decision_note, '')) = '' THEN RAISE EXCEPTION 'Say why the adjustment is refused' USING ERRCODE = 'restrict_violation'; END IF;
  NEW.decided_by := erp.actor_id(); NEW.decided_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER stock_adjustment_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_adjustment FOR EACH ROW EXECUTE FUNCTION stock_adjustment_guard();
CREATE TRIGGER zz_stock_adjustment_row_version BEFORE UPDATE ON stock_adjustment FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- A posted adjustment writes its stock, and the Owner hears of it (SK01, SK07).
CREATE FUNCTION stock_adjustment_after() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n text := (SELECT number FROM erp.stock_piece WHERE id = NEW.piece_id);
BEGIN
  IF NEW.status = 'posted' AND (TG_OP = 'INSERT' OR OLD.status <> 'posted') THEN
    PERFORM erp.stock_adjust_write(NEW.id, coalesce(NEW.decided_by, NEW.entered_by));
    IF TG_OP = 'INSERT' AND NEW.count_id IS NULL THEN
      INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
      VALUES ('stock_adjusted', 'stock_adjustment', NEW.id, format('Bar %s: %s of %s kg%s — %s.', n, replace(NEW.kind, '_', '-'), NEW.weight_kg,
                                                                  CASE WHEN NEW.new_length_mm IS NOT NULL THEN format(', length now %s mm', trim_scale(NEW.new_length_mm)) ELSE '' END, NEW.reason));
    END IF;
  ELSIF TG_OP = 'INSERT' AND NEW.status = 'pending' THEN
    INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
    VALUES ('stock_adjust_pending', 'stock_adjustment', NEW.id, format('Bar %s: %s of %s kg waits for your approval — %s.', n, replace(NEW.kind, '_', '-'), NEW.weight_kg, NEW.reason));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER stock_adjustment_after AFTER INSERT OR UPDATE ON stock_adjustment FOR EACH ROW EXECUTE FUNCTION stock_adjustment_after();

-- SK03: move a bar (all of it, in the place it is) to another rack.
CREATE FUNCTION rack_move_do(p_piece bigint, p_rack bigint, p_reason text, p_user bigint) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE b record; mid bigint;
BEGIN
  IF p_user IS NOT NULL AND NOT (erp.user_may(p_user, 'stock.rack.manage') OR erp.user_may(p_user, 'stock.adjust.enter')) THEN
    RAISE EXCEPTION 'You do not have permission to move a bar' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.rack WHERE id = p_rack AND is_active) THEN RAISE EXCEPTION 'Choose an active rack from the rack list (Q11)' USING ERRCODE = 'restrict_violation'; END IF;
  SELECT * INTO b FROM erp.stock_balance WHERE piece_id = p_piece AND pieces > 0 ORDER BY pieces DESC LIMIT 1;
  IF b IS NULL THEN RAISE EXCEPTION 'This bar is not in stock' USING ERRCODE = 'restrict_violation'; END IF;
  IF b.rack_id = p_rack THEN RAISE EXCEPTION 'The bar is already on that rack' USING ERRCODE = 'restrict_violation'; END IF;
  INSERT INTO erp.rack_move (piece_id, from_rack, to_rack, reason, moved_by) VALUES (p_piece, b.rack_id, p_rack, nullif(btrim(p_reason), ''), p_user) RETURNING id INTO mid;
  PERFORM set_config('erp.rack_move', mid::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, rack_move_id, recorded_by)
  SELECT p_piece, 'move', erp.today_ist(), 0, 0, x.location, p_rack, mid, p_user FROM erp.stock_balance x WHERE x.piece_id = p_piece AND x.pieces > 0;
  PERFORM set_config('erp.rack_move', '', true);
  RETURN mid;
END $$;

CREATE FUNCTION stock_count_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A count is never deleted: cancel it' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT (erp.actor_id() IS NULL OR erp.user_may(erp.actor_id(), 'stock.rack.manage') OR erp.user_may(erp.actor_id(), 'stock.adjust.enter')) THEN
      RAISE EXCEPTION 'You do not have permission to count stock' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('approved', 'cancelled') THEN RAISE EXCEPTION 'A % count never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'open' AND NEW.status IN ('submitted', 'cancelled')) OR (OLD.status = 'submitted' AND NEW.status IN ('open', 'approved', 'cancelled'))) THEN
      RAISE EXCEPTION 'A % count cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'submitted' AND EXISTS (SELECT 1 FROM erp.stock_count_line x WHERE x.count_id = OLD.id AND x.found IS NULL) THEN
      RAISE EXCEPTION 'Tick every bar as found or missing before submitting the count (SK02)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'approved' THEN
      PERFORM erp.require_actor('owner', 'approve a stock count');   -- SK02: the Owner approves the adjustments
      NEW.approved_by := erp.actor_id(); NEW.approved_at := now();
    END IF;
    IF NEW.status = 'cancelled' AND btrim(coalesce(NEW.status_reason, '')) = '' THEN RAISE EXCEPTION 'Say why the count is cancelled' USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_count_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_count FOR EACH ROW EXECUTE FUNCTION stock_count_guard();
CREATE TRIGGER zz_stock_count_row_version BEFORE UPDATE ON stock_count FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE FUNCTION stock_count_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT status FROM erp.stock_count WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.count_id ELSE NEW.count_id END) <> 'open' THEN
    RAISE EXCEPTION 'Only an open count is ticked' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.piece_id, NEW.expected_pieces, NEW.expected_kg, NEW.location) IS DISTINCT FROM (OLD.piece_id, OLD.expected_pieces, OLD.expected_kg, OLD.location) THEN
    RAISE EXCEPTION 'What the system expected never changes' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER stock_count_line_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_count_line FOR EACH ROW EXECUTE FUNCTION stock_count_line_guard();

-- SK02: a new count lists every bar the system has on the rack (or everywhere).
CREATE FUNCTION stock_count_start(p_rack bigint, p_note text, p_user bigint) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE cid bigint;
BEGIN
  INSERT INTO erp.stock_count (company_id, rack_id, note, created_by) SELECT min(id), p_rack, p_note, p_user FROM erp.company RETURNING id INTO cid;
  INSERT INTO erp.stock_count_line (count_id, piece_id, location, expected_pieces, expected_kg)
  SELECT cid, b.piece_id, b.location, b.pieces, b.weight_kg FROM erp.stock_balance b WHERE b.pieces > 0 AND (p_rack IS NULL OR b.rack_id = p_rack);
  RETURN cid;
END $$;

-- SK02: the Owner approves; what is missing is written off, what weighs differently is adjusted.
CREATE FUNCTION stock_count_approve(p_count bigint, p_user bigint) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE l record; n integer := 0;
BEGIN
  UPDATE erp.stock_count SET status = 'approved' WHERE id = p_count AND status = 'submitted';
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a submitted count is approved' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM set_config('erp.count_approve', p_count::text, true);
  FOR l IN SELECT * FROM erp.stock_count_line x WHERE x.count_id = p_count AND (NOT x.found OR (x.counted_kg IS NOT NULL AND x.counted_kg <> x.expected_kg)) LOOP
    INSERT INTO erp.stock_adjustment (company_id, piece_id, kind, location, pieces, weight_kg, reason, count_id, status, entered_by)
    SELECT c.company_id, l.piece_id, CASE WHEN NOT l.found THEN 'write_off' WHEN l.counted_kg < l.expected_kg THEN 'loss' ELSE 'gain' END, l.location,
           CASE WHEN NOT l.found THEN -l.expected_pieces ELSE 0 END, CASE WHEN NOT l.found THEN -l.expected_kg ELSE l.counted_kg - l.expected_kg END,
           CASE WHEN NOT l.found THEN 'Not found in the physical count' ELSE 'Weighed differently in the physical count' END || coalesce(' — ' || l.note, ''), p_count, 'posted', p_user
      FROM erp.stock_count c WHERE c.id = p_count;
    n := n + 1;
  END LOOP;
  PERFORM set_config('erp.count_approve', '', true);
  RETURN n;
END $$;

-- The stock guard, widened for adjustments and rack moves.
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
          OR (NEW.kind = 'challan' AND coalesce(current_setting('erp.challan_stock', true), '') <> '')
          OR (NEW.kind = 'adjust' AND erp.po_marked('stock_adjust', NEW.stock_adjustment_id))
          OR (NEW.kind = 'move' AND erp.po_marked('rack_move', NEW.rack_move_id))) THEN
    RAISE EXCEPTION 'A stock movement is written only by the document that causes it' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- SK05, SK06: every bar in stock with its value, age, last movement and what kind of stock it is.
CREATE VIEW stock_report AS
SELECT b.piece_id, sp.number, sp.product_id, g.code AS grade, p.shape_code, erp.product_label(sp.product_id) AS product, b.location, b.rack_id, b.pieces, b.weight_kg,
       erp.piece_length(sp.id) AS length_mm, sp.source, sp.received_on, erp.today_ist() - sp.received_on AS age_days,
       (SELECT max(m.on_date) FROM erp.stock_movement m WHERE m.piece_id = sp.id) AS last_moved,
       CASE WHEN sp.value IS NOT NULL AND sp.weight_kg > 0 THEN round(b.weight_kg * sp.value / sp.weight_kg, 2) END AS value
  FROM erp.stock_balance b JOIN erp.stock_piece sp ON sp.id = b.piece_id JOIN erp.product p ON p.id = sp.product_id JOIN erp.grade g ON g.id = p.grade_id
 WHERE b.pieces > 0;

SELECT erp.enable_audit('stock_settings');
SELECT erp.enable_audit('stock_count');
SELECT erp.enable_audit('stock_count_line');
SELECT erp.enable_audit('stock_adjustment');
SELECT erp.enable_audit('rack_move');
GRANT SELECT, UPDATE ON stock_settings TO erp_app;
GRANT SELECT, INSERT, UPDATE ON stock_count, stock_count_line, stock_adjustment TO erp_app;
GRANT SELECT, INSERT ON rack_move TO erp_app;
GRANT SELECT ON stock_report TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
