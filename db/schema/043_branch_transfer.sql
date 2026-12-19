-- =============================================================================
-- 043 — Branches and branch transfers (Phase 5)
--
-- Rules: docs/blueprint/Operations.md BT01–BT08; the e-way bill limit as Sales L19.
-- A transfer starts as a draft that reserves its pieces (BT05); dispatching gives it its own number (BT07) and moves the
-- pieces "In transit"; the branch receives them one by one (BT06). It needs no approval: the Owner gets an alert (BT04).
-- [PENDING BT02-CA] a branch with a different GSTIN needs a tax invoice at transfer value. The firm has one GSTIN today,
-- so such a transfer is refused in plain words until the CA says how that invoice is numbered, valued and sent to Tally.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE TABLE branch (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id     smallint NOT NULL REFERENCES company,
  name           text NOT NULL CONSTRAINT branch_name_check CHECK (btrim(name) <> '' AND length(name) <= 80),
  address        text NOT NULL CONSTRAINT branch_address_check CHECK (btrim(address) <> '' AND length(address) <= 300),
  state_code     char(2) NOT NULL REFERENCES gst_state,
  gstin          text NOT NULL CONSTRAINT branch_gstin_check CHECK (gstin_is_valid(gstin)),
  is_main        boolean NOT NULL DEFAULT false,
  is_active      boolean NOT NULL DEFAULT true,
  status_reason  text CONSTRAINT branch_reason_check CHECK (length(status_reason) <= 300),
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT branch_state CHECK (state_code = left(gstin, 2)),
  CONSTRAINT branch_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> ''),
  CONSTRAINT branch_main_active CHECK (NOT is_main OR is_active)
);
CREATE UNIQUE INDEX branch_name_uq ON branch (company_id, lower(name));
CREATE UNIQUE INDEX branch_main_uq ON branch (company_id) WHERE is_main;
-- The godown the ERP started with: every rack of today belongs to it. Its address is completed by the Owner.
INSERT INTO branch (company_id, name, address, state_code, gstin, is_main) SELECT id, 'Main godown', 'Address to be completed by the Owner', state_code, gstin, true FROM company;
CREATE FUNCTION branch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A branch is never deleted: make it inactive with a reason' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('company.settings', 'change the branches');
  IF TG_OP = 'UPDATE' AND NEW.is_main IS DISTINCT FROM OLD.is_main THEN RAISE EXCEPTION 'The main godown stays the main godown' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER branch_guard BEFORE INSERT OR UPDATE OR DELETE ON branch FOR EACH ROW EXECUTE FUNCTION branch_guard();
CREATE TRIGGER zz_branch_row_version BEFORE UPDATE ON branch FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- A rack stands in one branch; the racks of today are the main godown's.
CREATE FUNCTION main_branch() RETURNS bigint LANGUAGE sql STABLE AS $$ SELECT id FROM erp.branch WHERE is_main ORDER BY company_id LIMIT 1 $$;
ALTER TABLE rack ADD COLUMN branch_id bigint NOT NULL DEFAULT erp.main_branch() REFERENCES branch;
CREATE FUNCTION rack_branch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id AND EXISTS (SELECT 1 FROM erp.stock_balance WHERE rack_id = OLD.id) THEN
    RAISE EXCEPTION 'Rack % has stock on it: move the stock by a branch transfer, not by changing the rack''s branch (BT03)', OLD.code USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rack_branch_guard BEFORE UPDATE ON rack FOR EACH ROW EXECUTE FUNCTION rack_branch_guard();
CREATE FUNCTION piece_branch(p_piece bigint) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT r.branch_id FROM erp.stock_balance b JOIN erp.rack r ON r.id = b.rack_id WHERE b.piece_id = p_piece AND b.pieces > 0 ORDER BY b.location = 'main' DESC LIMIT 1
$$;

