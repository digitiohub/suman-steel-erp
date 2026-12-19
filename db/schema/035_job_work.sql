-- =============================================================================
-- 035 — Job work: orders to the machining vendor, job-work challans, material at the vendor, receiving back (Phase 5d)
--
-- Rules: docs/blueprint/Operations.md JW01–JW09, JW11, JW12 (Sales E15). Not here: JW10 (the vendor's job-work bill is
-- entered as an expense purchase bill today; matching it to received jobs comes later).
-- Links: a job comes from a line of a confirmed sales order ticked for machining or grinding (028); its job-work order
-- (series 'job_work_order', JWO/) goes to a vendor; the job-work challan (series 'job_work_challan', JW/) sends real
-- pieces, which move to the place "At vendor" and count their days out (300-day alert, JW07); receiving them back brings
-- them to Main stock at the weight returned, records the machining loss and any rejection, and adds the job cost to the
-- piece (JW11). The customer's invoice carries the M&G charge of the same order line (JW12).
-- Changes to merged objects: stock_movement gets the place 'at_vendor' and the kind 'job_work'; the stock guard and the
-- place words are replaced; sales_invoice_charge may name its order line; challan_post adds the M&G charge once.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE TABLE job_work_order (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT job_work_order_number_key UNIQUE,                    -- JWO/26-27/0001, when sent (JW02)
  document_number_id  bigint REFERENCES document_number,
  vendor_id           bigint NOT NULL REFERENCES vendor,
  order_line_id       bigint REFERENCES sales_order_line,                                  -- JW01: the M&G line it is for
  process_id          bigint NOT NULL REFERENCES mg_process,                               -- JW03
  finish_size         text CONSTRAINT job_work_order_finish_check CHECK (length(finish_size) <= 40),
  quantity            numeric(14,3) NOT NULL CONSTRAINT job_work_order_qty_check CHECK (quantity > 0),
  rate_basis          text NOT NULL CONSTRAINT job_work_order_basis_check CHECK (rate_basis IN ('per_piece', 'per_kg', 'per_sq_inch')),   -- JW04
  rate                numeric(14,2) NOT NULL CONSTRAINT job_work_order_rate_check CHECK (rate > 0),
  return_by           date NOT NULL,
  note                text CONSTRAINT job_work_order_note_check CHECK (length(note) <= 300),
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT job_work_order_status_check CHECK (status IN ('draft', 'sent', 'closed', 'cancelled')),
  status_reason       text CONSTRAINT job_work_order_reason_check CHECK (length(status_reason) <= 300),
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT job_work_order_sent CHECK (status IN ('draft', 'cancelled') OR number IS NOT NULL)
);

