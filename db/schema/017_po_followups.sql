-- =============================================================================
-- SUMAN STEELS ERP — step 2r1, Phase 3a follow-ups (owner's answers of 12 Nov 2026)
--   * O13/O10: a draft purchase order may be sent to the vendor before its rates are final ("As negotiated" or
--     "Through broker"). The first draft send gives it a permanent draft reference DPO/26-27/0001 (gap-free, never
--     reused); every draft send is recorded; the draft may be changed and sent again. Rates are entered before
--     Confirm, which works as before (O03 checks, the PO number, O04 at Confirm). N04 (step 3b) may receive
--     against a sent draft: the reference is ready.
--   * O03: orders to unregistered suppliers in India are allowed (no GSTIN). Overseas stays refused.
--     Their tax (reverse charge) waits for the CA [PENDING Q-2r1-RCM].
--   * O04: an Owner's own order above the limit is approved by his Confirm (or revision); still in the log.
--   * O06: a holiday list kept by the Owners; the next working day skips Sundays and these holidays.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Draft reference series: DPO/26-27/0001, restarts every 1 April (like PO)
-- -----------------------------------------------------------------------------
INSERT INTO number_series (key, name, prefix_pattern, restarts_yearly, padding, max_length, document_types, sort_order)
VALUES ('purchase_order_draft', 'Draft purchase order (sent before the rate is final)', 'DPO/{fy}/', true, 4, 16, ARRAY['purchase_order_draft'], 21);

ALTER TABLE purchase_order
  ADD COLUMN draft_number text CONSTRAINT purchase_order_draft_number_key UNIQUE,
  ADD COLUMN draft_document_number_id bigint REFERENCES document_number,
  ADD COLUMN draft_rate_wording text CONSTRAINT purchase_order_draft_rate_wording_check CHECK (draft_rate_wording IN ('as_negotiated', 'through_broker')),
  ADD CONSTRAINT purchase_order_draft_numbered CHECK ((draft_number IS NULL) = (draft_document_number_id IS NULL)
                                                      AND (draft_number IS NULL OR draft_rate_wording IS NOT NULL));

ALTER TABLE purchase_order_send
  ADD COLUMN draft boolean NOT NULL DEFAULT false;

-- -----------------------------------------------------------------------------
-- 2. O04: an Owner's own Confirm (or revision) of an order above the limit counts as his approval
-- -----------------------------------------------------------------------------
CREATE FUNCTION po_owner_confirms(n erp.purchase_order, o erp.purchase_order) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT erp.actor_id() IS NOT NULL AND n.approved_by = erp.actor_id() AND n.approved_at IS NOT NULL
     AND erp.user_may(erp.actor_id(), 'purchase.order.approve')
     AND ((o.status = 'draft' AND n.status = 'confirmed') OR n.revision = o.revision + 1)
$$;

-- -----------------------------------------------------------------------------
-- 3. The order's guard: as in 015, with the draft reference, the draft's vendor and the Owner's own Confirm
-- -----------------------------------------------------------------------------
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
    approving := OLD.approval = 'pending' AND NEW.approval = 'approved' AND NEW.revision = OLD.revision AND NEW.status = OLD.status;
    IF approving THEN
      PERFORM erp.require_actor('purchase.order.approve', 'approve a purchase order above the value limit');
      IF (to_jsonb(NEW) - 'approval' - 'approved_by' - 'approved_at' - 'approval_note' - 'row_version')
         IS DISTINCT FROM (to_jsonb(OLD) - 'approval' - 'approved_by' - 'approved_at' - 'approval_note' - 'row_version') THEN
        RAISE EXCEPTION 'An approval changes nothing else on the order' USING ERRCODE = 'restrict_violation';
      END IF;
    ELSE
      PERFORM erp.require_actor('purchase.order.create', 'change a purchase order');
      -- 2r1 (owner, 12 Nov 2026): an Owner who confirms or revises an order above the limit approves it in the
      -- same step; nobody else does (O04).
      IF NEW.approval = 'approved' AND OLD.approval <> 'approved' AND NOT erp.po_owner_confirms(NEW, OLD) THEN
        RAISE EXCEPTION 'Only an Owner''s approval of a pending order makes it approved (O04)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    IF OLD.status IN ('cancelled', 'short_closed', 'closed') AND (to_jsonb(NEW) - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version') THEN
      RAISE EXCEPTION 'A % order never changes', replace(OLD.status, '_', '-') USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = OLD.id AND received_qty > 0) THEN
      RAISE EXCEPTION 'Something has already been received against this order: it cannot be cancelled (O11)' USING ERRCODE = 'restrict_violation';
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
      IF NEW.status = 'cancelled' AND EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = OLD.id AND received_qty > 0) THEN
        RAISE EXCEPTION 'Something has already been received against this order: it cannot be cancelled (O11)' USING ERRCODE = 'restrict_violation';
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

