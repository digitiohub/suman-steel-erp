-- =============================================================================
-- SUMAN STEELS ERP — Phase 3b2: quality check per bar, hold and release, rejected bars and the vendor return
-- challan, heat number and MTC file, samples, GRN reversal, and the stock the reorder proposal reads
-- 17 Nov 2026 · rules Q07–Q10, N06–N08, O08 (docs/blueprint/Purchase.md); P13 (Masters); owner's answers of
-- 17 Nov 2026 (QC by Stores or an Owner; release by Stores or an Owner, with a reason, the Owners alerted).
--
-- What the database itself guarantees (the server checks first and says it in plain words):
--   * a QC result is recorded on one bar, by its own number (never by its position in a list), by someone with
--     qc.mark; a release by someone with qc.release, always with a reason, on the version of the bar they saw;   Q08, Q09
--   * a bar on QC hold, a sample or a rejected bar never goes out on a sale, a cut, a transfer or a challan  Q09, N07
--   * the order's received quantity = arrived − rejected, kept by every rejection and release               N06
--   * a release done by someone who is not an Owner raises an Owner alert (bar, product, reason, who)       Q09, N07
--   * a vendor return challan takes only rejected bars of its own vendor out of stock (RC/26-27/0001)       Q10
--   * an MTC is a PDF/JPG/PNG of at most 10 MB, its type read from its content; it is linked only to bars of
--     its own heat, and clears "MTC pending" on those bars only                                          Q07, O08
--   * a posted GRN is reversed only by an Owner, on the version seen, only while no bar of it has gone out;
--     the reversal is its own permanent document (GRR/26-27/0001): the bars leave stock, the order's received
--     quantities go back, nothing is deleted, and the same challan can then be entered again               N08
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 0. Five new permissions (owner, 17 Nov 2026) and two number series
-- -----------------------------------------------------------------------------
-- Owner's answer of 17 Nov 2026: the return challan and attaching an MTC → Stores, Purchase, Owners; asking for a GRN
-- reversal → Stores, Purchase, Accounts head, Owners. Not Sales or Accounts. (Reversing stays purchase.grn.reverse.)
UPDATE permission SET sort_order = sort_order + 3 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'purchase.receive');
INSERT INTO permission (key, description, "group", sort_order)
SELECT x.k, x.d, 'Purchase', p.sort_order + x.n
  FROM permission p, (VALUES
    (1, 'vendor_return.create', 'Make a return challan that sends rejected bars back to their vendor'),
    (2, 'mtc.attach', 'Attach a mill test certificate (MTC) to its heat number and the bars of that heat'),
    (3, 'grn.reversal.request', 'Ask for a posted GRN to be reversed, with the reason (an Owner reverses it)')) AS x(n, k, d)
 WHERE p.key = 'purchase.receive';
INSERT INTO role_permission (role_id, permission_key)
SELECT r.id, x.k FROM role r JOIN (VALUES ('owner', 'vendor_return.create'), ('stores_dispatch', 'vendor_return.create'), ('purchase', 'vendor_return.create'),
                                          ('owner', 'mtc.attach'), ('stores_dispatch', 'mtc.attach'), ('purchase', 'mtc.attach'),
                                          ('owner', 'grn.reversal.request'), ('stores_dispatch', 'grn.reversal.request'), ('purchase', 'grn.reversal.request'),
                                          ('accounts_head', 'grn.reversal.request')) x(role, k)
    ON x.role = r.key;

UPDATE permission SET sort_order = sort_order + 2 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'stock.rack.manage');
INSERT INTO permission (key, description, "group", sort_order)
SELECT x.k, x.d, 'Stock and cutting', p.sort_order + x.n
  FROM permission p, (VALUES
    (1, 'qc.mark', 'Quality check: pick a bar by its number and mark it Accepted, QC hold, Rejected or Sample, with a reason'),
    (2, 'qc.release', 'Release a bar from QC hold, Rejected or Samples to Main stock, with a reason (the Owners are alerted)')) AS x(n, k, d)
 WHERE p.key = 'stock.rack.manage';
INSERT INTO role_permission (role_id, permission_key)
SELECT r.id, x.k FROM role r JOIN (VALUES ('owner', 'qc.mark'), ('stores_dispatch', 'qc.mark'), ('owner', 'qc.release'), ('stores_dispatch', 'qc.release')) x(role, k)
    ON x.role = r.key;

-- Q10: the vendor return challan has its own gap-free series; N08: so has the GRN reversal (prefixes kept by the owner, 17 Nov 2026).
INSERT INTO number_series (key, name, prefix_pattern, restarts_yearly, padding, max_length, document_types, sort_order) VALUES
  ('vendor_return', 'Return challan to vendor', 'RC/{fy}/',  true, 4, 16, ARRAY['vendor_return'], 24),   -- Q10
  ('grn_reversal',  'GRN reversal',             'GRR/{fy}/', true, 4, 16, ARRAY['grn_reversal'], 25);   -- N08