CREATE TABLE branch_transfer (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT branch_transfer_number_key UNIQUE,            -- BT07: its own continuing number, at dispatch
  document_number_id  bigint REFERENCES document_number,
  from_branch         bigint NOT NULL REFERENCES branch,
  to_branch           bigint NOT NULL REFERENCES branch,
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT branch_transfer_status_check CHECK (status IN ('draft', 'in_transit', 'received', 'cancelled')),
  expected_on         date,                                                         -- BT08: late when it passes
  transporter_id      bigint REFERENCES vendor,
  vehicle_no          text CONSTRAINT branch_transfer_vehicle_check CHECK (length(vehicle_no) <= 20),
  eway_bill_no        text CONSTRAINT branch_transfer_eway_check CHECK (eway_bill_no ~ '^[0-9]{12}$'),
  eway_valid_to       date,
  note                text CONSTRAINT branch_transfer_note_check CHECK (length(note) <= 300),
  status_reason       text CONSTRAINT branch_transfer_reason_check CHECK (length(status_reason) <= 300),
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  dispatched_by       bigint REFERENCES app_user,
  dispatched_on       date,
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT branch_transfer_branches CHECK (from_branch <> to_branch),
  CONSTRAINT branch_transfer_numbered CHECK ((status IN ('in_transit', 'received')) = (number IS NOT NULL AND dispatched_on IS NOT NULL))
);
CREATE TABLE branch_transfer_line (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id   bigint NOT NULL REFERENCES branch_transfer,
  piece_id      bigint NOT NULL REFERENCES stock_piece,
  pieces        integer CONSTRAINT branch_transfer_line_pieces_check CHECK (pieces >= 1),              -- filled at dispatch, from stock
  weight_kg     numeric(14,3) CONSTRAINT branch_transfer_line_weight_check CHECK (weight_kg > 0),
  value         numeric(14,2),                                                      -- BT07: the real material value
  from_rack     bigint REFERENCES rack,
  to_rack       bigint REFERENCES rack,
  received_by   bigint REFERENCES app_user,
  received_at   timestamptz,
  missing       boolean NOT NULL DEFAULT false,                                      -- BT06: stays in transit and is reported
  missing_note  text CONSTRAINT branch_transfer_line_missing_check CHECK (length(missing_note) <= 300),
  row_version   bigint NOT NULL DEFAULT 1,
  CONSTRAINT branch_transfer_line_uq UNIQUE (transfer_id, piece_id),
  CONSTRAINT branch_transfer_line_received CHECK ((received_at IS NULL) = (to_rack IS NULL)),
  CONSTRAINT branch_transfer_line_missing CHECK (NOT missing OR btrim(coalesce(missing_note, '')) <> '')
);
CREATE INDEX branch_transfer_line_piece_ix ON branch_transfer_line (piece_id);

ALTER TABLE stock_movement
  ADD COLUMN branch_transfer_id bigint REFERENCES branch_transfer,
  ADD CONSTRAINT stock_movement_transfer CHECK ((kind = 'transfer') = (branch_transfer_id IS NOT NULL));

-- BT05: a piece on a draft transfer is reserved: it is not cut, sold or sent to job work meanwhile.
CREATE OR REPLACE FUNCTION piece_free(p_piece bigint, p_except_job bigint DEFAULT NULL) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT erp.piece_location(p_piece) = 'main' AND NOT erp.piece_held(p_piece)
     AND NOT EXISTS (SELECT 1 FROM erp.cutting_job j WHERE j.piece_id = p_piece AND j.status IN ('planned', 'released') AND j.id IS DISTINCT FROM p_except_job)
     AND NOT EXISTS (SELECT 1 FROM erp.branch_transfer_line l JOIN erp.branch_transfer t ON t.id = l.transfer_id WHERE l.piece_id = p_piece AND t.status = 'draft')
$$;

