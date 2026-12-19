-- =============================================================================
-- 034 — Customer complaints, returned material and replacement challans (Phase 5c)
--
-- Rules: docs/blueprint/Operations.md MC01–MC03 (the prototype's twelve resolution cases kept); Sales K01, K05, K06, L16,
-- L20. Links: a complaint is raised against a posted invoice (or its challan), or by itself when the customer reports a
-- shortage on delivery (L20). Material that comes back is received into "Returned — QC" (K06); the inspection decides it
-- goes back to Main stock or is scrapped. The credit note is made only after the inspection (MC02); the replacement goes
-- on a challan made from the complaint, free of charge (MC03). The complaint closes with its root cause and its profit
-- or loss.
-- Changes to merged objects: stock_movement gets the place 'returned_qc' and the kind 'complaint'; the stock guard and
-- the place words are replaced; challan_post makes an invoice only for a challan with something to bill; sales credit
-- notes and challans may name their complaint. Every earlier row still passes.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- The twelve resolution cases (MC01: "Keep" — as in the prototype). A list, so a name is easy to change.
CREATE TABLE complaint_case (
  code        text PRIMARY KEY CONSTRAINT complaint_case_code_check CHECK (code ~ '^C[0-9]{1,2}$'),
  title       text NOT NULL,
  steps       text NOT NULL,
  sort_order  smallint NOT NULL
);
INSERT INTO complaint_case (code, title, steps, sort_order) VALUES
  ('C1', 'Scrap · vendor refuses a debit note · free replacement to the customer', 'Material to scrap; free replacement cut and sent; loss borne by us', 1),
  ('C2', 'Material reusable · customer still wants a free replacement', 'Material back to stock; free replacement cut and sent', 2),
  ('C3', 'Scrap · vendor accepts a debit note · customer cancels the order', 'Material to scrap; debit note to the vendor; no replacement; order closed', 3),
  ('C4', 'Replacement from the same vendor', 'Debit note to the vendor; replacement received, cut and sent', 4),
  ('C5', 'Replacement from a different vendor', 'Debit note to the first vendor; purchase from the new vendor; cut and sent', 5),
  ('C6', 'Material reusable · no replacement · credit note to the customer', 'Material back to stock; credit note', 6),
  ('C7', 'Replacement heavier than the original · extra invoice for the difference', 'Replacement sent; the extra kg invoiced', 7),
  ('C8', 'Replacement lighter than the original · credit note for the difference', 'Replacement sent; credit note for the short kg', 8),
  ('C9', 'Customer never returns the original · replacement invoiced in full', 'Replacement sent and invoiced', 9),
  ('C10', 'Hold for inspection', 'Material on QC hold; inspection note; await the decision', 10),
  ('C11', 'Rework', 'Rework job (grinding, machining); inspected; back to stock or sent again', 11),
  ('C12', 'Weight dispute', 'Weight verified; credit or debit note for the difference', 12);

CREATE TABLE complaint (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id         smallint NOT NULL REFERENCES company,
  customer_site_id   bigint NOT NULL REFERENCES customer_site,
  invoice_id         bigint REFERENCES sales_invoice,
  challan_id         bigint REFERENCES delivery_challan,
  source             text NOT NULL DEFAULT 'customer' CONSTRAINT complaint_source_check CHECK (source IN ('customer', 'delivery_shortage')),   -- L20
  kind               text NOT NULL CONSTRAINT complaint_kind_check CHECK (kind IN ('quality', 'short_weight', 'wrong_size', 'wrong_grade', 'damage', 'other')),
  description        text NOT NULL CONSTRAINT complaint_description_check CHECK (btrim(description) <> '' AND length(description) <= 1000),
  reported_on        date NOT NULL,
  status             text NOT NULL DEFAULT 'open' CONSTRAINT complaint_status_check CHECK (status IN ('open', 'inspected', 'closed', 'cancelled')),
  decision           text CONSTRAINT complaint_decision_check CHECK (decision IN ('accepted', 'rejected')),   -- MC02: the inspection's decision
  inspection_note    text CONSTRAINT complaint_inspection_check CHECK (length(inspection_note) <= 1000),
  inspected_by       bigint REFERENCES app_user,
  inspected_at       timestamptz,
  case_code          text REFERENCES complaint_case,                            -- MC01
  extra_cost         numeric(14,2) NOT NULL DEFAULT 0 CONSTRAINT complaint_cost_check CHECK (extra_cost >= 0),          -- freight, rework …
  vendor_recovery    numeric(14,2) NOT NULL DEFAULT 0 CONSTRAINT complaint_recovery_check CHECK (vendor_recovery >= 0), -- what a vendor's debit note recovers
  root_cause         text CONSTRAINT complaint_root_check CHECK (length(root_cause) <= 500),
  status_reason      text CONSTRAINT complaint_reason_check CHECK (length(status_reason) <= 300),
  created_by         bigint NOT NULL REFERENCES app_user,
  created_at         timestamptz NOT NULL DEFAULT now(),
  closed_by          bigint REFERENCES app_user,
  closed_at          timestamptz,
  row_version        bigint NOT NULL DEFAULT 1,
  CONSTRAINT complaint_inspected CHECK (status IN ('open', 'cancelled') OR (decision IS NOT NULL AND inspected_at IS NOT NULL)),
  CONSTRAINT complaint_closed CHECK (status <> 'closed' OR (btrim(coalesce(root_cause, '')) <> '' AND case_code IS NOT NULL AND closed_at IS NOT NULL))
);
CREATE INDEX complaint_site_ix ON complaint (customer_site_id);

-- K06: the pieces that came back, and what the inspection did with each.
CREATE TABLE complaint_return (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  complaint_id  bigint NOT NULL REFERENCES complaint,
  piece_id      bigint NOT NULL REFERENCES stock_piece,
  pieces        integer NOT NULL CONSTRAINT complaint_return_pieces_check CHECK (pieces >= 1),
  weight_kg     numeric(14,3) NOT NULL CONSTRAINT complaint_return_weight_check CHECK (weight_kg > 0),
  rack_id       bigint NOT NULL REFERENCES rack,
  outcome       text CONSTRAINT complaint_return_outcome_check CHECK (outcome IN ('to_stock', 'scrap')),
  received_by   bigint NOT NULL REFERENCES app_user,
  received_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT complaint_return_uq UNIQUE (complaint_id, piece_id)
);

ALTER TABLE sales_credit_note ADD COLUMN complaint_id bigint REFERENCES complaint;   -- K01
ALTER TABLE delivery_challan  ADD COLUMN complaint_id bigint REFERENCES complaint;   -- MC03

-- Stock: the place "Returned — QC" and the movements a complaint writes.
ALTER TABLE stock_movement
  ADD COLUMN complaint_id bigint REFERENCES complaint,
  DROP CONSTRAINT stock_movement_location_check,
  DROP CONSTRAINT stock_movement_kind_check,
  DROP CONSTRAINT stock_movement_source;
ALTER TABLE stock_movement
  ADD CONSTRAINT stock_movement_location_check CHECK (location IN ('main', 'qc_hold', 'samples', 'rejected', 'returned_qc')),
  ADD CONSTRAINT stock_movement_kind_check CHECK (kind IN ('receipt', 'opening', 'qc', 'return', 'reversal', 'sale', 'cut', 'cut_piece', 'transfer', 'challan', 'adjust', 'move', 'complaint')),
  ADD CONSTRAINT stock_movement_source CHECK ((kind = 'receipt') = (grn_id IS NOT NULL) AND (kind = 'opening') = (opening_batch_id IS NOT NULL)
                                              AND (kind = 'qc') = (qc_mark_id IS NOT NULL) AND (kind = 'return') = (vendor_return_id IS NOT NULL)
                                              AND (kind = 'reversal') = (grn_reversal_id IS NOT NULL) AND (kind IN ('cut', 'cut_piece')) = (cutting_job_id IS NOT NULL)
                                              AND (kind = 'adjust') = (stock_adjustment_id IS NOT NULL) AND (kind = 'move') = (rack_move_id IS NOT NULL)
                                              AND (kind = 'complaint') = (complaint_id IS NOT NULL));

CREATE OR REPLACE FUNCTION stock_location_label(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p WHEN 'main' THEN 'Main stock' WHEN 'qc_hold' THEN 'QC hold' WHEN 'samples' THEN 'Samples'
                WHEN 'rejected' THEN 'Rejected — return to vendor' WHEN 'returned_qc' THEN 'Returned — QC' END
$$;
CREATE OR REPLACE FUNCTION stock_location_phrase(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p WHEN 'main' THEN 'in Main stock' WHEN 'qc_hold' THEN 'on QC hold' WHEN 'samples' THEN 'a sample'
                WHEN 'rejected' THEN 'rejected (to return to the vendor)' WHEN 'returned_qc' THEN 'returned by the customer, waiting for inspection' ELSE p END
$$;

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
          OR (NEW.kind = 'move' AND erp.po_marked('rack_move', NEW.rack_move_id))
          OR (NEW.kind = 'complaint' AND erp.po_marked('complaint_stock', NEW.complaint_id))) THEN
    RAISE EXCEPTION 'A stock movement is written only by the document that causes it' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- Rules of a complaint
-- -----------------------------------------------------------------------------
CREATE FUNCTION may_complaint(p_user bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT p_user IS NULL OR erp.user_may(p_user, 'sales.order.create') OR erp.user_may(p_user, 'sales.delivery.create') OR erp.user_may(p_user, 'sales.invoice.create')
$$;

CREATE FUNCTION complaint_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id();
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A complaint is never deleted: cancel it with a reason' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT erp.may_complaint(a) AND NOT erp.sales_marked('challan_shortage', NEW.challan_id) THEN
      RAISE EXCEPTION 'You do not have permission to record a complaint' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status <> 'open' THEN RAISE EXCEPTION 'A complaint starts open' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.invoice_id IS NOT NULL AND (SELECT status FROM erp.sales_invoice WHERE id = NEW.invoice_id) <> 'posted' THEN
      RAISE EXCEPTION 'A complaint is raised against a posted invoice (K01)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('closed', 'cancelled') THEN RAISE EXCEPTION 'A % complaint never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF (NEW.customer_site_id, NEW.created_by, NEW.company_id) IS DISTINCT FROM (OLD.customer_site_id, OLD.created_by, OLD.company_id) THEN
    RAISE EXCEPTION 'A complaint stays with its customer' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'inspected' AND OLD.status = 'open' THEN
    IF NOT (a IS NULL OR erp.user_may(a, 'qc.mark') OR erp.user_is_owner(a)) THEN
      RAISE EXCEPTION 'The inspection decision is given by quality (QC) or an Owner (MC02)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.decision IS NULL OR btrim(coalesce(NEW.inspection_note, '')) = '' THEN RAISE EXCEPTION 'Give the decision and what the inspection found (MC02)' USING ERRCODE = 'restrict_violation'; END IF;
    NEW.inspected_by := a; NEW.inspected_at := now();
  ELSIF NEW.status = 'closed' THEN
    IF OLD.status <> 'inspected' THEN RAISE EXCEPTION 'A complaint is closed after its inspection' USING ERRCODE = 'restrict_violation'; END IF;
    IF EXISTS (SELECT 1 FROM erp.complaint_return WHERE complaint_id = OLD.id AND outcome IS NULL) THEN
      RAISE EXCEPTION 'Decide every returned piece (back to stock or scrap) before closing (K06)' USING ERRCODE = 'restrict_violation';
    END IF;
    NEW.closed_by := a; NEW.closed_at := now();
  ELSIF NEW.status = 'cancelled' AND btrim(coalesce(NEW.status_reason, '')) = '' THEN
    RAISE EXCEPTION 'Give a reason for cancelling the complaint' USING ERRCODE = 'restrict_violation';
  ELSIF NEW.status = 'cancelled' AND EXISTS (SELECT 1 FROM erp.complaint_return WHERE complaint_id = OLD.id) THEN
    RAISE EXCEPTION 'Material has come back on this complaint: decide it and close the complaint instead' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT erp.may_complaint(a) AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'You do not have permission to change a complaint' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER complaint_guard BEFORE INSERT OR UPDATE OR DELETE ON complaint FOR EACH ROW EXECUTE FUNCTION complaint_guard();
CREATE TRIGGER zz_complaint_row_version BEFORE UPDATE ON complaint FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER complaint_return_no_delete BEFORE DELETE ON complaint_return FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- K06: material comes back into "Returned — QC" on the customer's complaint: the pieces it was sent as.
CREATE FUNCTION complaint_receive(p_complaint bigint, p_piece bigint, p_kg numeric, p_rack bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE c erp.complaint; sent integer;
BEGIN
  SELECT * INTO c FROM erp.complaint WHERE id = p_complaint FOR UPDATE;
  IF c.status NOT IN ('open', 'inspected') THEN RAISE EXCEPTION 'This complaint is %', c.status USING ERRCODE = 'restrict_violation'; END IF;
  -- Only a piece sent to this customer comes back on its complaint.
  SELECT coalesce(sum(d.pieces), 0) INTO sent FROM erp.delivery_challan_line d JOIN erp.delivery_challan h ON h.id = d.challan_id
   WHERE d.piece_id = p_piece AND h.customer_site_id = c.customer_site_id AND h.status NOT IN ('draft', 'cancelled');
  IF sent = 0 THEN RAISE EXCEPTION 'That piece was never sent to this customer (K05)' USING ERRCODE = 'restrict_violation'; END IF;
  IF EXISTS (SELECT 1 FROM erp.complaint_return WHERE piece_id = p_piece AND complaint_id = p_complaint) THEN
    RAISE EXCEPTION 'That piece has already come back on this complaint' USING ERRCODE = 'restrict_violation';
  END IF;
  INSERT INTO erp.complaint_return (complaint_id, piece_id, pieces, weight_kg, rack_id, received_by) VALUES (p_complaint, p_piece, sent, p_kg, p_rack, p_user);
  PERFORM set_config('erp.complaint_stock', p_complaint::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, complaint_id, recorded_by)
  VALUES (p_piece, 'complaint', erp.today_ist(), sent, p_kg, 'returned_qc', p_rack, p_complaint, p_user);
  PERFORM set_config('erp.complaint_stock', '', true);
END $$;

-- K06: after the inspection each returned piece goes back to Main stock or is scrapped.
CREATE FUNCTION complaint_return_decide(p_return bigint, p_outcome text, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r erp.complaint_return; c erp.complaint;
BEGIN
  SELECT * INTO r FROM erp.complaint_return WHERE id = p_return FOR UPDATE;
  SELECT * INTO c FROM erp.complaint WHERE id = r.complaint_id;
  IF c.status <> 'inspected' THEN RAISE EXCEPTION 'The returned material is decided after the inspection (MC02)' USING ERRCODE = 'restrict_violation'; END IF;
  IF r.outcome IS NOT NULL THEN RAISE EXCEPTION 'This piece is already decided' USING ERRCODE = 'restrict_violation'; END IF;
  IF p_outcome NOT IN ('to_stock', 'scrap') THEN RAISE EXCEPTION 'Back to stock or scrap' USING ERRCODE = 'restrict_violation'; END IF;
  IF p_user IS NOT NULL AND NOT (erp.user_may(p_user, 'qc.mark') OR erp.user_is_owner(p_user)) THEN
    RAISE EXCEPTION 'Quality (QC) or an Owner decides the returned material' USING ERRCODE = 'restrict_violation';
  END IF;
  UPDATE erp.complaint_return SET outcome = p_outcome WHERE id = p_return;
  PERFORM set_config('erp.complaint_stock', c.id::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, complaint_id, recorded_by)
  VALUES (r.piece_id, 'complaint', erp.today_ist(), -r.pieces, -r.weight_kg, 'returned_qc', r.rack_id, c.id, p_user);
  IF p_outcome = 'to_stock' THEN
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, complaint_id, recorded_by)
    VALUES (r.piece_id, 'complaint', erp.today_ist(), r.pieces, r.weight_kg, 'main', r.rack_id, c.id, p_user);
  END IF;
  PERFORM set_config('erp.complaint_stock', '', true);
END $$;
CREATE OR REPLACE FUNCTION complaint_return_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'outcome') IS DISTINCT FROM (to_jsonb(OLD) - 'outcome') OR OLD.outcome IS NOT NULL THEN
    RAISE EXCEPTION 'A returned piece only gets its outcome, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER complaint_return_guard BEFORE UPDATE ON complaint_return FOR EACH ROW EXECUTE FUNCTION complaint_return_guard();

-- MC02: a credit note on a complaint only after the inspection accepted it.
CREATE FUNCTION credit_note_complaint_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c erp.complaint;
BEGIN
  IF NEW.complaint_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO c FROM erp.complaint WHERE id = NEW.complaint_id;
  IF c.status <> 'inspected' OR c.decision <> 'accepted' THEN
    RAISE EXCEPTION 'The credit note is made only after the inspection accepted the complaint (MC02)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF c.invoice_id IS DISTINCT FROM NEW.invoice_id THEN RAISE EXCEPTION 'The credit note is made from the complaint''s invoice (K05)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER credit_note_complaint_check BEFORE INSERT ON sales_credit_note FOR EACH ROW EXECUTE FUNCTION credit_note_complaint_check();

-- MC03: a replacement challan is made from an accepted complaint of the same customer.
CREATE FUNCTION challan_complaint_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c erp.complaint;
BEGIN
  IF NEW.kind = 'replacement' AND NEW.complaint_id IS NULL THEN RAISE EXCEPTION 'A replacement challan is made from its complaint (MC03)' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.complaint_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO c FROM erp.complaint WHERE id = NEW.complaint_id;
  IF c.status <> 'inspected' OR c.decision <> 'accepted' OR c.customer_site_id <> NEW.customer_site_id THEN
    RAISE EXCEPTION 'A replacement goes only on an accepted complaint of the same customer (MC03)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER challan_complaint_check BEFORE INSERT ON delivery_challan FOR EACH ROW EXECUTE FUNCTION challan_complaint_check();

-- MC03: posting a challan makes an invoice only when it has something to bill (a free replacement has no invoice); the
-- number is still the shared one (L05). Otherwise exactly as in 026.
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
  IF c.kind <> 'sale' AND NOT EXISTS (SELECT 1 FROM erp.delivery_challan_line d JOIN erp.sales_order_line l ON l.id = d.order_line_id WHERE d.challan_id = p_challan AND l.rate IS NOT NULL) THEN
    RETURN c;   -- a free replacement: nothing to bill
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
  PERFORM set_config('erp.invoice_from_challan', '', true);
  RETURN c;
END $$;

-- MC01: the complaint's money — credit notes, the value of free replacement material and extra costs, less what a vendor
-- recovers. Negative = a loss.
CREATE FUNCTION complaint_result(p_complaint bigint, OUT credit numeric, OUT replacement numeric, OUT extra numeric, OUT recovery numeric, OUT net numeric) LANGUAGE sql STABLE AS $$
  SELECT x.credit, x.replacement, c.extra_cost, c.vendor_recovery, c.vendor_recovery - x.credit - x.replacement - c.extra_cost
    FROM erp.complaint c CROSS JOIN LATERAL (
      SELECT coalesce((SELECT sum((erp.credit_note_totals(n.id)).taxable) FROM erp.sales_credit_note n WHERE n.complaint_id = c.id AND n.status = 'posted'), 0.00) AS credit,
             coalesce((SELECT sum(round(d.weight_kg * sp.value / sp.weight_kg, 2)) FROM erp.delivery_challan h JOIN erp.delivery_challan_line d ON d.challan_id = h.id
                         JOIN erp.stock_piece sp ON sp.id = d.piece_id WHERE h.complaint_id = c.id AND h.status NOT IN ('draft', 'cancelled') AND sp.value IS NOT NULL), 0.00) AS replacement) x
   WHERE c.id = p_complaint
$$;

SELECT erp.enable_audit('complaint');
SELECT erp.enable_audit('complaint_return');
GRANT SELECT ON complaint_case TO erp_app;
GRANT SELECT, INSERT, UPDATE ON complaint, complaint_return TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