-- -----------------------------------------------------------------------------
-- 1. Small helpers
-- -----------------------------------------------------------------------------
-- A heat number as compared: spaces and capitals ignored ("h 4471" = "H4471").
CREATE FUNCTION heat_key(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT upper(regexp_replace(coalesce(p, ''), '\s', '', 'g'))
$$;

-- Where a bar is now: its one location with stock; NULL when it has left stock; 'split' never happens before cutting.
CREATE FUNCTION piece_location(p_piece bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN count(*) = 0 THEN NULL WHEN count(*) = 1 THEN max(location) ELSE 'split' END
    FROM erp.stock_balance WHERE piece_id = p_piece AND pieces > 0
$$;

-- "on QC hold", "a sample", "rejected — to return to the vendor": how a location reads in a sentence.
CREATE FUNCTION stock_location_phrase(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p WHEN 'main' THEN 'in Main stock' WHEN 'qc_hold' THEN 'on QC hold' WHEN 'samples' THEN 'a sample'
                WHEN 'rejected' THEN 'rejected (to return to the vendor)' ELSE p END
$$;

-- N06: what one bar counted as received on its order line, in the order's unit (kg: its weight; pieces or bars:
-- its count; m: its length). NULL when it did not come against an order.
-- Codex P1 (17 Nov 2026): the shares of a line's bars add up EXACTLY to what posting counted for the line
-- (grn_line_received rounds the line's total length once). For metres each bar takes the rounded running total up to
-- and including it, minus the rounded running total before it (bars in the order they were made), so rejecting or
-- reversing every bar takes back exactly the posted quantity — never 0.001 m more or less. Kg: the bars' weights
-- add up to the weighed weight already (Q04); pieces are whole numbers.
CREATE FUNCTION piece_order_qty(p_piece bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN gl.po_line_id IS NULL THEN NULL
              WHEN gl.unit = 'kg' THEN sp.weight_kg
              WHEN gl.unit IN ('pcs', 'bar') THEN sp.pieces::numeric
              ELSE round(r.upto / 1000, 3) - round((r.upto - sp.pieces * coalesce(sp.length_mm, 0)) / 1000, 3) END
    FROM erp.stock_piece sp JOIN erp.grn_line gl ON gl.id = sp.grn_line_id
    CROSS JOIN LATERAL (SELECT sum(x.pieces * coalesce(x.length_mm, 0)) AS upto FROM erp.stock_piece x
                         WHERE x.grn_line_id = sp.grn_line_id AND x.id <= sp.id) r
   WHERE sp.id = p_piece
$$;

-- O09 with N06 and N08: the receipt status an order's received quantities give. A line is still open while its balance
-- is not closed and less than ordered is received. Nothing received at all: Sent (if it was sent) or Confirmed.
CREATE FUNCTION po_receipt_status(p_po bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM erp.purchase_order_line l WHERE l.po_id = o.id AND l.closed_at IS NULL AND l.received_qty < l.quantity) THEN 'received'
              WHEN EXISTS (SELECT 1 FROM erp.purchase_order_line l WHERE l.po_id = o.id AND (l.received_qty > 0 OR l.closed_at IS NOT NULL)) THEN 'partially_received'
              WHEN o.sent_at IS NOT NULL THEN 'sent'
              ELSE 'confirmed' END
    FROM erp.purchase_order o WHERE o.id = p_po
$$;

-- Adds `p_qty` (negative: takes it away) to an order line's received quantity, and gives the order the receipt
-- status that follows — under the GRN mark the order guards ask for. A draft, closed, short-closed or cancelled
-- order keeps its status.
CREATE FUNCTION po_line_receive(p_pol bigint, p_qty numeric) RETURNS void LANGUAGE plpgsql AS $$
DECLARE po bigint;
BEGIN
  IF p_pol IS NULL OR p_qty IS NULL OR p_qty = 0 THEN RETURN; END IF;
  -- O11 (Codex P1, 24 Nov 2026): nothing is ever added to a cancelled order.
  IF p_qty > 0 AND EXISTS (SELECT 1 FROM erp.purchase_order_line l JOIN erp.purchase_order o ON o.id = l.po_id WHERE l.id = p_pol AND o.status = 'cancelled') THEN
    RAISE EXCEPTION 'The order is cancelled: nothing more is counted as received against it (O11)' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM set_config('erp.grn_posting', 'on', true);
  UPDATE erp.purchase_order_line SET received_qty = received_qty + p_qty WHERE id = p_pol RETURNING po_id INTO po;
  UPDATE erp.purchase_order o SET status = erp.po_receipt_status(o.id)
   WHERE o.id = po AND o.status IN ('confirmed', 'sent', 'partially_received', 'received') AND o.status <> erp.po_receipt_status(o.id);
  PERFORM set_config('erp.grn_posting', '', true);
END $$;

-- -----------------------------------------------------------------------------
-- 2. Stock movements: QC moves, returns to the vendor, reversals — and only Main stock ever goes out (Q09, N07)
-- -----------------------------------------------------------------------------
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_kind_check;
ALTER TABLE stock_movement DROP CONSTRAINT stock_movement_source;
ALTER TABLE stock_movement
  ADD COLUMN qc_mark_id       bigint,
  ADD COLUMN vendor_return_id bigint,
  ADD COLUMN grn_reversal_id  bigint,
  -- 'sale', 'cut', 'transfer' and 'challan' are written by their own steps later; their rule (only Main stock goes
  -- out) is in the guard already, so no later step can forget it.
  ADD CONSTRAINT stock_movement_kind_check CHECK (kind IN ('receipt', 'opening', 'qc', 'return', 'reversal', 'sale', 'cut', 'transfer', 'challan')),
  ADD CONSTRAINT stock_movement_source CHECK ((kind = 'receipt') = (grn_id IS NOT NULL) AND (kind = 'opening') = (opening_batch_id IS NOT NULL)
                                              AND (kind = 'qc') = (qc_mark_id IS NOT NULL) AND (kind = 'return') = (vendor_return_id IS NOT NULL)
                                              AND (kind = 'reversal') = (grn_reversal_id IS NOT NULL)),
  ADD CONSTRAINT stock_movement_out CHECK (kind NOT IN ('return', 'reversal') OR (pieces < 0 AND weight_kg < 0));
CREATE INDEX stock_movement_kind_ix ON stock_movement (kind) WHERE kind NOT IN ('receipt', 'opening');

CREATE OR REPLACE FUNCTION stock_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A stock movement is permanent: it is never changed or deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  -- Q09, N07, Q10: a bar on QC hold, a sample or a rejected bar never goes out on a sale, a cut, a transfer or a challan.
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
          OR (NEW.kind = 'reversal' AND erp.po_marked('grn_reverse', NEW.grn_reversal_id))) THEN
    RAISE EXCEPTION 'A stock movement is written only by the document that causes it' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Quality check per bar (Q08, Q09, N06, N07 — owner, 17 Nov 2026)
-- -----------------------------------------------------------------------------
-- One row per decision on one bar, picked by its own number: Accepted (stays in Main stock), Hold (→ QC hold),
-- Rejected (→ Rejected — return to vendor), Sample (→ Samples), Release (QC hold, Rejected or Samples → Main stock).
-- Never changed or deleted: the bar's history is these rows and its movements.
CREATE TABLE qc_mark (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  piece_id          bigint NOT NULL REFERENCES stock_piece,
  action            text NOT NULL CONSTRAINT qc_mark_action_check CHECK (action IN ('accept', 'hold', 'reject', 'sample', 'release')),
  from_location     text NOT NULL CONSTRAINT qc_mark_from_check CHECK (from_location IN ('main', 'qc_hold', 'samples', 'rejected')),
  to_location       text NOT NULL CONSTRAINT qc_mark_to_check CHECK (to_location IN ('main', 'qc_hold', 'samples', 'rejected')),
  reason            text CONSTRAINT qc_mark_reason_length CHECK (length(reason) <= 300),
  reviewed_version  text NOT NULL,                                          -- the bar as the person saw it
  marked_by         bigint NOT NULL REFERENCES app_user,
  marked_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qc_mark_reason CHECK (action = 'accept' OR btrim(coalesce(reason, '')) <> ''),
  CONSTRAINT qc_mark_move CHECK (
       (action = 'accept'  AND from_location = 'main' AND to_location = 'main')
    OR (action = 'hold'    AND from_location = 'main' AND to_location = 'qc_hold')
    OR (action = 'reject'  AND from_location IN ('main', 'qc_hold') AND to_location = 'rejected')
    OR (action = 'sample'  AND from_location = 'main' AND to_location = 'samples')
    OR (action = 'release' AND from_location IN ('qc_hold', 'samples', 'rejected') AND to_location = 'main'))
);
CREATE INDEX qc_mark_piece_ix ON qc_mark (piece_id, id);
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_qc_fk FOREIGN KEY (qc_mark_id) REFERENCES qc_mark;

CREATE FUNCTION qc_mark_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id();
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A QC result is permanent: a later decision is a new mark (Q08)' USING ERRCODE = 'restrict_violation';
  END IF;
  -- Owner, 17 Nov 2026: QC by Stores or an Owner (qc.mark); release by Stores or an Owner (qc.release), with a reason.
  PERFORM erp.require_actor(CASE NEW.action WHEN 'release' THEN 'qc.release' ELSE 'qc.mark' END,
                            CASE NEW.action WHEN 'release' THEN 'release a bar to Main stock' ELSE 'mark the quality of a bar' END);
  IF a IS NOT NULL AND NEW.marked_by IS DISTINCT FROM a THEN
    RAISE EXCEPTION 'A QC result is recorded under the name of the person marking it' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT erp.po_marked('qc_piece', NEW.piece_id) THEN
    RAISE EXCEPTION 'A QC result is recorded only by marking the bar (qc_apply)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF a IS NOT NULL AND NOT erp.was_reviewed('stock_piece', NEW.piece_id) THEN
    RAISE EXCEPTION 'An approval must say which version was reviewed: open it again, review it, then approve.' USING ERRCODE = 'restrict_violation';
  END IF;
  IF erp.piece_location(NEW.piece_id) IS DISTINCT FROM NEW.from_location THEN
    RAISE EXCEPTION 'Bar % is %, not %', (SELECT number FROM erp.stock_piece WHERE id = NEW.piece_id),
      coalesce(erp.stock_location_phrase(erp.piece_location(NEW.piece_id)), 'no longer in stock'), erp.stock_location_phrase(NEW.from_location)
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER qc_mark_guard BEFORE INSERT OR UPDATE OR DELETE ON qc_mark FOR EACH ROW EXECUTE FUNCTION qc_mark_guard();

-- Marks one bar: records the decision, moves it (two movements, out of one location and into the other, same rack),
-- keeps the order's received quantity = arrived − rejected (N06), and alerts the Owners when someone who is not an
-- Owner releases a bar or takes a sample into Main stock (Q09, N07). Called inside the server's transaction, as the
-- person deciding (the guard checks their permission and that they reviewed the bar).
CREATE FUNCTION qc_apply(p_piece bigint, p_action text, p_reason text, p_user bigint, p_on date) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE sp erp.stock_piece; b record; loc text; to_loc text; qid bigint; q numeric; pol bigint; ol record; extra numeric;
BEGIN
  SELECT * INTO sp FROM erp.stock_piece WHERE id = p_piece FOR UPDATE;
  IF sp.id IS NULL THEN RAISE EXCEPTION 'No such bar' USING ERRCODE = 'no_data_found'; END IF;
  loc := erp.piece_location(p_piece);
  IF loc IS NULL OR loc = 'split' THEN
    RAISE EXCEPTION 'Bar % is no longer in stock as one piece: it cannot be marked', sp.number USING ERRCODE = 'restrict_violation';
  END IF;
  to_loc := CASE p_action WHEN 'accept' THEN 'main' WHEN 'hold' THEN 'qc_hold' WHEN 'reject' THEN 'rejected' WHEN 'sample' THEN 'samples' WHEN 'release' THEN 'main' END;
  IF to_loc IS NULL THEN RAISE EXCEPTION 'Unknown QC action %', p_action; END IF;
  IF p_action IN ('accept', 'hold', 'sample') AND loc <> 'main' THEN
    RAISE EXCEPTION 'Bar % is %: %', sp.number, erp.stock_location_phrase(loc),
      CASE WHEN p_action = 'accept' THEN 'to put it back in Main stock, release it with a reason (Q09)' ELSE 'only a bar in Main stock is put on hold or made a sample' END
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF p_action = 'reject' AND loc NOT IN ('main', 'qc_hold') THEN
    RAISE EXCEPTION 'Bar % is %: release it first if it is to be rejected', sp.number, erp.stock_location_phrase(loc) USING ERRCODE = 'restrict_violation';
  END IF;
  IF p_action = 'release' AND loc = 'main' THEN
    RAISE EXCEPTION 'Bar % is already in Main stock', sp.number USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT * INTO b FROM erp.stock_balance WHERE piece_id = p_piece AND location = loc;
  PERFORM set_config('erp.qc_piece', p_piece::text, true);
  INSERT INTO erp.qc_mark (piece_id, action, from_location, to_location, reason, reviewed_version, marked_by)
  VALUES (p_piece, p_action, loc, to_loc, nullif(btrim(coalesce(p_reason, '')), ''), erp.review_version('stock_piece', p_piece), p_user)
  RETURNING id INTO qid;
  PERFORM set_config('erp.qc_piece', '', true);
  IF to_loc <> loc THEN
    PERFORM set_config('erp.qc_mark', qid::text, true);
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, qc_mark_id, recorded_by)
    VALUES (p_piece, 'qc', p_on, -b.pieces, -b.weight_kg, loc, b.rack_id, qid, p_user),
           (p_piece, 'qc', p_on, b.pieces, b.weight_kg, to_loc, b.rack_id, qid, p_user);
    PERFORM set_config('erp.qc_mark', '', true);
  END IF;
  -- N06: received on the order = arrived − rejected.
  IF (to_loc = 'rejected') <> (loc = 'rejected') THEN
    q := erp.piece_order_qty(p_piece);
    SELECT gl.po_line_id INTO pol FROM erp.grn_line gl WHERE gl.id = sp.grn_line_id;
    -- O14, N05 (Codex P1, 17 Nov 2026): a rejected bar released after its replacement came would take the order above
    -- what was ordered. That extra needs the same acceptance as at a GRN: up to the first limit Purchase or an Owner,
    -- above it only an Owner, above the second limit nobody. Checked on the locked order line, before anything changes.
    IF loc = 'rejected' AND pol IS NOT NULL THEN
      SELECT l.*, s.over_receipt_staff_pct AS staff, s.over_receipt_owner_pct AS owner_pct, o.status AS po_status,
             coalesce(o.number, o.draft_number, 'draft order') AS po_label
        INTO ol FROM erp.purchase_order_line l JOIN erp.purchase_order o ON o.id = l.po_id
        JOIN erp.purchase_settings s ON s.company_id = o.company_id WHERE l.id = pol FOR UPDATE OF l;
      -- O11, O12 (Codex P1, 24 Nov 2026): a rejected bar is never released into a cancelled order; into a closed or
      -- short-closed order only by an Owner (and then within the over-receipt limits below).
      IF ol.po_status = 'cancelled' THEN
        RAISE EXCEPTION 'Order % is cancelled: bar % cannot be released into it. Send it back on a return challan (O11)', ol.po_label, sp.number USING ERRCODE = 'restrict_violation';
      END IF;
      IF ol.po_status IN ('closed', 'short_closed') AND NOT erp.user_is_owner(p_user) THEN
        RAISE EXCEPTION 'Order % is closed: only an Owner may release bar % into it, or send it back on a return challan (O12)', ol.po_label, sp.number USING ERRCODE = 'restrict_violation';
      END IF;
      IF ol.received_qty + q > ol.quantity THEN
        extra := erp.percent_of(ol.received_qty + q - ol.quantity, ol.quantity, 4);
        IF ol.owner_pct IS NOT NULL AND extra > ol.owner_pct THEN
          RAISE EXCEPTION 'Releasing bar % would make order % line % % more than ordered — above the limit of %, so it cannot be accepted. Send it back on a return challan (O14)',
            sp.number, ol.po_label, ol.line_no, trim_scale(round(extra, 2)) || '%', trim_scale(ol.owner_pct) || '%' USING ERRCODE = 'restrict_violation';
        END IF;
        IF NOT erp.may_accept_over(p_user, CASE WHEN extra > ol.staff THEN 'owner' ELSE 'staff' END) THEN
          RAISE EXCEPTION 'Releasing bar % would make order % line % % more than ordered (its replacement has come): only an Owner may release it now, or send it back on a return challan (O14)',
            sp.number, ol.po_label, ol.line_no, trim_scale(round(extra, 2)) || '%' USING ERRCODE = 'restrict_violation';
        END IF;
      END IF;
    END IF;
    PERFORM erp.po_line_receive(pol, CASE WHEN to_loc = 'rejected' THEN -q ELSE q END);
  END IF;
  -- Q09, N07 (owner, 17 Nov 2026): the Owners are alerted when Stores (anyone but an Owner) releases a bar.
  IF p_action = 'release' AND NOT erp.user_is_owner(p_user) THEN
    INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
    VALUES ('qc_release', 'stock_piece', p_piece,
            format('Bar %s (%s) was released from %s to Main stock by %s. Reason: %s',
                   sp.number, erp.product_label(sp.product_id), erp.stock_location_label(loc), (SELECT full_name FROM erp.app_user WHERE id = p_user), p_reason));
  END IF;
  RETURN qid;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Rejected bars go back to the vendor on a return challan (Q10)
-- -----------------------------------------------------------------------------
-- A simple challan: our number (RC/26-27/0001, gap-free), the vendor, vehicle, LR and e-way bill number, and what the
-- vendor does — replace the bars (a fresh GRN against the same order) or a debit note (step 3c). No customer data.
CREATE TABLE vendor_return (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text NOT NULL CONSTRAINT vendor_return_number_key UNIQUE,
  document_number_id  bigint NOT NULL REFERENCES document_number,
  return_date         date NOT NULL,
  vendor_id           bigint NOT NULL REFERENCES vendor,
  vehicle_no          text NOT NULL CONSTRAINT vendor_return_vehicle_check CHECK (btrim(vehicle_no) <> '' AND length(vehicle_no) <= 20),
  lr_no               text CONSTRAINT vendor_return_lr_check CHECK (length(lr_no) <= 40),
  eway_bill_no        text CONSTRAINT vendor_return_eway_check CHECK (eway_bill_no ~ '^[0-9]{12}$'),   -- 12 digits
  settlement          text NOT NULL CONSTRAINT vendor_return_settlement_check CHECK (settlement IN ('replacement', 'debit_note')),
  note                text CONSTRAINT vendor_return_note_length CHECK (length(note) <= 500),
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  row_version         bigint NOT NULL DEFAULT 1
);
CREATE INDEX vendor_return_vendor_ix ON vendor_return (vendor_id, id DESC);

CREATE TABLE vendor_return_line (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  return_id   bigint NOT NULL REFERENCES vendor_return,
  line_no     smallint NOT NULL CONSTRAINT vendor_return_line_no_check CHECK (line_no BETWEEN 1 AND 500),
  piece_id    bigint NOT NULL CONSTRAINT vendor_return_line_piece_key UNIQUE REFERENCES stock_piece,   -- a bar goes back once
  grn_id      bigint NOT NULL REFERENCES grn,
  pieces      integer NOT NULL CONSTRAINT vendor_return_line_pieces_check CHECK (pieces > 0),
  weight_kg   numeric(14,3) NOT NULL CONSTRAINT vendor_return_line_weight_check CHECK (weight_kg > 0),
  CONSTRAINT vendor_return_line_no_uq UNIQUE (return_id, line_no)
);
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_return_fk FOREIGN KEY (vendor_return_id) REFERENCES vendor_return;

CREATE FUNCTION vendor_return_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v bigint; loc text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A return challan is permanent: it is never changed or deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('vendor_return.create', 'send rejected bars back to the vendor');
  IF TG_TABLE_NAME = 'vendor_return' THEN
    IF erp.actor_id() IS NOT NULL AND NEW.created_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'A return challan is made under the name of the person making it' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT erp.po_marked('vendor_return', NEW.return_id) THEN
    RAISE EXCEPTION 'Bars are put on a return challan only when it is made' USING ERRCODE = 'restrict_violation';
  END IF;
  SELECT g.vendor_id INTO v FROM erp.stock_piece sp JOIN erp.grn_line gl ON gl.id = sp.grn_line_id JOIN erp.grn g ON g.id = gl.grn_id WHERE sp.id = NEW.piece_id;
  IF v IS DISTINCT FROM (SELECT vendor_id FROM erp.vendor_return WHERE id = NEW.return_id) THEN
    RAISE EXCEPTION 'Bar % did not come from this vendor (Q10)', (SELECT number FROM erp.stock_piece WHERE id = NEW.piece_id) USING ERRCODE = 'restrict_violation';
  END IF;
  loc := erp.piece_location(NEW.piece_id);
  IF loc IS DISTINCT FROM 'rejected' THEN
    RAISE EXCEPTION 'Bar % is %: only rejected bars go back to the vendor (Q10)', (SELECT number FROM erp.stock_piece WHERE id = NEW.piece_id),
      coalesce(erp.stock_location_phrase(loc), 'no longer in stock') USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vendor_return_guard BEFORE INSERT OR UPDATE OR DELETE ON vendor_return FOR EACH ROW EXECUTE FUNCTION vendor_return_guard();
CREATE TRIGGER vendor_return_line_guard BEFORE INSERT OR UPDATE OR DELETE ON vendor_return_line FOR EACH ROW EXECUTE FUNCTION vendor_return_guard();

-- Puts the rejected bars on the challan and takes them out of stock (one movement each, from "Rejected").
CREATE FUNCTION vendor_return_write(p_return bigint, p_pieces bigint[], p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r erp.vendor_return; pid bigint; b record; n integer := 0;
BEGIN
  SELECT * INTO r FROM erp.vendor_return WHERE id = p_return;
  IF cardinality(coalesce(p_pieces, '{}')) = 0 THEN RAISE EXCEPTION 'Choose the rejected bars that go back' USING ERRCODE = 'check_violation'; END IF;
  PERFORM set_config('erp.vendor_return', p_return::text, true);
  FOREACH pid IN ARRAY p_pieces LOOP
    PERFORM 1 FROM erp.stock_piece WHERE id = pid FOR UPDATE;
    SELECT * INTO b FROM erp.stock_balance WHERE piece_id = pid AND location = 'rejected';
    n := n + 1;
    INSERT INTO erp.vendor_return_line (return_id, line_no, piece_id, grn_id, pieces, weight_kg)
    SELECT p_return, n, pid, gl.grn_id, coalesce(b.pieces, 0), coalesce(b.weight_kg, 0)
      FROM erp.stock_piece sp JOIN erp.grn_line gl ON gl.id = sp.grn_line_id WHERE sp.id = pid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bar % did not come on a GRN: only bars received from a vendor go back (Q10)', (SELECT number FROM erp.stock_piece WHERE id = pid) USING ERRCODE = 'restrict_violation';
    END IF;
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, vendor_return_id, recorded_by)
    VALUES (pid, 'return', r.return_date, -b.pieces, -b.weight_kg, 'rejected', b.rack_id, p_return, p_user);
  END LOOP;
  PERFORM set_config('erp.vendor_return', '', true);
END $$;

-- -----------------------------------------------------------------------------
-- 5. Heat number and MTC (Q07, O08)
-- -----------------------------------------------------------------------------
-- The mill test certificate of one heat, kept in the database (PDF/JPG/PNG, at most 10 MB, its type read from its
-- first bytes). Linked to the bars of that heat; it can be printed with the sales invoice later (the link is kept).
CREATE TABLE mtc_document (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id    smallint NOT NULL REFERENCES company,
  heat_no       text NOT NULL CONSTRAINT mtc_document_heat_check CHECK (btrim(heat_no) <> '' AND length(heat_no) <= 40),
  heat_key      text GENERATED ALWAYS AS (erp.heat_key(heat_no)) STORED,
  file_name     text NOT NULL CONSTRAINT mtc_document_name_check CHECK (btrim(file_name) <> '' AND length(file_name) <= 255),
  content_type  text NOT NULL CONSTRAINT mtc_document_type_check CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  content       bytea NOT NULL,
  size_bytes    integer GENERATED ALWAYS AS (octet_length(content)) STORED,
  note          text CONSTRAINT mtc_document_note_length CHECK (length(note) <= 300),
  uploaded_by   bigint NOT NULL REFERENCES app_user,
  uploaded_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mtc_document_size CHECK (octet_length(content) BETWEEN 1 AND 10485760),
  CONSTRAINT mtc_document_content CHECK (
       (content_type = 'application/pdf' AND substring(content FROM 1 FOR 5) = '\x255044462d'::bytea)
    OR (content_type = 'image/png'       AND substring(content FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea)
    OR (content_type = 'image/jpeg'      AND substring(content FROM 1 FOR 3) = '\xffd8ff'::bytea))
);
CREATE INDEX mtc_document_heat_ix ON mtc_document (heat_key);

CREATE TABLE mtc_link (
  mtc_id     bigint NOT NULL REFERENCES mtc_document,
  piece_id   bigint NOT NULL REFERENCES stock_piece,
  linked_by  bigint NOT NULL REFERENCES app_user,
  linked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mtc_id, piece_id)
);
CREATE INDEX mtc_link_piece_ix ON mtc_link (piece_id);

CREATE FUNCTION mtc_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'An MTC and its links are kept: they are never changed or deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('mtc.attach', 'attach an MTC');
  IF TG_TABLE_NAME = 'mtc_link' THEN
    IF NOT erp.po_marked('mtc_attach', NEW.mtc_id) THEN
      RAISE EXCEPTION 'Bars are linked to an MTC only by attaching it' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.stock_piece sp JOIN erp.mtc_document d ON d.id = NEW.mtc_id WHERE sp.id = NEW.piece_id AND erp.heat_key(sp.heat_no) = d.heat_key) THEN
      RAISE EXCEPTION 'Bar % is not of heat % (Q07)', (SELECT number FROM erp.stock_piece WHERE id = NEW.piece_id), (SELECT heat_no FROM erp.mtc_document WHERE id = NEW.mtc_id)
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mtc_document_guard BEFORE INSERT OR UPDATE OR DELETE ON mtc_document FOR EACH ROW EXECUTE FUNCTION mtc_guard();
CREATE TRIGGER mtc_link_guard BEFORE INSERT OR UPDATE OR DELETE ON mtc_link FOR EACH ROW EXECUTE FUNCTION mtc_guard();

-- Links an MTC to bars of its heat. A bar without a heat number takes this heat (N08: heat and MTC may be added
-- after posting); a bar of another heat is refused. Each linked bar is no longer "MTC pending" (O08).
CREATE FUNCTION mtc_attach(p_mtc bigint, p_pieces bigint[], p_user bigint) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE d erp.mtc_document; pid bigint; sp erp.stock_piece; n integer := 0;
BEGIN
  SELECT * INTO d FROM erp.mtc_document WHERE id = p_mtc;
  PERFORM set_config('erp.mtc_attach', p_mtc::text, true);
  FOREACH pid IN ARRAY coalesce(p_pieces, '{}') LOOP
    SELECT * INTO sp FROM erp.stock_piece WHERE id = pid FOR UPDATE;
    IF sp.id IS NULL THEN RAISE EXCEPTION 'No such bar' USING ERRCODE = 'no_data_found'; END IF;
    IF sp.heat_no IS NOT NULL AND erp.heat_key(sp.heat_no) <> d.heat_key THEN
      RAISE EXCEPTION 'Bar % is of heat %, not %: an MTC is linked only to the bars of its own heat (Q07)', sp.number, sp.heat_no, d.heat_no USING ERRCODE = 'restrict_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM erp.mtc_link WHERE mtc_id = p_mtc AND piece_id = pid) THEN CONTINUE; END IF;
    UPDATE erp.stock_piece SET heat_no = coalesce(heat_no, d.heat_no), mtc_pending = false, mtc_ref = left('MTC ' || d.heat_no || ' — ' || d.file_name, 80) WHERE id = pid;
    INSERT INTO erp.mtc_link (mtc_id, piece_id, linked_by) VALUES (p_mtc, pid, p_user);
    n := n + 1;
  END LOOP;
  PERFORM set_config('erp.mtc_attach', '', true);
  RETURN n;
END $$;

-- -----------------------------------------------------------------------------
-- 6. GRN reversal (N08)
-- -----------------------------------------------------------------------------
-- Anyone who records GRNs may ask for a reversal, with the reason; an Owner (purchase.grn.reverse) reverses it, on the
-- version seen, or refuses it with a note. The reversal is its own permanent document; the GRN becomes "Reversed"
-- and its challan can be entered again.
ALTER TABLE grn DROP CONSTRAINT grn_status_check;
ALTER TABLE grn ADD CONSTRAINT grn_status_check CHECK (status IN ('draft', 'waiting', 'posted', 'cancelled', 'reversed'));
ALTER TABLE grn DROP CONSTRAINT grn_numbered;
ALTER TABLE grn ADD CONSTRAINT grn_numbered CHECK ((status IN ('posted', 'reversed')) = (number IS NOT NULL) AND (number IS NULL) = (document_number_id IS NULL)
                                                   AND (number IS NULL) = (posted_at IS NULL) AND (posted_at IS NULL) = (posted_by IS NULL));
DROP INDEX grn_challan_fy_uq;
-- N02 with N08: a reversed GRN frees its challan, so the goods can be entered again correctly.
CREATE UNIQUE INDEX grn_challan_fy_uq ON grn (vendor_id, challan_fy, challan_key) WHERE status NOT IN ('cancelled', 'reversed');

CREATE TABLE grn_reversal (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  grn_id              bigint NOT NULL REFERENCES grn,
  status              text NOT NULL DEFAULT 'requested' CONSTRAINT grn_reversal_status_check CHECK (status IN ('requested', 'posted', 'refused')),
  reason              text NOT NULL CONSTRAINT grn_reversal_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  requested_by        bigint NOT NULL REFERENCES app_user,
  requested_at        timestamptz NOT NULL DEFAULT now(),
  number              text CONSTRAINT grn_reversal_number_key UNIQUE,            -- GRR/26-27/0001, when reversed
  document_number_id  bigint REFERENCES document_number,
  reversal_date       date,
  decided_by          bigint REFERENCES app_user,
  decided_at          timestamptz,
  decision_note       text CONSTRAINT grn_reversal_note_length CHECK (length(decision_note) <= 300),
  approved_version    text,
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT grn_reversal_numbered CHECK ((status = 'posted') = (number IS NOT NULL) AND (number IS NULL) = (document_number_id IS NULL)
                                          AND (number IS NULL) = (reversal_date IS NULL) AND (status = 'posted') = (approved_version IS NOT NULL)),
  CONSTRAINT grn_reversal_decided CHECK ((status = 'requested') = (decided_by IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  CONSTRAINT grn_reversal_refused_note CHECK (status <> 'refused' OR btrim(coalesce(decision_note, '')) <> '')
);
CREATE UNIQUE INDEX grn_reversal_open_uq ON grn_reversal (grn_id) WHERE status IN ('requested', 'posted');
ALTER TABLE stock_movement ADD CONSTRAINT stock_movement_reversal_fk FOREIGN KEY (grn_reversal_id) REFERENCES grn_reversal;

-- What stops a GRN from being reversed (N08): a bar of it gone out of stock (returned, sold, cut, transferred, on a
-- challan), or an order it received against whose balance has been closed since.
CREATE FUNCTION grn_reversal_problems(p_grn bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE out text[] := '{}'; r record; st text;
BEGIN
  SELECT status INTO st FROM erp.grn WHERE id = p_grn;
  IF st IS DISTINCT FROM 'posted' THEN RETURN ARRAY['Only a posted GRN is reversed.']; END IF;
  FOR r IN SELECT sp.number, string_agg(DISTINCT CASE m.kind WHEN 'return' THEN 'returned to the vendor on ' || coalesce(vr.number, 'a return challan')
                                                             WHEN 'sale' THEN 'sold' WHEN 'cut' THEN 'cut' WHEN 'transfer' THEN 'transferred' ELSE 'put on a challan' END, ', ') AS what
             FROM erp.stock_movement m JOIN erp.stock_piece sp ON sp.id = m.piece_id JOIN erp.grn_line gl ON gl.id = sp.grn_line_id
             LEFT JOIN erp.vendor_return vr ON vr.id = m.vendor_return_id
            WHERE gl.grn_id = p_grn AND m.kind NOT IN ('receipt', 'qc')
            GROUP BY sp.number ORDER BY sp.number LOOP
    out := out || format('Bar %s was %s: the GRN cannot be reversed (N08).', r.number, r.what);
  END LOOP;
  FOR r IN SELECT DISTINCT coalesce(o.number, o.draft_number, 'draft order') AS po, pol.line_no, o.status, pol.closed_at IS NOT NULL AS closed
             FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id JOIN erp.purchase_order o ON o.id = pol.po_id
            WHERE gl.grn_id = p_grn AND (pol.closed_at IS NOT NULL OR o.status IN ('closed', 'short_closed', 'cancelled')) ORDER BY 1, 2 LOOP
    out := out || CASE WHEN r.closed THEN format('Order %s line %s: its balance was closed after this GRN, so the goods could not be received again (O12, N08).', r.po, r.line_no)
                       ELSE format('Order %s is %s: the goods could not be received again (N08).', r.po, replace(r.status, '_', '-')) END;
  END LOOP;
  RETURN out;
END $$;

CREATE FUNCTION grn_reversal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id();
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A GRN reversal is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('grn.reversal.request', 'ask for a GRN to be reversed');
    IF NEW.status <> 'requested' OR NEW.number IS NOT NULL OR NEW.decided_by IS NOT NULL THEN
      RAISE EXCEPTION 'A reversal starts as a request; an Owner reverses it (N08)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF a IS NOT NULL AND NEW.requested_by IS DISTINCT FROM a THEN
      RAISE EXCEPTION 'A reversal is asked for under the name of the person asking' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (SELECT status FROM erp.grn WHERE id = NEW.grn_id) IS DISTINCT FROM 'posted' THEN
      RAISE EXCEPTION 'Only a posted GRN is reversed; a draft is cancelled (N08)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'requested' OR NEW.status = 'requested'
     OR (NEW.grn_id, NEW.company_id, NEW.reason, NEW.requested_by, NEW.requested_at) IS DISTINCT FROM (OLD.grn_id, OLD.company_id, OLD.reason, OLD.requested_by, OLD.requested_at) THEN
    RAISE EXCEPTION 'A GRN reversal is decided once: reversed or refused (N08)' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('purchase.grn.reverse', 'reverse a GRN');
  IF a IS NOT NULL AND NEW.decided_by IS DISTINCT FROM a THEN
    RAISE EXCEPTION 'The decision is recorded under the name of the Owner deciding' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'posted' AND NOT erp.po_marked('grn_reverse', OLD.id) THEN
    RAISE EXCEPTION 'A GRN is reversed only by reversing it' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER grn_reversal_guard BEFORE INSERT OR UPDATE OR DELETE ON grn_reversal FOR EACH ROW EXECUTE FUNCTION grn_reversal_guard();

-- Reverses: every bar of the GRN leaves stock from where it is now (one movement each), the order lines' received
-- quantities go back by what each bar still counted (a rejected bar no longer counts, N06), the orders take the
-- receipt status that follows, and the GRN becomes Reversed. Called after the server has set the reversal posted
-- (number, Owner, version) under the 'grn_reverse' mark.
CREATE FUNCTION grn_reverse_write(p_rev bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r erp.grn_reversal; problems text[]; b record; q numeric; pol bigint;
BEGIN
  SELECT * INTO r FROM erp.grn_reversal WHERE id = p_rev;
  IF NOT erp.po_marked('grn_reverse', p_rev) OR r.status <> 'posted' THEN
    RAISE EXCEPTION 'A GRN is reversed only by reversing it' USING ERRCODE = 'restrict_violation';
  END IF;
  problems := erp.grn_reversal_problems(r.grn_id);
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'The GRN cannot be reversed: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation';
  END IF;
  FOR b IN SELECT bal.*, sp.grn_line_id FROM erp.stock_balance bal JOIN erp.stock_piece sp ON sp.id = bal.piece_id JOIN erp.grn_line gl ON gl.id = sp.grn_line_id
            WHERE gl.grn_id = r.grn_id ORDER BY sp.id, bal.location LOOP
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, grn_reversal_id, recorded_by)
    VALUES (b.piece_id, 'reversal', r.reversal_date, -b.pieces, -b.weight_kg, b.location, b.rack_id, p_rev, p_user);
    IF b.location <> 'rejected' THEN
      q := erp.piece_order_qty(b.piece_id);
      SELECT gl.po_line_id INTO pol FROM erp.grn_line gl WHERE gl.id = b.grn_line_id;
      PERFORM erp.po_line_receive(pol, -q);
    END IF;
  END LOOP;
  PERFORM set_config('erp.grn_reversed', r.grn_id::text, true);
  UPDATE erp.grn SET status = 'reversed', status_reason = left(format('Reversed by %s: %s', r.number, r.reason), 300) WHERE id = r.grn_id;
  PERFORM set_config('erp.grn_reversed', '', true);
END $$;

-- -----------------------------------------------------------------------------
-- 7. P13: the stock the reorder proposal reads — Main stock and QC hold, in the reorder level's own unit
-- -----------------------------------------------------------------------------
-- mm for bars, pipes and blocks (pieces × length), pieces for rings and circles, kg for plates (owner, 28 Oct 2026).
-- Owner, 17 Nov 2026: bars on QC hold count (most come back after the check); Rejected and Samples never count.
-- The held part is also given on its own (reorder_held), so the list shows it as its own column.
CREATE FUNCTION reorder_stock_in(p_product bigint, p_locations text[]) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE p.reorder_basis WHEN 'mm' THEN coalesce(sum(b.pieces * sp.length_mm), 0)
                              WHEN 'pcs' THEN coalesce(sum(b.pieces), 0)::numeric
                              ELSE coalesce(sum(b.weight_kg), 0) END
    FROM erp.product p
    LEFT JOIN erp.stock_piece sp ON sp.product_id = p.id
    LEFT JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = ANY (p_locations)
   WHERE p.id = p_product
   GROUP BY p.reorder_basis
$$;
CREATE FUNCTION reorder_stock(p_product bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT erp.reorder_stock_in(p_product, ARRAY['main', 'qc_hold'])
$$;
CREATE FUNCTION reorder_held(p_product bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT erp.reorder_stock_in(p_product, ARRAY['qc_hold'])
$$;

-- -----------------------------------------------------------------------------
-- 8. Earlier functions that learn the new steps (020's text, with the change marked 3b2)
-- -----------------------------------------------------------------------------
-- N02 with N08: a reversed GRN no longer holds its challan.
CREATE OR REPLACE FUNCTION grn_problems(p_grn bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE
  g erp.grn; l record; out text[] := '{}'; s erp.shape; earlier text; o record; n integer;
BEGIN
  SELECT * INTO g FROM erp.grn WHERE id = p_grn;
  IF g.id IS NULL THEN RETURN ARRAY['No such GRN.']; END IF;
  IF EXISTS (SELECT 1 FROM erp.grn x WHERE x.vendor_id = g.vendor_id AND x.challan_fy = g.challan_fy AND x.challan_key = g.challan_key
              AND x.id <> g.id AND x.status NOT IN ('cancelled', 'reversed')) THEN
    out := out || format('Challan %s of this vendor is already on another GRN in %s (N02).', g.challan_no, g.challan_fy);
  END IF;
  IF g.without_po AND g.no_po_approved_at IS NULL THEN
    out := out || 'Receiving without a purchase order needs an Owner''s approval first (N03).'::text;
  ELSIF g.without_po AND g.no_po_approved_version IS DISTINCT FROM erp.grn_content_version(p_grn) THEN
    out := out || 'The GRN was changed after the Owner approved receiving without an order: the Owner approves it again (N03).'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.grn_line WHERE grn_id = p_grn) THEN out := out || 'Add at least one line.'::text; END IF;
  FOR l IN SELECT x.*, erp.product_label(x.product_id) AS label, pr.shape_code, pr.is_active AS product_active,
                  pol.rate AS po_rate, pol.quantity AS ordered, po.status AS po_status, po.number AS po_number, po.vendor_id AS po_vendor,
                  pol.closed_at IS NOT NULL AS po_closed, pol.line_no AS po_line_no, pol.product_id AS po_product, pol.unit AS po_unit,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id) AS rows_,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND rack_id IS NULL) AS no_rack,
                  (SELECT count(*) FROM erp.grn_piece gp JOIN erp.rack r ON r.id = gp.rack_id WHERE gp.grn_line_id = x.id AND NOT r.is_active) AS old_rack,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND weighed_kg IS NULL) AS not_weighed,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND length_mm IS NULL) AS no_length,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND width_mm IS NULL) AS no_width,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND (length_mm IS NOT NULL OR width_mm IS NOT NULL)) AS sized,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND pieces > 1) AS bundles
             FROM erp.grn_line x JOIN erp.product pr ON pr.id = x.product_id
             LEFT JOIN erp.purchase_order_line pol ON pol.id = x.po_line_id LEFT JOIN erp.purchase_order po ON po.id = pol.po_id
            WHERE x.grn_id = p_grn ORDER BY x.line_no LOOP
    SELECT * INTO s FROM erp.shape WHERE code = l.shape_code;
    IF NOT l.product_active THEN out := out || format('Line %s (%s): the product is deactivated (P12).', l.line_no, l.label); END IF;
    IF l.po_line_id IS NULL AND NOT g.without_po THEN out := out || format('Line %s (%s): choose the order line it comes from.', l.line_no, l.label); END IF;
    IF l.po_line_id IS NOT NULL THEN
      IF l.po_vendor <> g.vendor_id THEN out := out || format('Line %s (%s): order %s is another vendor''s (N01).', l.line_no, l.label, coalesce(l.po_number, 'draft')); END IF;
      -- Q03 / N01: the order line still asks for this product in this unit (it may have been changed since).
      IF l.po_product <> l.product_id OR l.po_unit <> l.unit THEN
        out := out || format('Line %s (%s): Order line changed after this GRN was made — refresh the GRN.', l.line_no, l.label);
      END IF;
      IF l.po_closed THEN
        out := out || format('Line %s (%s): the balance of order %s line %s was closed (O12): nothing more is received against it.', l.line_no, l.label, coalesce(l.po_number, 'draft'), l.po_line_no);
      END IF;
      IF l.po_status NOT IN ('draft', 'confirmed', 'sent', 'partially_received', 'received') THEN
        out := out || format('Line %s (%s): order %s is %s: nothing more is received against it.', l.line_no, l.label, coalesce(l.po_number, 'draft'), replace(l.po_status, '_', '-'));
      END IF;
    END IF;
    IF l.rows_ = 0 THEN out := out || format('Line %s (%s): add the bars received.', l.line_no, l.label); END IF;
    IF l.no_rack > 0 THEN out := out || format('Line %s (%s): choose the rack of every piece (Q11).', l.line_no, l.label); END IF;
    IF l.old_rack > 0 THEN out := out || format('Line %s (%s): a rack chosen is deactivated: choose another (Q11).', l.line_no, l.label); END IF;
    IF l.bundles > 0 AND NOT l.bundle THEN out := out || format('Line %s (%s): several pieces under one number is a bundle: tick Bundle (Q01).', l.line_no, l.label); END IF;
    IF s.per = 'length' AND l.no_length > 0 THEN out := out || format('Line %s (%s): enter the measured length of every bar (Q03).', l.line_no, l.label); END IF;
    IF l.shape_code = 'PLATE' AND (l.no_length > 0 OR l.no_width > 0) THEN out := out || format('Line %s (%s): enter the width and length of every plate.', l.line_no, l.label); END IF;
    IF s.per = 'piece' AND l.shape_code <> 'PLATE' AND l.sized > 0 THEN out := out || format('Line %s (%s): a %s has a fixed size: no length or width per piece.', l.line_no, l.label, lower(s.name)); END IF;
    IF l.split_mode = 'weighed' AND l.not_weighed > 0 THEN out := out || format('Line %s (%s): weighed piece by piece — enter every piece''s weight (Q04).', l.line_no, l.label); END IF;
    IF l.split_mode = 'length' AND l.actual_weight_kg IS NULL THEN out := out || format('Line %s (%s): enter the actual weight weighed here (Q03).', l.line_no, l.label); END IF;
    IF g.without_po AND (l.rate IS NULL OR l.rate_basis IS NULL) THEN out := out || format('Line %s (%s): without an order, enter the rate and its basis (N09).', l.line_no, l.label); END IF;
    IF l.po_line_id IS NOT NULL AND l.rate IS DISTINCT FROM l.po_rate AND l.rate IS NOT NULL AND btrim(coalesce(l.rate_reason, '')) = '' THEN
      out := out || format('Line %s (%s): the rate differs from the order''s — give the reason (N09).', l.line_no, l.label);
    END IF;
  END LOOP;
  -- O14, N05: above the Owner-only limit nobody accepts the extra.
  FOR o IN SELECT * FROM erp.grn_over_receipt(p_grn) WHERE over_pct > 0 LOOP
    IF o.owner_pct IS NOT NULL AND o.over_pct > o.owner_pct THEN
      out := out || format('%s: %s%% more than ordered is above the limit of %s%% — it cannot be accepted (O14).', o.label, trim_scale(round(o.over_pct, 2)), trim_scale(o.owner_pct));
    END IF;
  END LOOP;
  RETURN out;