CREATE FUNCTION branch_transfer_problems(p_transfer bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE t erp.branch_transfer; f erp.branch; b erp.branch; out text[] := '{}'; r record; v numeric; lim numeric;
BEGIN
  SELECT * INTO t FROM erp.branch_transfer WHERE id = p_transfer;
  IF t.status <> 'draft' THEN RETURN out; END IF;
  SELECT * INTO f FROM erp.branch WHERE id = t.from_branch;
  SELECT * INTO b FROM erp.branch WHERE id = t.to_branch;
  IF f.gstin <> b.gstin THEN
    out := out || format('%s has another GSTIN, so this is a tax invoice, not a transfer. The CA must confirm how it is made: until then it is not sent from the ERP (BT02).', b.name);
  END IF;
  IF NOT b.is_active THEN out := out || format('%s is not active.', b.name); END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.branch_transfer_line WHERE transfer_id = p_transfer) THEN out := out || 'Add at least one bar.'::text; END IF;
  FOR r IN SELECT sp.number, erp.piece_location(sp.id) AS loc, erp.piece_held(sp.id) AS held, erp.piece_branch(sp.id) AS at_branch, erp.piece_kept_elsewhere(sp.id, NULL) AS kept,
                  EXISTS (SELECT 1 FROM erp.cutting_job j WHERE j.piece_id = sp.id AND j.status IN ('planned', 'released')) AS cutting
             FROM erp.branch_transfer_line l JOIN erp.stock_piece sp ON sp.id = l.piece_id WHERE l.transfer_id = p_transfer ORDER BY sp.number LOOP
    IF r.loc IS DISTINCT FROM 'main' OR r.held THEN out := out || format('Bar %s is not free in Main stock.', r.number);
    ELSIF r.at_branch <> t.from_branch THEN out := out || format('Bar %s is not at %s.', r.number, f.name);
    ELSIF r.cutting THEN out := out || format('Bar %s is planned for a cut.', r.number);
    ELSIF r.kept THEN out := out || format('Bar %s is kept for an order: release it there first.', r.number); END IF;
  END LOOP;
  v := erp.branch_transfer_value(p_transfer);
  SELECT CASE WHEN f.state_code <> b.state_code THEN eway_inter_limit ELSE eway_intra_limit END INTO lim FROM erp.sales_settings WHERE company_id = t.company_id;
  IF t.eway_bill_no IS NULL AND v > lim THEN out := out || format('The material is worth ₹%s, above the e-way bill limit: enter the e-way bill number (BT07).', v); END IF;
  IF EXISTS (SELECT 1 FROM erp.branch_transfer_line l JOIN erp.stock_piece sp ON sp.id = l.piece_id WHERE l.transfer_id = p_transfer AND sp.value IS NULL) AND t.eway_bill_no IS NULL THEN
    out := out || 'A bar has no rate yet, so the value is not known: enter the e-way bill number, or wait for its rate (BT07).'::text;
  END IF;
  RETURN out;
END $$;
-- The value of what is on the transfer: the stock's kg at each bar's own ₹/kg (fixed on the line at dispatch).
CREATE FUNCTION branch_transfer_value(p_transfer bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(coalesce(l.value, CASE WHEN sp.value IS NOT NULL THEN round(b.weight_kg * sp.value / sp.weight_kg, 2) END)), 0.00)
    FROM erp.branch_transfer_line l JOIN erp.stock_piece sp ON sp.id = l.piece_id LEFT JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' WHERE l.transfer_id = p_transfer
$$;