-- -----------------------------------------------------------------------------
-- 4. Unregistered suppliers (O03) and draft sends (O10)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION vendor_po_problem(p_vendor bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v record; types text;
BEGIN
  SELECT x.*, (SELECT r.code || ' ' || r.legal_name FROM erp.vendor r WHERE r.id = x.replaced_by_id) AS replaced_by
    INTO v FROM erp.vendor x WHERE x.id = p_vendor;
  IF v.id IS NULL THEN RETURN 'Choose a vendor.'; END IF;
  IF v.replaced_by IS NOT NULL THEN
    RETURN format('Vendor %s %s is replaced by %s: use that vendor (V06).', v.code, v.legal_name, v.replaced_by);
  END IF;
  IF v.status <> 'active' THEN
    RETURN format('Vendor %s %s is %s: it cannot be used on a new purchase order (V06).', v.code, v.legal_name, v.status);
  END IF;
  IF v.purchase_hold THEN
    RETURN format('Vendor %s %s is on purchase hold (%s): no new purchase order until the hold is released (V09).', v.code, v.legal_name, v.purchase_hold_reason);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM unnest(v.type_ids) t JOIN erp.list_entry e ON e.id = t WHERE 'material_purchase' = ANY (e.uses)) THEN
    SELECT string_agg(e.name, ', ' ORDER BY e.name) INTO types FROM unnest(v.type_ids) t JOIN erp.list_entry e ON e.id = t;
    RETURN format('Vendor %s %s is a %s: only a vendor type marked “material purchase” may be used on a purchase order (V05).', v.code, v.legal_name, types);
  END IF;
  -- [PENDING Q-3a-3] imports (customs, currency) wait for the owner's answers Q-2a2-10 and Q-2a2-11.
  -- 2r1 (owner, 12 Nov 2026): unregistered suppliers in India are used; they have no GSTIN to check. Their tax
  -- (reverse charge) waits for the CA [PENDING Q-2r1-RCM]: no tax rule changes now.
  IF v.is_overseas THEN
    RETURN format('Vendor %s %s is overseas: purchase orders for imports wait for the owner''s answers on customs and currency (Q-2a2-10, Q-2a2-11).', v.code, v.legal_name);
  END IF;
  IF NOT v.is_unregistered AND (v.gstin IS NULL OR NOT erp.gstin_is_valid(v.gstin)) THEN
    RETURN format('Vendor %s %s has no valid GSTIN: a registered vendor needs a valid GSTIN (O03).', v.code, v.legal_name);
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION purchase_order_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o erp.purchase_order;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A % is kept as it was: it is never changed or deleted', replace(TG_TABLE_NAME, '_', ' ') USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('purchase.order.create', 'record this on a purchase order');
  SELECT * INTO o FROM erp.purchase_order WHERE id = NEW.po_id;
  IF TG_TABLE_NAME = 'purchase_order_send' AND coalesce((to_jsonb(NEW)->>'draft')::boolean, false) THEN
    -- 2r1: a draft sent before its rates are final (owner, 12 Nov 2026) — to a usable vendor, with its DPO reference.
    IF o.status <> 'draft' THEN
      RAISE EXCEPTION 'Only a draft is sent as a draft; a confirmed order is sent as the order (O10)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF o.draft_number IS NULL THEN
      RAISE EXCEPTION 'A draft sent to the vendor has its draft reference (DPO)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF erp.vendor_po_problem(o.vendor_id) IS NOT NULL THEN
      RAISE EXCEPTION '%', erp.vendor_po_problem(o.vendor_id) USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = o.id) THEN
      RAISE EXCEPTION 'A draft sent to the vendor has at least one line' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.revision <> 0 THEN
      RAISE EXCEPTION 'A draft has no revisions' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF TG_TABLE_NAME = 'purchase_order_send' THEN
    IF o.status NOT IN ('confirmed', 'sent', 'partially_received', 'received') THEN
      RAISE EXCEPTION 'Only a confirmed order is sent to the vendor (O10)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF o.approval = 'pending' THEN
      RAISE EXCEPTION 'This order waits for an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.revision <> o.revision THEN
      RAISE EXCEPTION 'The order sent is its latest revision' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    IF NEW.revision <> o.revision OR NOT erp.po_marked('po_revision', o.id) THEN
      RAISE EXCEPTION 'An earlier version is kept only when the order is revised (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 5. O06: public holidays, kept by the Owners (company.settings); never deleted, deactivated with a reason
-- -----------------------------------------------------------------------------
CREATE TABLE public_holiday (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id     smallint NOT NULL REFERENCES company,
  holiday_date   date NOT NULL,
  name           text NOT NULL CONSTRAINT public_holiday_name_check CHECK (btrim(name) <> '' AND length(name) <= 100),
  is_active      boolean NOT NULL DEFAULT true,
  status_reason  text CONSTRAINT public_holiday_reason_length CHECK (length(status_reason) <= 300),
  created_by     bigint REFERENCES app_user,
  created_at     timestamptz NOT NULL DEFAULT now(),
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT public_holiday_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> '')
);
CREATE UNIQUE INDEX public_holiday_date_uq ON public_holiday (company_id, holiday_date) WHERE is_active;

CREATE FUNCTION public_holiday_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('company.settings', 'keep the holiday list');
  IF TG_OP = 'UPDATE' AND (NEW.company_id, NEW.holiday_date, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.company_id, OLD.holiday_date, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'A holiday''s date never changes — deactivate it and add the right day' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER public_holiday_guard BEFORE INSERT OR UPDATE ON public_holiday FOR EACH ROW EXECUTE FUNCTION public_holiday_guard();
CREATE TRIGGER public_holiday_no_delete BEFORE DELETE ON public_holiday FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_public_holiday_row_version BEFORE UPDATE ON public_holiday FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- The next working day: skips Sundays and the active holidays (it reads the list, so it is STABLE now).
CREATE OR REPLACE FUNCTION next_working_day(p_from date) RETURNS date LANGUAGE plpgsql STABLE AS $$
DECLARE d date := p_from + 1;
BEGIN
  WHILE extract(isodow FROM d) = 7 OR EXISTS (SELECT 1 FROM erp.public_holiday h WHERE h.holiday_date = d AND h.is_active) LOOP
    d := d + 1;
  END LOOP;
  RETURN d;
END $$;

-- -----------------------------------------------------------------------------
-- 6. Activity log and privileges
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('public_holiday');
GRANT SELECT, INSERT, UPDATE ON public_holiday TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE public_holiday_id_seq TO erp_app;