END $$;

-- N08: a posted GRN becomes Reversed only by its reversal.
CREATE OR REPLACE FUNCTION grn_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE needs record; problems text[]; a bigint := erp.actor_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.receive', 'record goods received');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL OR NEW.weight_approval <> 'not_needed' OR NEW.over_approval <> 'not_needed' OR NEW.no_po_approved_by IS NOT NULL THEN
      RAISE EXCEPTION 'A GRN starts as a draft; it gets its number when it is posted (N01)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- N08 (3b2): a posted GRN becomes Reversed only inside its own reversal, approved by an Owner (status and reason only).
  IF OLD.status = 'posted' AND NEW.status = 'reversed' THEN
    IF NOT erp.po_marked('grn_reversed', OLD.id)
       OR (to_jsonb(NEW) - 'status' - 'status_reason' - 'row_version' - 'challan_key' - 'challan_fy')
          IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'status_reason' - 'row_version' - 'challan_key' - 'challan_fy') THEN
      RAISE EXCEPTION 'A posted GRN is reversed only by its reversal, approved by an Owner (N08)' USING ERRCODE = 'restrict_violation';
    END IF;
    PERFORM erp.require_actor('purchase.grn.reverse', 'reverse a GRN');
    RETURN NEW;
  END IF;
  PERFORM erp.require_actor('purchase.receive', 'change a GRN');
  -- N04: inside its own posting transaction, a posted GRN records what happened to its draft orders (po_note) — nothing else.
  -- (challan_key and challan_fy are generated: a BEFORE trigger sees them empty in NEW, so they are left out.)
  IF OLD.status = 'posted' AND erp.po_marked('grn_post', OLD.id)
     AND (to_jsonb(NEW) - 'po_note' - 'row_version' - 'challan_key' - 'challan_fy') = (to_jsonb(OLD) - 'po_note' - 'row_version' - 'challan_key' - 'challan_fy') THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('posted', 'cancelled', 'reversed')
     AND (to_jsonb(NEW) - 'row_version' - 'challan_key' - 'challan_fy') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version' - 'challan_key' - 'challan_fy') THEN
    RAISE EXCEPTION 'A % GRN never changes (corrections by a reversal, N08)', OLD.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.company_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'A GRN''s maker never changes' USING ERRCODE = 'restrict_violation';
  END IF;
  -- N03: an Owner approves receiving without an order (purchase.order.approve; a Purchase-head role comes later).
  -- Codex P1: the approval covers exactly the content reviewed (its version); a change clears it (anyone who may change
  -- the GRN), and a stale approval is refused at posting (grn_problems).
  IF NEW.no_po_approved_at IS NOT NULL AND (NEW.no_po_approved_at IS DISTINCT FROM OLD.no_po_approved_at OR NEW.no_po_approved_version IS DISTINCT FROM OLD.no_po_approved_version) THEN
    PERFORM erp.require_actor('purchase.order.approve', 'approve receiving without a purchase order');
    IF NEW.no_po_approved_by IS DISTINCT FROM a AND a IS NOT NULL THEN
      RAISE EXCEPTION 'The approval is recorded under the name of the person approving' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.no_po_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id) THEN
      RAISE EXCEPTION 'The approval must be given on the GRN as it is now: open it again, review it, then approve (N03)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- Q05 (owner, 13 Nov 2026): a weight difference is covered by someone allowed at its level, with a reason and the
  -- weighbridge photo — up to the upper limit Stores, Owners, Accounts head; above it an Owner.
  IF NEW.weight_approval = 'approved' AND (OLD.weight_approval <> 'approved' OR NEW.weight_level IS DISTINCT FROM OLD.weight_level) THEN
    PERFORM erp.require_actor(CASE NEW.weight_level WHEN 'limit' THEN 'grn.weight.review' ELSE 'grn.weight.post_with_difference' END,
                              'accept a weight difference');
    IF a IS NOT NULL AND (NEW.weight_approved_by IS DISTINCT FROM a OR NOT erp.may_cover_weight(a, NEW.weight_level)) THEN
      RAISE EXCEPTION 'A weight above the upper limit is approved only by an Owner (Q05)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.grn_document WHERE grn_id = OLD.id) THEN
      RAISE EXCEPTION 'Attach the weighbridge photo first (Q05)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.weight_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id) THEN
      RAISE EXCEPTION 'The weight is approved on the GRN as it is now: open it again, review it, then approve (Q05)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- Q05: the decision above the upper limit (Accepted / Claim from vendor) is an Owner's.
  IF NEW.weight_decision IS NOT NULL AND (NEW.weight_decision, NEW.weight_decision_note) IS DISTINCT FROM (OLD.weight_decision, OLD.weight_decision_note) THEN
    PERFORM erp.require_actor('grn.weight.review', 'decide on a weight difference');
  END IF;
  -- O14: the over-receipt accepted by someone allowed at its level.
  IF NEW.over_approval = 'approved' AND OLD.over_approval <> 'approved' AND a IS NOT NULL THEN
    PERFORM erp.require_actor('purchase.receive', 'accept goods received above the order');
    SELECT * INTO needs FROM erp.grn_needs(OLD.id);
    IF NOT erp.may_accept_over(a, needs.over) OR NEW.over_approved_by IS DISTINCT FROM a THEN
      RAISE EXCEPTION '%', CASE needs.over WHEN 'owner' THEN 'More than the first over-receipt limit is accepted only by an Owner (O14)'
                                           ELSE 'An over-receipt is accepted by Purchase or an Owner (O14)' END USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.over_approval = 'approved' AND OLD.over_approval <> 'approved' AND NEW.over_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id) THEN
    RAISE EXCEPTION 'The extra is accepted on the GRN as it is now: open it again, review it, then accept (O14)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.weight_approval IS DISTINCT FROM OLD.weight_approval AND NEW.weight_approval <> 'approved' THEN
    PERFORM erp.require_actor('purchase.receive', 'post a GRN');
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('waiting', 'posted', 'cancelled')) OR (OLD.status = 'waiting' AND NEW.status IN ('posted', 'draft', 'cancelled'))) THEN
      RAISE EXCEPTION 'A % GRN cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'posted' THEN
      IF NOT erp.po_marked('grn_post', OLD.id) THEN
        RAISE EXCEPTION 'A GRN is posted only by posting it' USING ERRCODE = 'restrict_violation';
      END IF;
      problems := erp.grn_problems(OLD.id);
      IF cardinality(problems) > 0 THEN
        RAISE EXCEPTION 'The GRN cannot be posted yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation';
      END IF;
      SELECT * INTO needs FROM erp.grn_needs(OLD.id);
      -- An approval counts only for the level it was given at (Codex P1): recalculated now, at posting.
      IF needs.weight IS NOT NULL AND (NEW.weight_approval <> 'approved' OR erp.weight_level_rank(NEW.weight_level) < erp.weight_level_rank(needs.weight)
                                       OR NOT erp.may_cover_weight(NEW.weight_approved_by, needs.weight)) THEN
        RAISE EXCEPTION '%', CASE needs.weight WHEN 'limit' THEN 'The weight difference is above the upper limit: an Owner approves it before posting (Q05)'
                                                ELSE 'The weight difference is above the tolerance: post it with a reason and the weighbridge photo (Q05)' END
          USING ERRCODE = 'restrict_violation';
      END IF;
      IF needs.over IS NOT NULL AND NEW.over_approval <> 'approved' THEN
        RAISE EXCEPTION 'More than ordered was received: it waits to be accepted (O14)' USING ERRCODE = 'restrict_violation';
      END IF;
      -- O14: the acceptance must still cover the level now (another receipt may have raised it since).
      IF needs.over IS NOT NULL AND NOT erp.may_accept_over(NEW.over_approved_by, needs.over) THEN
        RAISE EXCEPTION 'The over-receipt is now above the limit its acceptance covered: only an Owner accepts it (O14)' USING ERRCODE = 'restrict_violation';
      END IF;
      -- Codex P1 (15 Nov 2026): an approval counts only for the content it was given on.
      IF (NEW.weight_approval = 'approved' AND NEW.weight_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id))
         OR (NEW.over_approval = 'approved' AND NEW.over_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id)) THEN
        RAISE EXCEPTION 'The GRN was changed after its approval: it is approved again on what it says now' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
  END IF;
  -- What the GRN says changes only while it is a draft (the lines too: grn_line_guard).
  IF (NEW.vendor_id, NEW.challan_no, NEW.challan_date, NEW.without_po, NEW.no_po_reason, NEW.note)
     IS DISTINCT FROM (OLD.vendor_id, OLD.challan_no, OLD.challan_date, OLD.without_po, OLD.no_po_reason, OLD.note) THEN
    PERFORM erp.require_actor('purchase.receive', 'change a GRN');
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'A GRN waiting for approval is changed only after it is taken back to draft' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Q07, O08: attaching an MTC clears "MTC pending" (and may give a heat number).
CREATE OR REPLACE FUNCTION stock_piece_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT ((NEW.source = 'grn' AND erp.po_marked('grn_post', (SELECT grn_id FROM erp.grn_line WHERE id = NEW.grn_line_id)))
         OR (NEW.source = 'opening' AND erp.po_marked('opening_approve', (SELECT batch_id FROM erp.opening_stock_line WHERE id = NEW.opening_line_id)))) THEN
      RAISE EXCEPTION 'Stock pieces come only from a posted GRN or approved opening stock' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- N04: a piece received at "rate pending" gets its rate and value once, when its order is confirmed; N11: an opening
  -- piece when the batch's value is approved.
  IF OLD.value IS NULL AND (erp.po_marked('rate_fill', (SELECT grn_id FROM erp.grn_line WHERE id = OLD.grn_line_id))
                            OR erp.po_marked('opening_value', (SELECT batch_id FROM erp.opening_stock_line WHERE id = OLD.opening_line_id)))
     AND (to_jsonb(NEW) - 'rate' - 'rate_basis' - 'value' - 'row_version') = (to_jsonb(OLD) - 'rate' - 'rate_basis' - 'value' - 'row_version') THEN
    RETURN NEW;
  END IF;
  -- Q07, O08 (3b2): attaching the MTC of a heat clears "MTC pending" on the pieces of that heat, and may give a piece
  -- without a heat number that heat (N08: heat and MTC may be added after posting). Nothing else changes.
  IF coalesce(current_setting('erp.mtc_attach', true), '') <> ''
     AND (to_jsonb(NEW) - 'mtc_pending' - 'mtc_ref' - 'heat_no' - 'row_version') = (to_jsonb(OLD) - 'mtc_pending' - 'mtc_ref' - 'heat_no' - 'row_version')
     AND NOT NEW.mtc_pending AND (OLD.heat_no IS NULL OR erp.heat_key(OLD.heat_no) = erp.heat_key(NEW.heat_no))
     AND EXISTS (SELECT 1 FROM erp.mtc_document d WHERE d.id = nullif(current_setting('erp.mtc_attach', true), '')::bigint AND d.heat_key = erp.heat_key(NEW.heat_no)) THEN
    PERFORM erp.require_actor('mtc.attach', 'attach an MTC');
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A stock piece''s record never changes: its movements say where it is and how much is left' USING ERRCODE = 'restrict_violation';
END $$;