CREATE FUNCTION branch_transfer_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE problems text[];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A transfer is never deleted: a draft is cancelled with a reason' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('sales.delivery.create', 'make a branch transfer');
    IF NEW.status <> 'draft' THEN RAISE EXCEPTION 'A transfer starts as a draft' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('received', 'cancelled') THEN RAISE EXCEPTION 'A % transfer never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'draft' AND NEW.status = 'in_transit' THEN
      IF NOT erp.po_marked('transfer_dispatch', OLD.id) THEN RAISE EXCEPTION 'A transfer leaves only by Dispatch' USING ERRCODE = 'restrict_violation'; END IF;
      problems := erp.branch_transfer_problems(OLD.id);
      IF cardinality(problems) > 0 THEN RAISE EXCEPTION 'The transfer cannot leave yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation'; END IF;
    ELSIF OLD.status = 'in_transit' AND NEW.status = 'received' AND erp.po_marked('transfer_receive', OLD.id) THEN RETURN NEW;
    ELSIF NEW.status = 'cancelled' THEN
      IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'A transfer that has left is not cancelled: it is received, or sent back by a new transfer (BT06)' USING ERRCODE = 'restrict_violation'; END IF;
      IF btrim(coalesce(NEW.status_reason, '')) = '' THEN RAISE EXCEPTION 'Give a reason for cancelling the transfer' USING ERRCODE = 'restrict_violation'; END IF;
    ELSE RAISE EXCEPTION 'A % transfer cannot become %', replace(OLD.status, '_', ' '), replace(NEW.status, '_', ' ') USING ERRCODE = 'restrict_violation'; END IF;
  ELSIF OLD.status = 'in_transit' AND (to_jsonb(NEW) - 'expected_on' - 'transporter_id' - 'vehicle_no' - 'eway_bill_no' - 'eway_valid_to' - 'note' - 'row_version')
        IS DISTINCT FROM (to_jsonb(OLD) - 'expected_on' - 'transporter_id' - 'vehicle_no' - 'eway_bill_no' - 'eway_valid_to' - 'note' - 'row_version') THEN
    RAISE EXCEPTION 'A transfer on the road changes only in its transport details' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('sales.delivery.create', 'change a branch transfer');
  RETURN NEW;
END $$;
CREATE TRIGGER branch_transfer_guard BEFORE INSERT OR UPDATE OR DELETE ON branch_transfer FOR EACH ROW EXECUTE FUNCTION branch_transfer_guard();
CREATE TRIGGER zz_branch_transfer_row_version BEFORE UPDATE ON branch_transfer FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION branch_transfer_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; n text;
BEGIN
  SELECT status INTO st FROM erp.branch_transfer WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.transfer_id ELSE NEW.transfer_id END FOR UPDATE;
  IF st = 'draft' THEN
    IF TG_OP = 'INSERT' THEN
      SELECT number INTO n FROM erp.stock_piece WHERE id = NEW.piece_id;
      IF NOT erp.piece_free(NEW.piece_id) THEN RAISE EXCEPTION 'Bar % is not free: it is held, planned for a cut, sent, or on another transfer (BT05)', n USING ERRCODE = 'restrict_violation'; END IF;
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'UPDATE' AND st = 'in_transit' AND OLD.received_at IS NULL
     AND (NEW.transfer_id, NEW.piece_id, NEW.pieces, NEW.weight_kg, NEW.value, NEW.from_rack) IS NOT DISTINCT FROM (OLD.transfer_id, OLD.piece_id, OLD.pieces, OLD.weight_kg, OLD.value, OLD.from_rack) THEN
    PERFORM erp.require_actor('purchase.receive', 'receive a branch transfer');
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'The bars of a transfer that has left do not change (BT06)' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER branch_transfer_line_guard BEFORE INSERT OR UPDATE OR DELETE ON branch_transfer_line FOR EACH ROW EXECUTE FUNCTION branch_transfer_line_guard();
CREATE TRIGGER zz_branch_transfer_line_row_version BEFORE UPDATE ON branch_transfer_line FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- BT05, BT07: dispatch — the number, each bar's kg and value from stock, and Main stock → In transit.
CREATE FUNCTION branch_transfer_dispatch(p_transfer bigint, p_user bigint) RETURNS erp.branch_transfer LANGUAGE plpgsql AS $$
DECLARE t erp.branch_transfer; dn erp.document_number;
BEGIN
  PERFORM 1 FROM erp.branch_transfer WHERE id = p_transfer FOR UPDATE;
  PERFORM erp.require_actor('sales.delivery.create', 'dispatch a branch transfer');
  UPDATE erp.branch_transfer_line l SET pieces = b.pieces, weight_kg = b.weight_kg, from_rack = b.rack_id, value = CASE WHEN sp.value IS NOT NULL THEN round(b.weight_kg * sp.value / sp.weight_kg, 2) END
    FROM erp.stock_balance b, erp.stock_piece sp WHERE l.transfer_id = p_transfer AND b.piece_id = l.piece_id AND b.location = 'main' AND sp.id = l.piece_id;
  dn := erp.next_document_number('branch_transfer', 'branch_transfer', erp.today_ist(), p_user);
  PERFORM set_config('erp.transfer_dispatch', p_transfer::text, true);
  UPDATE erp.branch_transfer SET status = 'in_transit', number = dn.formatted, document_number_id = dn.id, dispatched_by = p_user, dispatched_on = erp.today_ist() WHERE id = p_transfer RETURNING * INTO t;
  PERFORM set_config('erp.transfer_dispatch', '', true);
  PERFORM set_config('erp.transfer_stock', p_transfer::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, branch_transfer_id, recorded_by)
  SELECT l.piece_id, 'transfer', erp.today_ist(), s.sign * l.pieces, s.sign * l.weight_kg, s.place, l.from_rack, p_transfer, p_user
    FROM erp.branch_transfer_line l CROSS JOIN (VALUES (-1, 'main'), (1, 'in_transit')) s(sign, place) WHERE l.transfer_id = p_transfer ORDER BY l.id, s.sign;
  PERFORM set_config('erp.transfer_stock', '', true);
  RETURN t;