CREATE TABLE job_work_challan (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text NOT NULL CONSTRAINT job_work_challan_number_key UNIQUE,         -- JW/1 continuing (JW05)
  document_number_id  bigint REFERENCES document_number,
  order_id            bigint NOT NULL REFERENCES job_work_order,
  challan_date        date NOT NULL,
  vehicle_no          text CONSTRAINT job_work_challan_vehicle_check CHECK (length(vehicle_no) <= 20),
  eway_bill_no        text CONSTRAINT job_work_challan_eway_check CHECK (eway_bill_no ~ '^[0-9]{12}$'),
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE job_work_challan_line (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  challan_id   bigint NOT NULL REFERENCES job_work_challan,
  piece_id     bigint NOT NULL REFERENCES stock_piece,
  pieces       integer NOT NULL CONSTRAINT job_work_challan_line_pieces_check CHECK (pieces >= 1),
  weight_kg    numeric(14,3) NOT NULL CONSTRAINT job_work_challan_line_weight_check CHECK (weight_kg > 0),
  value        numeric(14,2),                                                       -- JW07: the material value printed
  rack_id      bigint NOT NULL REFERENCES rack,                                     -- where it comes back to
  -- JW08: receiving back
  back_kg      numeric(14,3) CONSTRAINT job_work_challan_line_back_check CHECK (back_kg > 0),
  rejected     boolean NOT NULL DEFAULT false,
  reject_reason text CONSTRAINT job_work_challan_line_reject_check CHECK (length(reject_reason) <= 300),
  job_cost     numeric(14,2),                                                       -- JW11: added to the piece's cost
  received_by  bigint REFERENCES app_user,
  received_at  timestamptz,
  CONSTRAINT job_work_challan_line_uq UNIQUE (challan_id, piece_id),
  CONSTRAINT job_work_challan_line_received CHECK ((received_at IS NULL) = (back_kg IS NULL)),
  CONSTRAINT job_work_challan_line_reject CHECK (NOT rejected OR btrim(coalesce(reject_reason, '')) <> '')
);

ALTER TABLE sales_invoice_charge ADD COLUMN order_line_id bigint REFERENCES sales_order_line;   -- JW12

ALTER TABLE stock_movement
  ADD COLUMN job_work_challan_id bigint REFERENCES job_work_challan,
  DROP CONSTRAINT stock_movement_location_check,
  DROP CONSTRAINT stock_movement_kind_check,
  DROP CONSTRAINT stock_movement_source;
ALTER TABLE stock_movement
  ADD CONSTRAINT stock_movement_location_check CHECK (location IN ('main', 'qc_hold', 'samples', 'rejected', 'returned_qc', 'at_vendor', 'in_transit')),   -- in_transit: between two branches (043)
  ADD CONSTRAINT stock_movement_kind_check CHECK (kind IN ('receipt', 'opening', 'qc', 'return', 'reversal', 'sale', 'cut', 'cut_piece', 'transfer', 'challan', 'adjust', 'move', 'complaint', 'job_work')),
  ADD CONSTRAINT stock_movement_source CHECK ((kind = 'receipt') = (grn_id IS NOT NULL) AND (kind = 'opening') = (opening_batch_id IS NOT NULL)
                                              AND (kind = 'qc') = (qc_mark_id IS NOT NULL) AND (kind = 'return') = (vendor_return_id IS NOT NULL)
                                              AND (kind = 'reversal') = (grn_reversal_id IS NOT NULL) AND (kind IN ('cut', 'cut_piece')) = (cutting_job_id IS NOT NULL)
                                              AND (kind = 'adjust') = (stock_adjustment_id IS NOT NULL) AND (kind = 'move') = (rack_move_id IS NOT NULL)
                                              AND (kind = 'complaint') = (complaint_id IS NOT NULL) AND (kind = 'job_work') = (job_work_challan_id IS NOT NULL));

CREATE OR REPLACE FUNCTION stock_location_label(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p WHEN 'main' THEN 'Main stock' WHEN 'qc_hold' THEN 'QC hold' WHEN 'samples' THEN 'Samples'
                WHEN 'rejected' THEN 'Rejected — return to vendor' WHEN 'returned_qc' THEN 'Returned — QC' WHEN 'at_vendor' THEN 'At vendor (job work)' WHEN 'in_transit' THEN 'In transit to a branch' END
$$;
CREATE OR REPLACE FUNCTION stock_location_phrase(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p WHEN 'main' THEN 'in Main stock' WHEN 'qc_hold' THEN 'on QC hold' WHEN 'samples' THEN 'a sample'
                WHEN 'rejected' THEN 'rejected (to return to the vendor)' WHEN 'returned_qc' THEN 'returned by the customer, waiting for inspection'
                WHEN 'at_vendor' THEN 'at the job-work vendor' WHEN 'in_transit' THEN 'on its way to a branch' ELSE p END
$$;

CREATE OR REPLACE FUNCTION stock_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A stock movement is permanent: it is never changed or deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.kind IN ('sale', 'cut', 'transfer', 'challan') AND NEW.location <> 'main' AND NOT (NEW.kind = 'transfer' AND NEW.location = 'in_transit') THEN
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
          OR (NEW.kind = 'move' AND erp.po_marked('rack_move', NEW.rack_move_id))
          OR (NEW.kind = 'complaint' AND erp.po_marked('complaint_stock', NEW.complaint_id))
          OR (NEW.kind = 'transfer' AND erp.po_marked('transfer_stock', (to_jsonb(NEW) ->> 'branch_transfer_id')::bigint))
          OR (NEW.kind = 'job_work' AND erp.po_marked('job_work_stock', NEW.job_work_challan_id))) THEN
    RAISE EXCEPTION 'A stock movement is written only by the document that causes it' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- JW01: the M&G lines of confirmed orders still without a job-work order.
CREATE VIEW job_work_to_order AS
SELECT l.id AS order_line_id, o.id AS order_id, o.number AS order_number, l.line_no, l.product_id, l.mg_process_id, l.quantity AS mg_quantity, w.finish_size, w.rough_size, l.light_cut, coalesce(l.delivery_date, o.delivery_date) AS delivery_date
  FROM erp.sales_order_line l JOIN erp.sales_order_line_work w ON w.id = l.id JOIN erp.sales_order o ON o.id = l.order_id
 WHERE o.status = 'confirmed' AND l.mg_process_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM erp.job_work_order j WHERE j.order_line_id = l.id AND j.status <> 'cancelled');

CREATE FUNCTION job_work_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A job-work order is never deleted: cancel it with a reason' USING ERRCODE = 'restrict_violation'; END IF;
  -- receiving the last piece back closes the order, whoever receives it
  IF TG_OP = 'UPDATE' AND erp.po_marked('job_work_close', OLD.id) AND NEW.status = 'closed' AND OLD.status = 'sent' THEN RETURN NEW; END IF;
  PERFORM erp.require_actor('purchase.order.create', 'make a job-work order');
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL THEN RAISE EXCEPTION 'A job-work order starts as a draft' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.order_line_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.sales_order_line l JOIN erp.sales_order o ON o.id = l.order_id WHERE l.id = NEW.order_line_id AND o.status = 'confirmed' AND l.mg_process_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Only a line of a confirmed order ticked for machining or grinding makes a job (JW01)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT erp.party_usable_for_new_document('vendor', NEW.vendor_id) THEN RAISE EXCEPTION 'This vendor is not active' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('closed', 'cancelled') THEN RAISE EXCEPTION 'A % job-work order never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF OLD.status = 'sent' AND (to_jsonb(NEW) - 'status' - 'status_reason' - 'return_by' - 'note' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'status_reason' - 'return_by' - 'note' - 'row_version') THEN
    RAISE EXCEPTION 'A sent job-work order changes only in its return date and note' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT ((OLD.status = 'draft' AND NEW.status IN ('sent', 'cancelled')) OR (OLD.status = 'sent' AND NEW.status IN ('closed', 'cancelled'))) THEN
    RAISE EXCEPTION 'A % job-work order cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'cancelled' THEN
    IF btrim(coalesce(NEW.status_reason, '')) = '' THEN RAISE EXCEPTION 'Give a reason for cancelling' USING ERRCODE = 'restrict_violation'; END IF;
    IF EXISTS (SELECT 1 FROM erp.job_work_challan_line d JOIN erp.job_work_challan c ON c.id = d.challan_id WHERE c.order_id = OLD.id AND d.received_at IS NULL) THEN
      RAISE EXCEPTION 'Material is still at the vendor on this order: receive it back first (JW08)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_work_order_guard BEFORE INSERT OR UPDATE OR DELETE ON job_work_order FOR EACH ROW EXECUTE FUNCTION job_work_order_guard();
CREATE TRIGGER zz_job_work_order_row_version BEFORE UPDATE ON job_work_order FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER job_work_challan_no_change BEFORE UPDATE OR DELETE ON job_work_challan FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- JW05, JW06: send the pieces: the challan with its own continuing number; the pieces move to "At vendor".
CREATE FUNCTION job_work_send(p_order bigint, p_pieces bigint[], p_vehicle text, p_user bigint) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE o erp.job_work_order; dn erp.document_number; cid bigint; pid bigint; b record; sp erp.stock_piece;
BEGIN
  SELECT * INTO o FROM erp.job_work_order WHERE id = p_order FOR UPDATE;
  IF o.status <> 'sent' THEN RAISE EXCEPTION 'Send the job-work order to the vendor first (JW02)' USING ERRCODE = 'restrict_violation'; END IF;
  IF p_user IS NOT NULL AND NOT (erp.user_may(p_user, 'purchase.order.create') OR erp.user_may(p_user, 'purchase.receive')) THEN
    RAISE EXCEPTION 'You do not have permission to send job work' USING ERRCODE = 'restrict_violation';
  END IF;
  IF cardinality(p_pieces) = 0 THEN RAISE EXCEPTION 'Pick the pieces to send (JW05)' USING ERRCODE = 'restrict_violation'; END IF;
  dn := erp.next_document_number('job_work_challan', 'job_work_challan', erp.today_ist(), p_user);
  INSERT INTO erp.job_work_challan (company_id, number, document_number_id, order_id, challan_date, vehicle_no, created_by)
  VALUES (o.company_id, dn.formatted, dn.id, p_order, erp.today_ist(), p_vehicle, p_user) RETURNING id INTO cid;
  PERFORM set_config('erp.job_work_stock', cid::text, true);
  FOREACH pid IN ARRAY p_pieces LOOP
    SELECT * INTO sp FROM erp.stock_piece WHERE id = pid;
    IF NOT erp.piece_free(pid) THEN RAISE EXCEPTION 'Piece % is not free in Main stock (held, planned for a cut or already sent)', sp.number USING ERRCODE = 'restrict_violation'; END IF;
    SELECT * INTO b FROM erp.stock_balance WHERE piece_id = pid AND location = 'main';
    INSERT INTO erp.job_work_challan_line (challan_id, piece_id, pieces, weight_kg, value, rack_id)
    VALUES (cid, pid, b.pieces, b.weight_kg, CASE WHEN sp.value IS NOT NULL AND sp.weight_kg > 0 THEN round(b.weight_kg * sp.value / sp.weight_kg, 2) END, b.rack_id);
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, job_work_challan_id, recorded_by)
    VALUES (pid, 'job_work', erp.today_ist(), -b.pieces, -b.weight_kg, 'main', b.rack_id, cid, p_user),
           (pid, 'job_work', erp.today_ist(), b.pieces, b.weight_kg, 'at_vendor', b.rack_id, cid, p_user);
  END LOOP;
  PERFORM set_config('erp.job_work_stock', '', true);
  RETURN cid;