-- N06, N08: rejections, releases and reversals give the order its receipt status.
CREATE OR REPLACE FUNCTION purchase_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prob text;
  problems text[];
  t record;
  lim numeric;
  ours char(2);
  theirs char(2);
  approving boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.order.create', 'make a purchase order');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL OR NEW.approval <> 'not_needed' OR NEW.revision <> 0 OR NEW.draft_number IS NOT NULL THEN
      RAISE EXCEPTION 'A purchase order starts as a draft; it gets its number when it is confirmed (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    -- 3b1 (O09): a GRN sets the receipt status of the orders it receives against, whoever posts it (Stores too).
    IF erp.grn_posting() AND NEW.status IN ('partially_received', 'received')
       AND (to_jsonb(NEW) - 'status' - 'row_version') = (to_jsonb(OLD) - 'status' - 'row_version')
       AND OLD.status IN ('confirmed', 'sent', 'partially_received') THEN
      RETURN NEW;
    END IF;
    -- 3b2 (N06, N08): a QC rejection (or its release) and a GRN reversal change the received quantities; the order then
    -- takes the receipt status those quantities give (back to Partially received, Sent or Confirmed) — nothing else.
    IF erp.grn_posting() AND OLD.status IN ('confirmed', 'sent', 'partially_received', 'received') AND NEW.status = erp.po_receipt_status(OLD.id)
       AND (to_jsonb(NEW) - 'status' - 'row_version') = (to_jsonb(OLD) - 'status' - 'row_version') THEN
      RETURN NEW;
    END IF;
    -- Closing the last open line's balance makes a partly received order Received (owner, 13 Nov 2026).
    IF erp.po_marked('po_line_close', OLD.id) AND OLD.status = 'partially_received' AND NEW.status = 'received'
       AND (to_jsonb(NEW) - 'status' - 'row_version') = (to_jsonb(OLD) - 'status' - 'row_version') THEN
      PERFORM erp.require_actor('purchase.order.create', 'close the balance of an order line');
      RETURN NEW;
    END IF;
    approving := OLD.approval = 'pending' AND NEW.approval = 'approved' AND NEW.revision = OLD.revision AND NEW.status = OLD.status;
    IF approving THEN
      PERFORM erp.require_actor('purchase.order.approve', 'approve a purchase order above the value limit');
      IF (to_jsonb(NEW) - 'approval' - 'approved_by' - 'approved_at' - 'approval_note' - 'row_version')
         IS DISTINCT FROM (to_jsonb(OLD) - 'approval' - 'approved_by' - 'approved_at' - 'approval_note' - 'row_version') THEN
        RAISE EXCEPTION 'An approval changes nothing else on the order' USING ERRCODE = 'restrict_violation';
      END IF;
    ELSE
      -- 3b1 (N04): posting a GRN against a draft order confirms it, whoever posts it; the GRN's own approvals apply.
      IF NOT erp.po_marked('grn_confirm', OLD.id) THEN
        PERFORM erp.require_actor('purchase.order.create', 'change a purchase order');
      END IF;
      -- 2r1 (owner, 12 Nov 2026): an Owner who confirms or revises an order above the limit approves it in the
      -- same step; nobody else does (O04).
      IF NEW.approval = 'approved' AND OLD.approval <> 'approved' AND NOT erp.po_owner_confirms(NEW, OLD) THEN
        RAISE EXCEPTION 'Only an Owner''s approval of a pending order makes it approved (O04)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    IF OLD.status IN ('cancelled', 'short_closed', 'closed') AND (to_jsonb(NEW) - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version') THEN
      RAISE EXCEPTION 'A % order never changes', replace(OLD.status, '_', '-') USING ERRCODE = 'restrict_violation';
    END IF;
    -- O11 (Codex P1, 24 Nov 2026): a posted, non-reversed GRN blocks cancelling, even when QC rejected every bar and the
    -- net received quantity is back to 0 — replacements are still owed against this order.
    IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND EXISTS (SELECT 1 FROM erp.purchase_order_line l WHERE l.po_id = OLD.id AND (l.received_qty > 0 OR erp.po_line_has_receipts(l.id))) THEN
      RAISE EXCEPTION 'A GRN has been posted against this order: it cannot be cancelled. If the vendor will not send the rest, close the order instead (O11)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.company_id, NEW.created_by, NEW.created_at, NEW.repeat_of) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at, OLD.repeat_of)
       OR (OLD.number IS NOT NULL AND (NEW.number, NEW.document_number_id, NEW.po_date, NEW.confirmed_by, NEW.confirmed_at)
                                      IS DISTINCT FROM (OLD.number, OLD.document_number_id, OLD.po_date, OLD.confirmed_by, OLD.confirmed_at)) THEN
      RAISE EXCEPTION 'A purchase order''s number, date and maker never change (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- 2r1: a draft already sent to its vendor keeps that vendor (its DPO reference went to them).
    IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id AND OLD.status = 'draft' AND OLD.draft_number IS NOT NULL THEN
      RAISE EXCEPTION 'This draft (%) was already sent to its vendor: the vendor cannot be changed — cancel it and raise a new order', OLD.draft_number
        USING ERRCODE = 'restrict_violation';
    END IF;
    -- 2r1: the draft reference is given once, at the first draft send, and never changes or goes.
    IF (NEW.draft_number, NEW.draft_document_number_id) IS DISTINCT FROM (OLD.draft_number, OLD.draft_document_number_id)
       AND (OLD.draft_number IS NOT NULL OR OLD.status <> 'draft' OR NEW.draft_number IS NULL) THEN
      RAISE EXCEPTION 'A draft reference (DPO) is given once, to a draft, and never changes (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.draft_rate_wording IS DISTINCT FROM OLD.draft_rate_wording AND OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'The wording of the draft''s rate column changes only while the order is a draft' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id AND OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'The vendor cannot be changed once the order is confirmed — cancel it and raise a new order (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- What the order says (delivery, terms, revision) changes only in a draft or in its revision (O13).
    IF (NEW.delivery_date, NEW.delivery_late_reason, NEW.payment_days, NEW.freight_terms, NEW.mtc_required, NEW.note, NEW.revision, NEW.revision_reason)
       IS DISTINCT FROM (OLD.delivery_date, OLD.delivery_late_reason, OLD.payment_days, OLD.freight_terms, OLD.mtc_required, OLD.note, OLD.revision, OLD.revision_reason)
       AND OLD.status <> 'draft' AND NOT erp.po_marked('po_revision', OLD.id) THEN
      RAISE EXCEPTION 'A confirmed order changes only by a revision, with a reason (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.revision <> OLD.revision THEN
      IF NEW.revision <> OLD.revision + 1 OR OLD.status NOT IN ('confirmed', 'sent', 'partially_received') THEN
        RAISE EXCEPTION 'Only a confirmed, sent or partly received order is revised, one revision at a time (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM erp.purchase_order_revision WHERE po_id = OLD.id AND revision = OLD.revision) THEN
        RAISE EXCEPTION 'A revision keeps the earlier version first (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    -- Status steps (O09, O11, O12). Receipt statuses only ever by a GRN.
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NEW.status IN ('partially_received', 'received') AND NOT erp.grn_posting() THEN
        RAISE EXCEPTION 'Receipt statuses are set only by a GRN, never by hand (O09)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NOT ((OLD.status = 'draft' AND NEW.status IN ('confirmed', 'cancelled'))
           OR (OLD.status = 'confirmed' AND NEW.status IN ('sent', 'cancelled', 'partially_received', 'received'))
           OR (OLD.status = 'sent' AND NEW.status IN ('confirmed', 'cancelled', 'partially_received', 'received'))
           OR (OLD.status = 'partially_received' AND NEW.status IN ('received', 'short_closed'))) THEN
        RAISE EXCEPTION 'A % purchase order cannot become %', replace(OLD.status, '_', ' '), replace(NEW.status, '_', ' ') USING ERRCODE = 'restrict_violation';
      END IF;
      IF OLD.status = 'sent' AND NEW.status = 'confirmed' AND NEW.revision = OLD.revision THEN
        RAISE EXCEPTION 'A sent order goes back to Confirmed only when it is revised (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'sent' AND NEW.approval = 'pending' THEN
        RAISE EXCEPTION 'This order waits for an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'cancelled' AND EXISTS (SELECT 1 FROM erp.purchase_order_line l WHERE l.po_id = OLD.id AND (l.received_qty > 0 OR erp.po_line_has_receipts(l.id))) THEN
        RAISE EXCEPTION 'A GRN has been posted against this order: it cannot be cancelled. If the vendor will not send the rest, close the order instead (O11)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'confirmed' AND OLD.status = 'draft' THEN
        IF NEW.number IS NULL THEN
          RAISE EXCEPTION 'A confirmed order has its number' USING ERRCODE = 'restrict_violation';
        END IF;
        problems := erp.po_confirm_problems(NEW.id);
        -- The vendor and dates of NEW (this row) are what the checks must see.
        IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id OR NEW.po_date IS DISTINCT FROM OLD.po_date OR NEW.delivery_date IS DISTINCT FROM OLD.delivery_date
           OR NEW.delivery_late_reason IS DISTINCT FROM OLD.delivery_late_reason THEN
          RAISE EXCEPTION 'Save the order before confirming it' USING ERRCODE = 'restrict_violation';
        END IF;
        IF cardinality(problems) > 0 THEN
          RAISE EXCEPTION 'The order cannot be confirmed yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation';
        END IF;
        SELECT * INTO t FROM erp.po_totals(NEW.id);
        SELECT po_approval_limit INTO lim FROM erp.purchase_settings WHERE company_id = NEW.company_id;
        IF t.grand_total > lim AND NEW.approval <> 'pending' AND NOT (NEW.approval = 'approved' AND erp.po_owner_confirms(NEW, OLD)) THEN
          RAISE EXCEPTION 'This order is above the Owner''s limit: it needs an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
        END IF;
        IF t.grand_total <= lim AND NEW.approval <> 'not_needed' THEN
          RAISE EXCEPTION 'This order is within the limit and needs no approval (O04)' USING ERRCODE = 'restrict_violation';
        END IF;
      END IF;
    END IF;
    IF NEW.approval = 'pending' AND OLD.approval <> 'pending' AND NOT (OLD.status = 'draft' AND NEW.status = 'confirmed') AND NEW.revision = OLD.revision THEN
      RAISE EXCEPTION 'An order waits for approval only when it is confirmed or revised (O04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.sent_at, NEW.sent_by, NEW.sent_via) IS DISTINCT FROM (OLD.sent_at, OLD.sent_by, OLD.sent_via) AND NEW.sent_at IS NOT NULL AND NEW.approval = 'pending' THEN
      RAISE EXCEPTION 'This order waits for an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.short_close_choice IS DISTINCT FROM OLD.short_close_choice AND NEW.status <> 'short_closed' THEN
      RAISE EXCEPTION 'The short-close choice is made when the order is short-closed (O12)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- The vendor: usable for a new order (V05, V06, V09, O03) whenever it is chosen; the GST split from its state (O05).
  IF TG_OP = 'INSERT' OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
    prob := erp.vendor_po_problem(NEW.vendor_id);
    IF prob IS NOT NULL THEN RAISE EXCEPTION '%', prob USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  SELECT state_code INTO ours FROM erp.company WHERE id = NEW.company_id;
  SELECT state_code INTO theirs FROM erp.vendor WHERE id = NEW.vendor_id;
  NEW.inter_state := ours IS DISTINCT FROM theirs;
  RETURN NEW;