END $$;

-- BT06: receive one bar onto a rack of the branch. The last one closes the transfer.
CREATE FUNCTION branch_transfer_receive(p_line bigint, p_rack bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE l erp.branch_transfer_line; t erp.branch_transfer;
BEGIN
  SELECT * INTO l FROM erp.branch_transfer_line WHERE id = p_line FOR UPDATE;
  SELECT * INTO t FROM erp.branch_transfer WHERE id = l.transfer_id FOR UPDATE;
  PERFORM erp.require_actor('purchase.receive', 'receive a branch transfer');
  IF t.status <> 'in_transit' OR l.received_at IS NOT NULL THEN RAISE EXCEPTION 'This bar is not on its way any more' USING ERRCODE = 'restrict_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.rack WHERE id = p_rack AND branch_id = t.to_branch AND is_active) THEN RAISE EXCEPTION 'Choose a rack of the branch that receives the bar (BT06)' USING ERRCODE = 'restrict_violation'; END IF;
  UPDATE erp.branch_transfer_line SET to_rack = p_rack, received_by = p_user, received_at = now(), missing = false WHERE id = p_line;
  PERFORM set_config('erp.transfer_stock', t.id::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, branch_transfer_id, recorded_by)
  VALUES (l.piece_id, 'transfer', erp.today_ist(), -l.pieces, -l.weight_kg, 'in_transit', l.from_rack, t.id, p_user),
         (l.piece_id, 'transfer', erp.today_ist(), l.pieces, l.weight_kg, 'main', p_rack, t.id, p_user);
  PERFORM set_config('erp.transfer_stock', '', true);
  IF NOT EXISTS (SELECT 1 FROM erp.branch_transfer_line WHERE transfer_id = t.id AND received_at IS NULL) THEN
    PERFORM set_config('erp.transfer_receive', t.id::text, true);
    UPDATE erp.branch_transfer SET status = 'received' WHERE id = t.id;
    PERFORM set_config('erp.transfer_receive', '', true);
  END IF;
END $$;

SELECT erp.enable_audit('branch');
SELECT erp.enable_audit('branch_transfer');
SELECT erp.enable_audit('branch_transfer_line');
GRANT SELECT, INSERT, UPDATE ON branch, branch_transfer TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON branch_transfer_line TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