END $$;

-- JW08, JW09, JW11: receive a piece back — at the weight returned (the rest is machining loss) or rejected (it stays at
-- the vendor for rework); the job cost joins the piece.
CREATE FUNCTION job_work_receive(p_line bigint, p_back_kg numeric, p_rejected boolean, p_reason text, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE l erp.job_work_challan_line; o erp.job_work_order; n integer;
BEGIN
  SELECT * INTO l FROM erp.job_work_challan_line WHERE id = p_line FOR UPDATE;
  IF l.received_at IS NOT NULL THEN RAISE EXCEPTION 'This piece is already received back' USING ERRCODE = 'restrict_violation'; END IF;
  IF p_user IS NOT NULL AND NOT erp.user_may(p_user, 'purchase.receive') THEN RAISE EXCEPTION 'You do not have permission to receive job work' USING ERRCODE = 'restrict_violation'; END IF;
  SELECT o2.* INTO o FROM erp.job_work_order o2 JOIN erp.job_work_challan c ON c.order_id = o2.id WHERE c.id = l.challan_id;
  IF p_rejected THEN
    IF btrim(coalesce(p_reason, '')) = '' THEN RAISE EXCEPTION 'Give the reason for the rejection (JW09)' USING ERRCODE = 'restrict_violation'; END IF;
    UPDATE erp.job_work_challan_line SET rejected = true, reject_reason = p_reason WHERE id = p_line;   -- stays at the vendor, open for rework
    RETURN;
  END IF;
  IF p_back_kg IS NULL OR p_back_kg <= 0 OR p_back_kg > l.weight_kg THEN RAISE EXCEPTION 'The weight back is more than zero and not above what was sent (% kg) (JW08)', l.weight_kg USING ERRCODE = 'restrict_violation'; END IF;
  SELECT count(*) INTO n FROM erp.job_work_challan_line d JOIN erp.job_work_challan c ON c.id = d.challan_id WHERE c.order_id = o.id;
  UPDATE erp.job_work_challan_line SET back_kg = p_back_kg, rejected = false, received_by = p_user, received_at = now(),
         job_cost = round(CASE o.rate_basis WHEN 'per_kg' THEN p_back_kg * o.rate WHEN 'per_piece' THEN l.pieces * o.rate ELSE o.quantity * o.rate / greatest(n, 1) END, 2)
   WHERE id = p_line;
  PERFORM set_config('erp.job_work_stock', l.challan_id::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, job_work_challan_id, recorded_by)
  VALUES (l.piece_id, 'job_work', erp.today_ist(), -l.pieces, -l.weight_kg, 'at_vendor', l.rack_id, l.challan_id, p_user),
         (l.piece_id, 'job_work', erp.today_ist(), l.pieces, p_back_kg, 'main', l.rack_id, l.challan_id, p_user);
  PERFORM set_config('erp.job_work_stock', '', true);
  -- every piece of the order back: the order closes
  IF NOT EXISTS (SELECT 1 FROM erp.job_work_challan_line d JOIN erp.job_work_challan c ON c.id = d.challan_id WHERE c.order_id = o.id AND d.received_at IS NULL) THEN
    PERFORM set_config('erp.job_work_close', o.id::text, true);
    UPDATE erp.job_work_order SET status = 'closed' WHERE id = o.id AND status = 'sent';
    PERFORM set_config('erp.job_work_close', '', true);
  END IF;
END $$;
CREATE FUNCTION job_work_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A job-work challan line is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'UPDATE' AND ((NEW.challan_id, NEW.piece_id, NEW.pieces, NEW.weight_kg, NEW.value, NEW.rack_id) IS DISTINCT FROM (OLD.challan_id, OLD.piece_id, OLD.pieces, OLD.weight_kg, OLD.value, OLD.rack_id) OR OLD.received_at IS NOT NULL) THEN
    RAISE EXCEPTION 'What was sent never changes; a piece is received back once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER job_work_line_guard BEFORE UPDATE OR DELETE ON job_work_challan_line FOR EACH ROW EXECUTE FUNCTION job_work_line_guard();

-- JW06, JW07: every piece at a vendor, its days out, and the 300-day mark of the GST one-year rule.
CREATE VIEW job_work_at_vendor AS
SELECT d.id AS line_id, c.id AS challan_id, c.number AS challan, c.challan_date, o.id AS order_id, o.number AS order_number, o.vendor_id, d.piece_id, d.pieces, d.weight_kg, d.value,
       d.rejected, d.reject_reason, erp.today_ist() - c.challan_date AS days_out, erp.today_ist() - c.challan_date >= 300 AS over_300, o.return_by
  FROM erp.job_work_challan_line d JOIN erp.job_work_challan c ON c.id = d.challan_id JOIN erp.job_work_order o ON o.id = c.order_id
 WHERE d.received_at IS NULL;

-- JW11: what job work added to a piece's cost.
CREATE FUNCTION piece_job_cost(p_piece bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(job_cost), 0.00) FROM erp.job_work_challan_line WHERE piece_id = p_piece AND received_at IS NOT NULL
$$;

-- JW12: posting a challan adds the M&G charge of its order lines to the invoice, once; until the process has its charge,
-- the invoice says so and waits.
CREATE OR REPLACE FUNCTION challan_post(p_challan bigint, p_user bigint) RETURNS erp.delivery_challan LANGUAGE plpgsql AS $$
DECLARE c erp.delivery_challan; dn erp.document_number; inv bigint; today date := erp.today_ist(); r record; billing bigint;
BEGIN
  SELECT * INTO c FROM erp.delivery_challan WHERE id = p_challan FOR UPDATE;
  IF c.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft challan is posted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('sales.delivery.create', 'post a challan');
  dn := erp.next_document_number('challan_invoice', 'delivery_challan', today, p_user);
  PERFORM set_config('erp.challan_post', p_challan::text, true);
  UPDATE erp.delivery_challan SET status = 'ready', number = dn.formatted, document_number_id = dn.id, challan_date = today, posted_by = p_user, posted_at = now()
   WHERE id = p_challan RETURNING * INTO c;
  PERFORM set_config('erp.challan_post', '', true);
  PERFORM set_config('erp.challan_stock', p_challan::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, recorded_by)
  SELECT d.piece_id, 'challan', today, -d.pieces, -d.weight_kg, 'main', b.rack_id, p_user
    FROM erp.delivery_challan_line d JOIN erp.stock_balance b ON b.piece_id = d.piece_id AND b.location = 'main' WHERE d.challan_id = p_challan;
  PERFORM set_config('erp.challan_stock', '', true);
  PERFORM erp.release_kept_piece(d.piece_id, 'Sent on challan ' || dn.formatted) FROM erp.delivery_challan_line d WHERE d.challan_id = p_challan;
  IF c.kind <> 'sale' AND NOT EXISTS (SELECT 1 FROM erp.delivery_challan_line d JOIN erp.sales_order_line l ON l.id = d.order_line_id WHERE d.challan_id = p_challan AND l.rate IS NOT NULL)
     AND erp.challan_extra_value(p_challan) = 0 THEN
    PERFORM erp.challan_extra_post(p_challan, NULL, p_user);
    RETURN c;   -- a free replacement, or the customer's material cut free: nothing to bill
  END IF;
  billing := coalesce((SELECT o.bill_address_id FROM erp.delivery_challan_line d JOIN erp.sales_order_line l ON l.id = d.order_line_id JOIN erp.sales_order o ON o.id = l.order_id
                        WHERE d.challan_id = p_challan ORDER BY d.line_no LIMIT 1),
                      (SELECT a.id FROM erp.address a WHERE a.customer_site_id = c.customer_site_id AND a.kind = 'billing' AND a.is_active ORDER BY a.is_default DESC, a.id LIMIT 1));
  PERFORM erp.claim_shared_number('challan_invoice', 'sales_invoice', dn.number, today, p_user, 'draft');
  PERFORM set_config('erp.invoice_from_challan', p_challan::text, true);
  INSERT INTO erp.sales_invoice (company_id, challan_id, number, invoice_date, customer_site_id, billing_address_id, delivery_address_id, inter_state, created_by)
  VALUES (c.company_id, c.id, c.number, today, c.customer_site_id, billing, c.delivery_address_id, erp.sales_inter_state(c.customer_site_id, c.delivery_address_id), p_user)
  RETURNING id INTO inv;
  FOR r IN SELECT d.*, sp.product_id, p.hsn_id, ol.unit AS ounit, ol.rate, ol.rate_basis FROM erp.delivery_challan_line d JOIN erp.stock_piece sp ON sp.id = d.piece_id JOIN erp.product p ON p.id = sp.product_id
             LEFT JOIN erp.sales_order_line ol ON ol.id = d.order_line_id WHERE d.challan_id = p_challan ORDER BY d.line_no LOOP
    IF r.rate IS NULL THEN CONTINUE; END IF;
    INSERT INTO erp.sales_invoice_line (invoice_id, line_no, challan_line_id, description, hsn_id, unit, quantity, length_mm, challan_kg, weight_kg, rate_basis, order_rate, rate)
    VALUES (inv, r.line_no, r.id, coalesce(r.print_grade || ' — ', '') || erp.product_label(r.product_id), r.hsn_id, coalesce(r.ounit, 'kg'),
            CASE WHEN r.ounit IN ('pcs', 'bar') THEN r.pieces WHEN r.ounit = 'm' THEN round(r.pieces * coalesce(r.length_mm, 0) / 1000, 3) ELSE r.weight_kg END,
            r.length_mm, r.weight_kg, r.weight_kg, r.rate_basis, r.rate, r.rate);
  END LOOP;
  PERFORM erp.challan_extra_post(p_challan, inv, p_user);
  -- JW12, I09: the machining or grinding of the pieces sent, from their own order line (never another customer's), and the
  -- cutting agreed on the line: per piece with the pieces sent, per cut or as a lump sum once, with the line's first challan.
  INSERT INTO erp.sales_invoice_charge (invoice_id, charge_id, amount, note, order_line_id)
  SELECT inv, p.charge_id, round(ol.mg_per_piece * x.pieces, 2), left(p.name || ', order line ' || ol.line_no || ' — ' || x.pieces || ' × ₹' || ol.mg_per_piece, 200), ol.id
    FROM (SELECT d.order_line_id, sum(d.pieces) AS pieces FROM erp.delivery_challan_line d WHERE d.challan_id = p_challan AND d.order_line_id IS NOT NULL GROUP BY d.order_line_id) x
    JOIN erp.sales_order_line ol ON ol.id = x.order_line_id JOIN erp.mg_process p ON p.id = ol.mg_process_id
   WHERE p.charge_id IS NOT NULL AND ol.mg_per_piece > 0
  UNION ALL
  SELECT inv, st.cut_charge_id, CASE ol.cut_basis WHEN 'per_piece' THEN round(ol.cut_rate * x.pieces, 2) ELSE ol.cut_amount END, 'Cutting, order line ' || ol.line_no, ol.id
    FROM (SELECT d.order_line_id, sum(d.pieces) AS pieces FROM erp.delivery_challan_line d WHERE d.challan_id = p_challan AND d.order_line_id IS NOT NULL GROUP BY d.order_line_id) x
    JOIN erp.sales_order_line ol ON ol.id = x.order_line_id JOIN erp.sales_settings st ON st.company_id = c.company_id
   WHERE st.cut_charge_id IS NOT NULL AND ol.cut_amount > 0
     AND (ol.cut_basis = 'per_piece' OR NOT EXISTS (SELECT 1 FROM erp.delivery_challan_line e JOIN erp.delivery_challan h ON h.id = e.challan_id
                                                     WHERE e.order_line_id = ol.id AND h.id <> p_challan AND h.kind = 'sale' AND h.status NOT IN ('draft', 'cancelled')));
  PERFORM set_config('erp.invoice_from_challan', '', true);
  RETURN c;
END $$;

CREATE OR REPLACE FUNCTION invoice_problems(p_invoice bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE i erp.sales_invoice; c erp.delivery_challan; cu erp.customer; out text[] := '{}'; back integer; t record; r record;
BEGIN
  SELECT * INTO i FROM erp.sales_invoice WHERE id = p_invoice;
  SELECT * INTO c FROM erp.delivery_challan WHERE id = i.challan_id;
  SELECT cu2.* INTO cu FROM erp.customer cu2 JOIN erp.customer_site s ON s.customer_id = cu2.id WHERE s.id = i.customer_site_id;
  SELECT invoice_back_days INTO back FROM erp.sales_settings WHERE company_id = i.company_id;
  IF cu.credit_hold THEN out := out || ('The customer is on credit hold: ' || coalesce(cu.credit_hold_reason, '') || ' (H03).'); END IF;
  IF EXISTS (SELECT 1 FROM erp.delivery_challan_line d JOIN erp.sales_order_line l ON l.id = d.order_line_id JOIN erp.sales_order o ON o.id = l.order_id WHERE d.challan_id = c.id AND o.status = 'held') THEN
    out := out || 'Its order is on hold (S13).'::text;
  END IF;
  IF i.invoice_date > erp.today_ist() THEN out := out || 'The invoice date is in the future (I06).'::text; END IF;
  IF i.invoice_date < c.challan_date THEN out := out || 'The invoice date is before the challan date (I06).'::text; END IF;
  IF i.invoice_date < erp.today_ist() - back THEN out := out || format('The invoice date is more than %s days back (I06).', back); END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.sales_invoice_line WHERE invoice_id = p_invoice) THEN out := out || 'The invoice has no lines.'::text; END IF;
  FOR r IN SELECT line_no, description FROM erp.sales_invoice_line_calc WHERE invoice_id = p_invoice AND gst_rate IS NULL LOOP
    out := out || format('Line %s (%s): its HSN has no verified GST rate — fix the HSN first (I13).', r.line_no, r.description);
  END LOOP;
  IF EXISTS (SELECT 1 FROM erp.sales_invoice_charge_calc WHERE invoice_id = p_invoice AND gst_rate IS NULL) THEN out := out || 'A charge’s SAC has no verified GST rate (I09).'::text; END IF;
  -- L19: above the e-way bill limit the number is entered first.
  IF c.eway_bill_no IS NULL AND (erp.invoice_totals(p_invoice)).grand_total > (SELECT CASE WHEN i.inter_state THEN eway_inter_limit ELSE eway_intra_limit END FROM erp.sales_settings WHERE company_id = i.company_id) THEN
    out := out || 'The invoice is above the e-way bill limit: enter the e-way bill number on the challan (L19).'::text;
  END IF;
  -- JW12: a line with machining or grinding is invoiced with its charge; the process needs its charge (with its SAC).
  FOR r IN SELECT DISTINCT ol.line_no, p.name FROM erp.delivery_challan_line d JOIN erp.sales_order_line ol ON ol.id = d.order_line_id JOIN erp.mg_process p ON p.id = ol.mg_process_id
            WHERE d.challan_id = c.id AND p.charge_id IS NULL LOOP
    out := out || format('Order line %s has %s: choose that process''s charge (with its SAC) in Sales settings, so it is invoiced (JW12).', r.line_no, r.name);
  END LOOP;
  IF (SELECT cut_charge_id FROM erp.sales_settings WHERE company_id = i.company_id) IS NULL
     AND EXISTS (SELECT 1 FROM erp.delivery_challan_line d JOIN erp.sales_order_line ol ON ol.id = d.order_line_id WHERE d.challan_id = c.id AND ol.cut_amount > 0) THEN
    out := out || 'The order has a cutting charge: choose the charge (with its SAC) for cutting in Sales settings, so it is invoiced (I09).'::text;
  END IF;
  RETURN out;
END $$;

SELECT erp.enable_audit('job_work_order');
SELECT erp.enable_audit('job_work_challan');
SELECT erp.enable_audit('job_work_challan_line');
GRANT SELECT, INSERT, UPDATE ON job_work_order, job_work_challan, job_work_challan_line TO erp_app;
GRANT SELECT ON job_work_to_order, job_work_at_vendor TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