END $$;

-- O13 (Codex P1, 17 Nov 2026): a line with a posted (not reversed) GRN keeps its product, unit and requisition — even
-- when every bar of it was rejected and its net received quantity is 0 — so a later release never adds a quantity of
-- the old product or unit to a changed line.
CREATE FUNCTION po_line_has_receipts(p_line bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM erp.grn_line gl JOIN erp.grn g ON g.id = gl.grn_id WHERE gl.po_line_id = p_line AND g.status = 'posted')
$$;

-- O12 (Codex, 16 Nov 2026 — moved here from an edit of 020, which is merged and never edited): a line whose balance
-- was closed keeps the choice made for it; short-closing the whole order later never changes its returned quantity.
CREATE OR REPLACE FUNCTION purchase_order_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o erp.purchase_order;
  row_ erp.purchase_order_line := coalesce(NEW, OLD);
  rl record;
  others jsonb;
BEGIN
  SELECT * INTO o FROM erp.purchase_order WHERE id = row_.po_id;
  IF TG_OP = 'UPDATE' AND NEW.po_id IS DISTINCT FROM OLD.po_id THEN
    RAISE EXCEPTION 'A line stays on its order' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    others := to_jsonb(NEW) - 'received_qty' - 'returned_qty' - 'closed_qty' - 'close_choice' - 'close_reason' - 'closed_by' - 'closed_at' - 'row_version';
    IF NEW.received_qty IS DISTINCT FROM OLD.received_qty AND NOT erp.grn_posting() THEN
      RAISE EXCEPTION 'Received quantities are set only by a GRN (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.returned_qty IS DISTINCT FROM OLD.returned_qty AND NOT (erp.po_marked('po_short_close', o.id) OR erp.po_marked('po_line_close', o.id)) THEN
      RAISE EXCEPTION 'A balance goes back to the requisition only when the order is short-closed, or the balance of its line is closed (O12)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- Codex (16 Nov 2026): a line whose balance was closed keeps the choice made for it (back to the requisition, or
    -- closed); short-closing the whole order later never changes it.
    IF OLD.closed_at IS NOT NULL AND NEW.returned_qty IS DISTINCT FROM OLD.returned_qty THEN
      RAISE EXCEPTION 'The balance of this line was already closed (%): it stays as it was decided (O12)',
        CASE OLD.close_choice WHEN 'return' THEN 'back to the requisition' ELSE 'closed' END USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.closed_qty, NEW.close_choice, NEW.close_reason, NEW.closed_by, NEW.closed_at)
       IS DISTINCT FROM (OLD.closed_qty, OLD.close_choice, OLD.close_reason, OLD.closed_by, OLD.closed_at) THEN
      IF NOT erp.po_marked('po_line_close', o.id) OR OLD.closed_at IS NOT NULL THEN
        RAISE EXCEPTION 'The balance of an order line is closed once, by closing it, with a reason' USING ERRCODE = 'restrict_violation';
      END IF;
      IF o.status NOT IN ('partially_received', 'received') OR NEW.closed_qty <> greatest(OLD.quantity - OLD.received_qty, 0) THEN
        RAISE EXCEPTION 'Only the balance still to come on a partly received order is closed' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    IF others = to_jsonb(OLD) - 'received_qty' - 'returned_qty' - 'closed_qty' - 'close_choice' - 'close_reason' - 'closed_by' - 'closed_at' - 'row_version' THEN
      IF NEW.returned_qty IS DISTINCT FROM OLD.returned_qty OR NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
        PERFORM erp.require_actor('purchase.order.create', 'short-close a purchase order');
      END IF;
      RETURN NEW;
    END IF;
  END IF;
  IF NOT erp.po_marked('grn_confirm', o.id) THEN   -- 3b1 (N04): the GST refreshed when a GRN confirms the draft
    PERFORM erp.require_actor('purchase.order.create', 'change a purchase order');
  END IF;
  IF NOT (o.status = 'draft' OR (erp.po_marked('po_revision', o.id) AND o.status IN ('confirmed', 'sent', 'partially_received'))) THEN
    RAISE EXCEPTION 'A confirmed order changes only by a revision, with a reason (O13)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF erp.po_line_has_receipts(OLD.id) THEN
      RAISE EXCEPTION 'Line % has goods received against it: it stays on the order (O13)', OLD.line_no USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND erp.po_line_has_receipts(OLD.id) AND (NEW.product_id, NEW.unit, NEW.requisition_line_id) IS DISTINCT FROM (OLD.product_id, OLD.unit, OLD.requisition_line_id) THEN
    RAISE EXCEPTION 'Line % has goods received against it: its product and unit stay (O13)', OLD.line_no USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.quantity < NEW.received_qty AND (TG_OP = 'INSERT' OR NEW.quantity IS DISTINCT FROM OLD.quantity) THEN
    RAISE EXCEPTION 'Line %: the quantity cannot be less than what has already been received (%)', NEW.line_no, trim_scale(NEW.received_qty) USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.received_qty <> 0 OR NEW.returned_qty <> 0 THEN
      RAISE EXCEPTION 'A new line has nothing received' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    IF NOT EXISTS (SELECT 1 FROM erp.product WHERE id = NEW.product_id AND is_active) THEN
      RAISE EXCEPTION 'Product % is deactivated: pick an active product (P12)', erp.product_label(NEW.product_id) USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.hsn_id IS DISTINCT FROM (SELECT hsn_id FROM erp.product WHERE id = NEW.product_id) AND (TG_OP = 'INSERT' OR NEW.hsn_id IS DISTINCT FROM OLD.hsn_id OR NEW.product_id IS DISTINCT FROM OLD.product_id) THEN
    RAISE EXCEPTION 'A line''s HSN is its product''s HSN (G05)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.hsn_rate_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.hsn_rate WHERE id = NEW.hsn_rate_id AND hsn_id = NEW.hsn_id AND gst_rate = NEW.gst_rate) THEN
    RAISE EXCEPTION 'A line''s GST rate is a rate line of its own HSN (G05)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.requisition_line_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.requisition_line_id IS DISTINCT FROM OLD.requisition_line_id
                                              OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.unit IS DISTINCT FROM OLD.unit) THEN
    SELECT l.product_id, l.unit, q.status, q.number INTO rl
      FROM erp.purchase_requisition_line l JOIN erp.purchase_requisition q ON q.id = l.requisition_id WHERE l.id = NEW.requisition_line_id;
    IF rl.status IS DISTINCT FROM 'submitted' THEN
      RAISE EXCEPTION 'Only a submitted requisition''s lines are ordered (R05)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF rl.product_id <> NEW.product_id OR rl.unit <> NEW.unit THEN
      RAISE EXCEPTION 'A line from requisition % keeps its product and unit (R05)', rl.number USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- N09 with N06 and Q10 (Codex P1, 24 Nov 2026): what one bar no longer counts for — it is rejected now, or went back to
-- the vendor on a return challan. Its share of a per-lot price is freed for the replacement.
CREATE FUNCTION piece_rejected_or_returned(p_piece bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT erp.piece_location(p_piece) = 'rejected'
      OR EXISTS (SELECT 1 FROM erp.stock_movement m WHERE m.piece_id = p_piece AND m.kind = 'return')
$$;

-- N09 (020's text, with the change marked 3b2): the share of a per-lot order line's amount that one GRN line takes.
-- 3b2 (Codex P1, 24 Nov 2026): the other receipts of the line count only the bars they still hold — a rejected or
-- returned bar's value and quantity are left out — so a replacement for it is valued at the share it frees, and the
-- usable bars of the lot always add up to the lot's price.
CREATE OR REPLACE FUNCTION grn_lot_value(p_line bigint, p_rate numeric) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN gl.po_line_id IS NULL THEN p_rate
    ELSE greatest(0, CASE WHEN earlier.qty + coalesce(gl.received_qty, 0) >= pol.quantity THEN p_rate - earlier.v
                          ELSE least(round(p_rate * coalesce(gl.received_qty, 0) / pol.quantity, 2), p_rate - earlier.v) END) END
    FROM erp.grn_line gl
    LEFT JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id
    CROSS JOIN LATERAL (SELECT coalesce(sum(x.value), 0) - coalesce(sum(gone.v), 0) AS v,
                               coalesce(sum(x.received_qty), 0) - coalesce(sum(gone.q), 0) AS qty
                          FROM erp.grn_line x JOIN erp.grn g ON g.id = x.grn_id
                          LEFT JOIN LATERAL (SELECT sum(coalesce(sp.value, 0)) AS v, sum(coalesce(erp.piece_order_qty(sp.id), 0)) AS q
                                               FROM erp.stock_piece sp WHERE sp.grn_line_id = x.id AND erp.piece_rejected_or_returned(sp.id)) gone ON true
                         WHERE x.po_line_id = gl.po_line_id AND x.id <> gl.id AND g.status = 'posted' AND x.value IS NOT NULL) earlier
   WHERE gl.id = p_line
$$;

-- N04 (020's text, with the change marked 3b2): when a draft order with goods received is confirmed, its pending stock
-- values fill in. 3b2 (Codex P1, 24 Nov 2026): "goods received" means a posted, non-reversed GRN — even when QC
-- rejected every bar and the net received quantity is 0 — so a bar released later is never left "Rate pending". The
-- order then takes the receipt status its quantities give (po_receipt_status).
CREATE OR REPLACE FUNCTION po_confirmed_after_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; pc record; acc numeric; n integer; i integer; share numeric; total numeric; lot numeric;
BEGIN
  IF NOT (OLD.status = 'draft' AND NEW.status = 'confirmed') THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.purchase_order_line pl WHERE pl.po_id = NEW.id AND (pl.received_qty > 0 OR erp.po_line_has_receipts(pl.id))) THEN RETURN NULL; END IF;
  FOR l IN SELECT gl.id, gl.grn_id, gl.actual_weight_kg, pol.rate, pol.rate_basis
             FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id JOIN erp.grn g ON g.id = gl.grn_id
            WHERE pol.po_id = NEW.id AND g.status = 'posted' AND gl.rate IS NULL AND pol.rate IS NOT NULL ORDER BY gl.id LOOP
    PERFORM set_config('erp.rate_fill', l.grn_id::text, true);
    lot := CASE WHEN l.rate_basis = 'per_lot' THEN erp.grn_lot_value(l.id, l.rate) END;
    n := (SELECT count(*) FROM erp.stock_piece WHERE grn_line_id = l.id); i := 0; acc := 0; total := 0;
    FOR pc IN SELECT * FROM erp.stock_piece WHERE grn_line_id = l.id ORDER BY id LOOP
      i := i + 1;
      share := CASE WHEN l.rate_basis = 'per_lot' THEN CASE WHEN i < n THEN round(lot * pc.weight_kg / l.actual_weight_kg, 2) ELSE lot - acc END
                    ELSE erp.stock_value(l.rate_basis, l.rate, pc.pieces, pc.length_mm, pc.weight_kg) END;
      acc := acc + coalesce(share, 0);
      UPDATE erp.stock_piece SET rate = l.rate, rate_basis = l.rate_basis, value = share WHERE id = pc.id;
      total := total + coalesce(share, 0);
    END LOOP;
    UPDATE erp.grn_line SET rate = l.rate, rate_basis = l.rate_basis, value = total WHERE id = l.id;
    PERFORM set_config('erp.rate_fill', '', true);
  END LOOP;
  PERFORM set_config('erp.grn_posting', 'on', true);
  UPDATE erp.purchase_order po SET status = erp.po_receipt_status(po.id) WHERE po.id = NEW.id AND po.status <> erp.po_receipt_status(po.id);
  PERFORM set_config('erp.grn_posting', '', true);
  RETURN NULL;
END $$;

-- Two new kinds of reviewed version: a bar (QC) and a GRN reversal.
CREATE OR REPLACE FUNCTION review_version(p_kind text, p_id bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v text;
BEGIN
  CASE p_kind
  WHEN 'gst_ledger' THEN
    SELECT m.ledger_id || '.' || m.row_version INTO v FROM erp.tax_ledger_map m WHERE m.id = p_id;
  WHEN 'bank_account' THEN
    SELECT b.row_version || '.' || coalesce((SELECT string_agg(d.id::text, ',' ORDER BY d.id) FROM erp.vendor_bank_document d WHERE d.bank_account_id = b.id), '')
      INTO v FROM erp.vendor_bank_account b WHERE b.id = p_id;
  WHEN 'change_request' THEN
    SELECT cr.row_version || '.' || coalesce(CASE cr.entity
             WHEN 'customer' THEN (SELECT c.row_version FROM erp.customer c WHERE c.id = cr.entity_id)
             WHEN 'customer_site' THEN (SELECT s.row_version FROM erp.customer_site s WHERE s.id = cr.entity_id)
             WHEN 'vendor' THEN (SELECT x.row_version FROM erp.vendor x WHERE x.id = cr.entity_id)
             WHEN 'freight_contract' THEN (SELECT f.row_version FROM erp.freight_contract f WHERE f.id = cr.entity_id)
           END::text, '-')
      INTO v FROM erp.change_request cr WHERE cr.id = p_id;
  WHEN 'charge' THEN
    SELECT c.row_version::text INTO v FROM erp.charge c WHERE c.id = p_id;
  WHEN 'hsn_code' THEN
    SELECT md5(h.row_version || ':' || coalesce(
             (SELECT string_agg(r.id || '.' || r.row_version, ',' ORDER BY r.id) FROM erp.hsn_rate r WHERE r.hsn_id = h.id), ''))
      INTO v FROM erp.hsn_code h WHERE h.id = p_id;
  WHEN 'freight_contract' THEN
    SELECT f.row_version::text INTO v FROM erp.freight_contract f WHERE f.id = p_id;
  WHEN 'grade_equivalent' THEN
    SELECT e.row_version || '.' || ga.row_version || '.' || gb.row_version INTO v
      FROM erp.grade_equivalent e JOIN erp.grade ga ON ga.id = e.grade_a JOIN erp.grade gb ON gb.id = e.grade_b WHERE e.id = p_id;
  WHEN 'purchase_order' THEN
    -- Phase 3a (O03, O04): the order and every one of its lines, exactly as the screen showed them.
    SELECT md5(o.row_version || ':' || coalesce((SELECT string_agg(l.id || '.' || l.row_version, ',' ORDER BY l.id)
                                                   FROM erp.purchase_order_line l WHERE l.po_id = o.id), ''))
      INTO v FROM erp.purchase_order o WHERE o.id = p_id;
  WHEN 'grn' THEN
    -- Phase 3b1 (N01, Q05, O14, N03): the GRN, its lines, pieces and weighbridge photos, and the order lines it
    -- receives against, exactly as the screen showed them.
    SELECT md5(g.row_version || ':' || coalesce((SELECT string_agg(l.id || '.' || l.row_version, ',' ORDER BY l.id) FROM erp.grn_line l WHERE l.grn_id = g.id), '')
               || ':' || coalesce((SELECT string_agg(p.id || '.' || p.row_version, ',' ORDER BY p.id) FROM erp.grn_piece p JOIN erp.grn_line l ON l.id = p.grn_line_id WHERE l.grn_id = g.id), '')
               || ':' || coalesce((SELECT string_agg(d.id::text, ',' ORDER BY d.id) FROM erp.grn_document d WHERE d.grn_id = g.id), '')
               -- the whole of every linked order (header and all its lines): posting may confirm a draft order (N04)
               || ':' || coalesce((SELECT string_agg(o.id || '.' || erp.review_version('purchase_order', o.id), ',' ORDER BY o.id) FROM erp.purchase_order o
                                    WHERE o.id IN (SELECT pol.po_id FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id WHERE gl.grn_id = g.id)), ''))
      INTO v FROM erp.grn g WHERE g.id = p_id;
  WHEN 'opening_stock' THEN
    SELECT md5(b.row_version || ':' || coalesce((SELECT string_agg(l.id || '.' || l.row_version, ',' ORDER BY l.id) FROM erp.opening_stock_line l WHERE l.batch_id = b.id), '')
               || ':' || coalesce((SELECT string_agg(r.product_id || '=' || r.rate, ',' ORDER BY r.product_id) FROM erp.opening_stock_rate r WHERE r.batch_id = b.id), '')
               || ':' || coalesce((SELECT string_agg(lr.line_id || '=' || lr.rate, ',' ORDER BY lr.line_id) FROM erp.opening_stock_line_rate lr WHERE lr.batch_id = b.id), ''))
      INTO v FROM erp.opening_stock_batch b WHERE b.id = p_id;
  WHEN 'stock_piece' THEN
    -- Phase 3b2 (Q08, Q09, N07): a bar as the QC screen showed it — its record, every movement, QC mark and MTC link.
    SELECT md5(sp.row_version || ':' || coalesce((SELECT string_agg(m.id::text, ',' ORDER BY m.id) FROM erp.stock_movement m WHERE m.piece_id = sp.id), '')
               || ':' || coalesce((SELECT string_agg(q.id::text, ',' ORDER BY q.id) FROM erp.qc_mark q WHERE q.piece_id = sp.id), '')
               || ':' || coalesce((SELECT string_agg(k.mtc_id::text, ',' ORDER BY k.mtc_id) FROM erp.mtc_link k WHERE k.piece_id = sp.id), ''))
      INTO v FROM erp.stock_piece sp WHERE sp.id = p_id;
  WHEN 'grn_reversal' THEN
    -- Phase 3b2 (N08): the reversal asked for, the GRN with its lines and order lines, and where every bar of it is now.
    SELECT md5(r.row_version || ':' || erp.review_version('grn', r.grn_id)
               || ':' || coalesce((SELECT string_agg(m.id::text, ',' ORDER BY m.id) FROM erp.stock_movement m JOIN erp.stock_piece sp ON sp.id = m.piece_id
                                    JOIN erp.grn_line gl ON gl.id = sp.grn_line_id WHERE gl.grn_id = r.grn_id), ''))
      INTO v FROM erp.grn_reversal r WHERE r.id = p_id;
  WHEN 'import_batch' THEN
    SELECT md5(b.row_version || ':' || coalesce((
             SELECT string_agg(x.t || '.' || x.id || '.' || x.v, ',' ORDER BY x.t, x.id) FROM (
               SELECT 'customer' AS t, c.id, c.row_version AS v FROM erp.customer c WHERE c.import_batch_id = b.id
               UNION ALL SELECT 'site', s.id, s.row_version FROM erp.customer_site s WHERE s.import_batch_id = b.id
               UNION ALL SELECT 'vendor', x.id, x.row_version FROM erp.vendor x WHERE x.import_batch_id = b.id
               UNION ALL SELECT 'address', a.id, a.row_version FROM erp.address a
                          WHERE a.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = b.id)
                             OR a.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'contact', k.id, k.row_version FROM erp.contact k
                          WHERE k.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = b.id)
                             OR k.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'customer_ledger', cl.id, cl.row_version FROM erp.customer_ledger cl
                          WHERE cl.customer_id IN (SELECT id FROM erp.customer WHERE import_batch_id = b.id)
               UNION ALL SELECT 'vendor_ledger', vl.ledger_id, vl.vendor_id FROM erp.vendor_ledger vl
                          WHERE vl.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'ledger', l.id, l.row_version FROM erp.tally_ledger l WHERE l.import_batch_id = b.id
               UNION ALL SELECT 'hsn', h.id, h.row_version FROM erp.hsn_code h WHERE h.import_batch_id = b.id
               UNION ALL SELECT 'rate', r.id, r.row_version FROM erp.hsn_rate r
                          WHERE r.import_batch_id = b.id OR r.hsn_id IN (SELECT id FROM erp.hsn_code WHERE import_batch_id = b.id)
               UNION ALL SELECT 'charge', ch.id, ch.row_version FROM erp.charge ch WHERE ch.import_batch_id = b.id
               UNION ALL SELECT 'item', i.id, i.row_version FROM erp.tally_stock_item i WHERE i.import_batch_id = b.id
               UNION ALL SELECT 'grade', g.id, g.row_version FROM erp.grade g WHERE g.import_batch_id = b.id
               UNION ALL SELECT 'spelling:' || ga.alias_key, ga.grade_id, 0 FROM erp.grade_alias ga
                          WHERE ga.grade_id IN (SELECT id FROM erp.grade WHERE import_batch_id = b.id)
               UNION ALL SELECT 'product', p.id, p.row_version FROM erp.product p WHERE p.import_batch_id = b.id
               UNION ALL SELECT 'mill:' || ml.seq || ':' || ml.length_mm, ml.product_id, 0 FROM erp.product_mill_length ml
                          WHERE ml.product_id IN (SELECT id FROM erp.product WHERE import_batch_id = b.id)
               UNION ALL SELECT 'tally:' || pt.company_id || ':' || pt.stock_item_id, pt.product_id, 0 FROM erp.product_tally_item pt
                          WHERE pt.product_id IN (SELECT id FROM erp.product WHERE import_batch_id = b.id)
             ) x), ''))
      INTO v FROM erp.import_batch b WHERE b.id = p_id;
  ELSE
    RAISE EXCEPTION 'review_version: unknown kind %', p_kind;
  END CASE;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  k text;
  rid bigint := (n->>'id')::bigint;
BEGIN
  IF erp.actor_id() IS NULL THEN RETURN NEW; END IF;
  CASE TG_TABLE_NAME
  WHEN 'tax_ledger_map' THEN
    IF o->>'confirmed_at' IS NULL AND n->>'confirmed_at' IS NOT NULL THEN k := 'gst_ledger'; END IF;
  WHEN 'vendor_bank_account' THEN
    IF o->>'status' = 'pending' AND n->>'status' IN ('approved', 'rejected') THEN k := 'bank_account'; END IF;
  WHEN 'change_request' THEN
    IF o->>'status' = 'pending' AND n->>'status' IN ('approved', 'rejected') THEN k := 'change_request'; END IF;
  WHEN 'charge' THEN
    IF (o->>'confirmed_at' IS NULL) <> (n->>'confirmed_at' IS NULL) THEN k := 'charge'; END IF;
  WHEN 'hsn_code' THEN
    IF o->>'status' = 'provisional' AND n->>'status' = 'verified' THEN k := 'hsn_code'; END IF;
  WHEN 'hsn_rate' THEN
    IF (o->>'approved_at' IS NULL AND n->>'approved_at' IS NOT NULL) OR (o->>'withdrawn_at' IS NULL AND n->>'withdrawn_at' IS NOT NULL) THEN
      k := 'hsn_code'; rid := (n->>'hsn_id')::bigint;
    END IF;
  WHEN 'freight_contract' THEN
    IF o->>'status' IS DISTINCT FROM n->>'status' THEN k := 'freight_contract'; END IF;
  WHEN 'import_batch' THEN
    IF o->>'undone_at' IS NULL AND n->>'undone_at' IS NOT NULL THEN k := 'import_batch'; END IF;
  WHEN 'grade_equivalent' THEN
    IF o->>'status' IS DISTINCT FROM n->>'status' THEN k := 'grade_equivalent'; END IF;
  WHEN 'purchase_order' THEN
    -- Confirm (O03) and the Owner's approval of an order above the limit (O04).
    IF (o->>'status' = 'draft' AND n->>'status' = 'confirmed') OR (o->>'approval' = 'pending' AND n->>'approval' = 'approved') THEN
      k := 'purchase_order';
    END IF;
  WHEN 'grn' THEN
    -- Phase 3b1: posting (N01), the weight approval (Q05), accepting an over-receipt (O14), receiving without an order (N03),
    -- and taking a waiting GRN back to draft (it clears approvals: only on the version the person saw).
    IF (o->>'status' IN ('draft', 'waiting') AND n->>'status' = 'posted') OR (o->>'status' = 'waiting' AND n->>'status' = 'draft')
       OR (o->>'weight_approval' <> 'approved' AND n->>'weight_approval' = 'approved')
       OR (o->>'over_approval' <> 'approved' AND n->>'over_approval' = 'approved') OR (o->>'no_po_approved_at' IS NULL AND n->>'no_po_approved_at' IS NOT NULL) THEN
      k := 'grn';
    END IF;
  WHEN 'grn_line' THEN
    -- Q05: the Owner's review of a weight difference (Accepted / Claim from vendor) is given on the GRN reviewed.
    IF o->>'weight_review' = 'pending' AND n->>'weight_review' IN ('accepted', 'claim') THEN k := 'grn'; rid := (n->>'grn_id')::bigint; END IF;
  WHEN 'opening_stock_batch' THEN
    -- The physical part, then the value part (owner, 13 Nov 2026): each approved on the version reviewed.
    IF (o->>'status' = 'draft' AND n->>'status' = 'approved') OR (o->>'value_status' = 'pending' AND n->>'value_status' = 'approved') THEN k := 'opening_stock'; END IF;
  WHEN 'grn_reversal' THEN
    -- Phase 3b2 (N08): the Owner reverses (or refuses) on the version seen.
    IF o->>'status' = 'requested' AND n->>'status' IN ('posted', 'refused') THEN k := 'grn_reversal'; END IF;
  END CASE;
  IF k IS NOT NULL AND NOT erp.was_reviewed(k, rid) THEN
    RAISE EXCEPTION 'An approval must say which version was reviewed: open it again, review it, then approve.' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 9. Activity log, row versions and privileges
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('qc_mark');
SELECT erp.enable_audit('vendor_return');
SELECT erp.enable_audit('vendor_return_line');
SELECT erp.enable_audit('mtc_document', ARRAY['content']);   -- the certificate itself never goes into the log
SELECT erp.enable_audit('mtc_link');
SELECT erp.enable_audit('grn_reversal');
CREATE TRIGGER zz_grn_reversal_row_version BEFORE UPDATE ON grn_reversal FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER zz_grn_reversal_review_guard BEFORE UPDATE ON grn_reversal FOR EACH ROW EXECUTE FUNCTION review_guard();

GRANT SELECT, INSERT ON qc_mark, vendor_return, vendor_return_line, mtc_document, mtc_link TO erp_app;
GRANT SELECT, INSERT, UPDATE ON grn_reversal TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE qc_mark_id_seq, vendor_return_id_seq, vendor_return_line_id_seq, mtc_document_id_seq, grn_reversal_id_seq TO erp_app;
