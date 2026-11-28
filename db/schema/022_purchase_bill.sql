-- =============================================================================
-- 022 — Purchase bill, freight and landed cost, approvals and corrections, debit notes (Phase 3c)
--
-- Rules: docs/blueprint/Purchase.md B01–B14, F01–F05, A01–A05, D01–D04 (Masters G11, G13, T04, T05, V11).
-- Reuses: number series 'purchase_bill' (PV/) and 'purchase_debit_note' (DN/) from 004; permissions
-- purchase.bill.create / purchase.bill.approve from 003; po_line_amount, gst_split (015); charge (001);
-- freight_contract (001); stock_piece, grn (020, 021). Nothing already merged is changed except one new
-- column on purchase_settings.
-- Not here: payments and TDS (Phase 4), Tally (Phase 6), month locking (A05, settled in the Money group: the
-- financial year close of 004 already refuses a number in a closed year).
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- F05: "more than the estimate by over a limit you set (say 10%): the Owner approves". [PENDING F05-limit] the
-- owner sets the real percentage in Settings; 10 is his own example.
ALTER TABLE purchase_settings ADD COLUMN transporter_bill_limit_pct numeric(5,2) NOT NULL DEFAULT 10.00
  CONSTRAINT purchase_settings_transporter_limit_check CHECK (transporter_bill_limit_pct BETWEEN 0 AND 100);

-- -----------------------------------------------------------------------------
-- 1. Small helpers
-- -----------------------------------------------------------------------------
-- Today in India: the database may run in UTC, where "today" is still yesterday until 5:30 in the morning.
CREATE FUNCTION today_ist() RETURNS date LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date $$;

-- A bar counts for the cost of a bill unless it was rejected and returned (F03).
CREATE FUNCTION piece_billable(p_piece bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT NOT EXISTS (SELECT 1 FROM erp.stock_movement WHERE piece_id = p_piece AND kind IN ('return', 'reversal'))
     AND coalesce(erp.piece_location(p_piece), 'main') <> 'rejected'
$$;

-- Kilograms of a GRN line that were accepted into stock (F03) and all that arrived.
CREATE FUNCTION grn_line_kg(p_grn_line bigint, OUT accepted numeric, OUT gross numeric) LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(p.weight_kg) FILTER (WHERE erp.piece_billable(p.id)), 0.000), coalesce(sum(p.weight_kg), 0.000)
    FROM erp.stock_piece p WHERE p.grn_line_id = p_grn_line
$$;

CREATE FUNCTION grn_kg(p_grn bigint, OUT accepted numeric, OUT gross numeric) LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(k.accepted), 0.000), coalesce(sum(k.gross), 0.000)
    FROM erp.grn_line l CROSS JOIN LATERAL erp.grn_line_kg(l.id) k WHERE l.grn_id = p_grn
$$;

-- -----------------------------------------------------------------------------
-- 2. The purchase bill (B01–B14, A01–A04)
-- -----------------------------------------------------------------------------
CREATE TABLE purchase_bill (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT purchase_bill_number_key UNIQUE,            -- PV/26-27/0001, at posting (B09)
  document_number_id  bigint REFERENCES document_number,
  kind                text NOT NULL CONSTRAINT purchase_bill_kind_check CHECK (kind IN ('material', 'expense')),   -- B01
  vendor_id           bigint NOT NULL REFERENCES vendor,
  vendor_invoice_no   text NOT NULL CONSTRAINT purchase_bill_invoice_no_check CHECK (btrim(vendor_invoice_no) <> '' AND length(vendor_invoice_no) <= 40),
  invoice_key         text GENERATED ALWAYS AS (upper(regexp_replace(vendor_invoice_no, '\s', '', 'g'))) STORED,   -- B08
  invoice_date        date NOT NULL,
  invoice_fy          text GENERATED ALWAYS AS (financial_year_label(invoice_date)) STORED,
  bill_date           date NOT NULL,                                              -- the voucher date: the day it was made, then the day it was posted
  due_date            date NOT NULL,                                              -- B10: compulsory
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT purchase_bill_status_check CHECK (status IN ('draft', 'submitted', 'posted', 'cancelled')),   -- A01
  supply_state        char(2) NOT NULL REFERENCES gst_state,                      -- B06: the state code of the supplier
  inter_state         boolean NOT NULL,                                           -- set by the guard from our state and supply_state
  gst_override_by     bigint REFERENCES app_user,                                 -- B06: Owner only
  gst_override_reason text CONSTRAINT purchase_bill_override_reason_check CHECK (length(gst_override_reason) >= 8 AND length(gst_override_reason) <= 300),
  transporter_id      bigint REFERENCES vendor,                                   -- A04: may be amended after posting
  lr_no               text CONSTRAINT purchase_bill_lr_check CHECK (length(lr_no) <= 40),
  vehicle_no          text CONSTRAINT purchase_bill_vehicle_check CHECK (length(vehicle_no) <= 20),
  remarks             text CONSTRAINT purchase_bill_remarks_check CHECK (length(remarks) <= 500),
  return_note         text CONSTRAINT purchase_bill_return_note_check CHECK (length(return_note) <= 300),   -- A02: why it came back
  status_reason       text CONSTRAINT purchase_bill_status_reason_check CHECK (length(status_reason) <= 300),
  submitted_by        bigint REFERENCES app_user,
  submitted_at        timestamptz,
  posted_by           bigint REFERENCES app_user,
  posted_at           timestamptz,
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_bill_numbered CHECK ((status = 'posted') = (number IS NOT NULL) AND (number IS NULL) = (document_number_id IS NULL)),
  CONSTRAINT purchase_bill_posted_by CHECK ((status = 'posted') = (posted_by IS NOT NULL) AND (posted_by IS NULL) = (posted_at IS NULL)),
  CONSTRAINT purchase_bill_submitted CHECK ((submitted_by IS NULL) = (submitted_at IS NULL) AND (status NOT IN ('submitted', 'posted') OR submitted_by IS NOT NULL)),
  CONSTRAINT purchase_bill_cancel_reason CHECK (status <> 'cancelled' OR btrim(coalesce(status_reason, '')) <> ''),   -- B12
  CONSTRAINT purchase_bill_override CHECK ((gst_override_by IS NULL) = (gst_override_reason IS NULL)),
  CONSTRAINT purchase_bill_due_after_invoice CHECK (due_date >= invoice_date),
  CONSTRAINT purchase_bill_invoice_not_after_voucher CHECK (invoice_date <= bill_date),   -- B09
  -- A01: nobody approves their own bill
  CONSTRAINT purchase_bill_maker_checker CHECK (posted_by IS NULL OR (posted_by <> created_by AND posted_by <> submitted_by))
);
-- B08: the same vendor invoice number is entered once in a financial year, drafts included.
CREATE UNIQUE INDEX purchase_bill_invoice_uq ON purchase_bill (vendor_id, invoice_key, invoice_fy) WHERE status <> 'cancelled';
CREATE INDEX purchase_bill_vendor_ix ON purchase_bill (vendor_id, id DESC);
CREATE INDEX purchase_bill_status_ix ON purchase_bill (status, id DESC);

-- B02, B11: a bill holds whole GRNs. One GRN is on one bill at a time; a draft that is cancelled, returned to a
-- different vendor, or released by an Owner frees it (active = false).
CREATE TABLE purchase_bill_grn (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id     bigint NOT NULL REFERENCES purchase_bill,
  grn_id      bigint NOT NULL REFERENCES grn,
  active      boolean NOT NULL DEFAULT true,
  released_by bigint REFERENCES app_user,
  released_at timestamptz,
  note        text CONSTRAINT purchase_bill_grn_note_check CHECK (length(note) <= 300),
  row_version bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_bill_grn_uq UNIQUE (bill_id, grn_id),
  CONSTRAINT purchase_bill_grn_released CHECK (active = (released_at IS NULL))
);
CREATE UNIQUE INDEX purchase_bill_grn_held_uq ON purchase_bill_grn (grn_id) WHERE active;

CREATE TABLE purchase_bill_line (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id              bigint NOT NULL REFERENCES purchase_bill,
  line_no              smallint NOT NULL CONSTRAINT purchase_bill_line_no_check CHECK (line_no BETWEEN 1 AND 200),
  grn_line_id          bigint REFERENCES grn_line,                                -- NULL on an expense bill (B01)
  description          text NOT NULL CONSTRAINT purchase_bill_line_description_check CHECK (btrim(description) <> '' AND length(description) <= 200),
  hsn_id               bigint NOT NULL REFERENCES hsn_code,
  unit                 text NOT NULL CONSTRAINT purchase_bill_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm', 'nos')),
  quantity             numeric(14,3) NOT NULL CONSTRAINT purchase_bill_line_quantity_check CHECK (quantity > 0),
  length_mm            numeric(8,2) CONSTRAINT purchase_bill_line_length_check CHECK (length_mm > 0),
  weight_kg            numeric(14,3) CONSTRAINT purchase_bill_line_weight_check CHECK (weight_kg > 0),   -- B04: the vendor's billed kg
  weight_source        text NOT NULL DEFAULT 'vendor' CONSTRAINT purchase_bill_line_weight_source_check CHECK (weight_source IN ('vendor', 'ours')),
  weight_reason        text CONSTRAINT purchase_bill_line_weight_reason_check CHECK (length(weight_reason) <= 300),   -- B04: why our kg is used
  rate_basis           text NOT NULL CONSTRAINT purchase_bill_line_basis_check CHECK (rate_basis IN ('per_kg', 'per_piece', 'per_bar', 'per_metre', 'per_lot', 'per_service')),
  rate                 numeric(14,2) NOT NULL CONSTRAINT purchase_bill_line_rate_check CHECK (rate > 0),
  order_rate           numeric(14,2),                                             -- B05: the order's rate, copied from the GRN line
  rate_approved_by     bigint REFERENCES app_user,                                -- B05: a higher bill rate, accepted by the approver
  gst_rate_override    numeric(5,2) CONSTRAINT purchase_bill_line_gst_override_check CHECK (gst_rate_override IN (0, 0.10, 0.25, 1.50, 3, 5, 12, 18, 28, 40)),   -- B06: Owner only
  note                 text CONSTRAINT purchase_bill_line_note_check CHECK (length(note) <= 300),
  row_version          bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_bill_line_no_uq UNIQUE (bill_id, line_no) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT purchase_bill_line_weight_ours CHECK (weight_source = 'vendor' OR btrim(coalesce(weight_reason, '')) <> ''),
  CONSTRAINT purchase_bill_line_whole CHECK (unit NOT IN ('pcs', 'bar', 'nos') OR quantity = trunc(quantity))
);
CREATE INDEX purchase_bill_line_bill_ix ON purchase_bill_line (bill_id);
CREATE INDEX purchase_bill_line_grn_line_ix ON purchase_bill_line (grn_line_id) WHERE grn_line_id IS NOT NULL;

-- F01: each charge is added to stock cost or booked as an expense, exactly as ticked.
CREATE TABLE purchase_bill_charge (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id         bigint NOT NULL REFERENCES purchase_bill,
  charge_id       bigint NOT NULL REFERENCES charge,
  amount          numeric(14,2) NOT NULL CONSTRAINT purchase_bill_charge_amount_check CHECK (amount > 0),
  add_to_landed   boolean NOT NULL,
  note            text CONSTRAINT purchase_bill_charge_note_check CHECK (length(note) <= 300),
  row_version     bigint NOT NULL DEFAULT 1
);
CREATE INDEX purchase_bill_charge_bill_ix ON purchase_bill_charge (bill_id);

-- -----------------------------------------------------------------------------
-- 3. Amount and GST of a bill (B05–B07)
-- -----------------------------------------------------------------------------
CREATE VIEW purchase_bill_line_calc AS
SELECT l.*, b.inter_state, b.invoice_date,
       coalesce(l.gst_rate_override, erp.gst_rate_on(l.hsn_id, b.invoice_date)) AS gst_rate,
       a.amount, t.cgst, t.sgst, t.igst
  FROM erp.purchase_bill_line l
  JOIN erp.purchase_bill b ON b.id = l.bill_id
 CROSS JOIN LATERAL (SELECT erp.po_line_amount(l.rate_basis, CASE l.unit WHEN 'nos' THEN 'pcs' ELSE l.unit END, l.quantity, l.weight_kg, l.length_mm, l.rate) AS amount) a
 CROSS JOIN LATERAL erp.gst_split(a.amount, coalesce(l.gst_rate_override, erp.gst_rate_on(l.hsn_id, b.invoice_date)), b.inter_state) t;

CREATE VIEW purchase_bill_charge_calc AS
SELECT c.*, ch.name AS charge_name, ch.itc_blocked, ch.sac_id, b.inter_state,
       erp.gst_rate_on(ch.sac_id, b.invoice_date) AS gst_rate, t.cgst, t.sgst, t.igst
  FROM erp.purchase_bill_charge c
  JOIN erp.charge ch ON ch.id = c.charge_id
  JOIN erp.purchase_bill b ON b.id = c.bill_id
 CROSS JOIN LATERAL erp.gst_split(c.amount, erp.gst_rate_on(ch.sac_id, b.invoice_date), b.inter_state) t;

-- Totals; round-off to the nearest rupee (G13, B07). complete = every line and charge has its amount and GST rate.
CREATE FUNCTION bill_totals(p_bill bigint, OUT taxable numeric, OUT cgst numeric, OUT sgst numeric, OUT igst numeric,
                            OUT before_round numeric, OUT round_off numeric, OUT grand_total numeric, OUT complete boolean)
LANGUAGE sql STABLE AS $$
  WITH x AS (
    SELECT amount, cgst, sgst, igst, gst_rate FROM erp.purchase_bill_line_calc WHERE bill_id = p_bill
    UNION ALL
    SELECT amount, cgst, sgst, igst, gst_rate FROM erp.purchase_bill_charge_calc WHERE bill_id = p_bill)
  SELECT coalesce(sum(amount), 0.00), coalesce(sum(cgst), 0.00), coalesce(sum(sgst), 0.00), coalesce(sum(igst), 0.00),
         coalesce(sum(amount + cgst + sgst + igst), 0.00),
         round(coalesce(sum(amount + cgst + sgst + igst), 0.00), 0) - coalesce(sum(amount + cgst + sgst + igst), 0.00),
         round(coalesce(sum(amount + cgst + sgst + igst), 0.00), 0),
         count(*) > 0 AND bool_and(amount IS NOT NULL AND gst_rate IS NOT NULL)
    FROM x
$$;

-- -----------------------------------------------------------------------------
-- 4. What a bill still needs before it can be submitted or posted
-- -----------------------------------------------------------------------------
-- The header comes as arguments because the guard calls it before the row is written.
CREATE FUNCTION bill_problems(p_bill bigint, p_kind text, p_vendor bigint, p_invoice_date date, p_bill_date date, p_supply_state char(2),
                              p_override boolean) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE
  prob text[] := '{}';
  v erp.vendor;
  t record;
  n int;
BEGIN
  SELECT * INTO v FROM erp.vendor WHERE id = p_vendor;
  IF v.replaced_by_id IS NOT NULL OR v.status <> 'active' THEN
    prob := prob || format('Vendor %s %s cannot be billed: it is %s (V06).', v.code, v.legal_name, CASE WHEN v.replaced_by_id IS NOT NULL THEN 'replaced' ELSE v.status END);
  END IF;
  IF p_invoice_date > p_bill_date THEN prob := prob || 'The invoice date is after the voucher date (B09).'; END IF;
  IF p_invoice_date > erp.today_ist() THEN prob := prob || 'The invoice date is in the future (B09).'; END IF;
  -- B06: the supplier's state code against the first two digits of its GSTIN
  IF v.gstin IS NOT NULL AND left(v.gstin, 2) <> p_supply_state AND NOT p_override THEN
    prob := prob || format('The supplier state %s does not match the vendor''s GSTIN (%s): only an Owner can override it, with a reason (B06).', p_supply_state, left(v.gstin, 2));
  END IF;
  SELECT count(*) INTO n FROM erp.purchase_bill_line WHERE bill_id = p_bill;
  IF n = 0 THEN prob := prob || 'The bill has no lines.'; END IF;
  IF p_kind = 'material' THEN
    IF EXISTS (SELECT 1 FROM erp.purchase_bill_line WHERE bill_id = p_bill AND grn_line_id IS NULL) THEN
      prob := prob || 'A material bill needs a GRN for every line; service and repair bills are entered as expense bills (B01).';
    END IF;
    IF EXISTS (SELECT 1 FROM erp.purchase_bill_charge_calc WHERE bill_id = p_bill AND itc_blocked) THEN
      prob := prob || 'A charge whose GST cannot be claimed back makes the whole bill an expense bill, not a material bill (F02).';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM erp.purchase_bill_line WHERE bill_id = p_bill AND grn_line_id IS NOT NULL) THEN
    prob := prob || 'An expense bill has no GRN lines (B01).';
  END IF;
  FOR t IN SELECT l.* FROM erp.purchase_bill_line_calc l WHERE l.bill_id = p_bill ORDER BY l.line_no LOOP
    IF t.rate_basis = 'per_kg' AND t.weight_kg IS NULL THEN
      prob := prob || format('Line %s is priced per kg: enter the vendor''s billed kg, or use our weight with a reason (B04).', t.line_no);
    ELSIF t.amount IS NULL THEN
      prob := prob || format('Line %s has no amount: check its rate basis, quantity and length (B05).', t.line_no);
    END IF;
    IF t.gst_rate IS NULL THEN prob := prob || format('Line %s has no usable GST rate on the invoice date (G05).', t.line_no); END IF;
  END LOOP;
  FOR t IN SELECT c.* FROM erp.purchase_bill_charge_calc c WHERE c.bill_id = p_bill LOOP
    IF t.gst_rate IS NULL THEN prob := prob || format('Charge %s has no usable GST rate on the invoice date (G05).', t.charge_name); END IF;
  END LOOP;
  RETURN prob;
END $$;

-- -----------------------------------------------------------------------------
-- 5. The bill's guard: steps, people, and what never changes (A01–A04, B01–B12)
-- -----------------------------------------------------------------------------
CREATE FUNCTION bill_marked(p_setting text, p_id bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('erp.' || p_setting, true), '') = p_id::text
$$;

CREATE FUNCTION purchase_bill_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a bigint := erp.actor_id();
  ours char(2);
  problems text[];
  t record;
BEGIN
  SELECT state_code INTO ours FROM erp.company WHERE id = NEW.company_id;
  NEW.inter_state := ours IS DISTINCT FROM NEW.supply_state;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.bill.create', 'enter a purchase bill');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL THEN
      RAISE EXCEPTION 'A purchase bill starts as a draft; it gets its number when it is posted (A01)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF a IS NOT NULL AND NEW.created_by <> a THEN
      RAISE EXCEPTION 'A bill is entered under your own name' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.gst_override_by IS NOT NULL THEN PERFORM erp.require_actor('owner', 'override the GST of a bill'); END IF;
    RETURN NEW;
  END IF;

  -- stored generated columns are not computed yet inside a BEFORE trigger: they are left out of every comparison
  IF OLD.status IN ('cancelled') AND (to_jsonb(NEW) - 'row_version' - 'invoice_key' - 'invoice_fy') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version' - 'invoice_key' - 'invoice_fy') THEN
    RAISE EXCEPTION 'A cancelled bill never changes' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.company_id, NEW.created_by, NEW.created_at, NEW.kind) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at, OLD.kind) THEN
    RAISE EXCEPTION 'A bill''s maker, company and kind never change' USING ERRCODE = 'restrict_violation';
  END IF;

  -- A04: after posting only the short list changes, through an approved amendment (two people).
  IF OLD.status = 'posted' THEN
    IF NEW.status <> 'posted' THEN
      RAISE EXCEPTION 'A posted bill is never cancelled or reopened: correct it by an amendment (A04) or a debit note (D01)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT erp.bill_marked('bill_amend', OLD.id)
       OR (to_jsonb(NEW) - 'vendor_invoice_no' - 'invoice_key' - 'invoice_date' - 'invoice_fy' - 'transporter_id' - 'lr_no' - 'vehicle_no' - 'remarks' - 'row_version')
          IS DISTINCT FROM (to_jsonb(OLD) - 'vendor_invoice_no' - 'invoice_key' - 'invoice_date' - 'invoice_fy' - 'transporter_id' - 'lr_no' - 'vehicle_no' - 'remarks' - 'row_version') THEN
      RAISE EXCEPTION 'A posted bill changes only in its transporter, LR, vehicle, invoice number, invoice date and remarks, by an approved amendment (A04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.invoice_date > OLD.bill_date OR NEW.invoice_date > erp.today_ist() THEN
      RAISE EXCEPTION 'The invoice date cannot be after the voucher date or in the future (B09)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- Header fields change only in a draft (A02): a submitted bill is returned first, and so approved again.
  IF OLD.status = 'submitted' AND NEW.status = 'submitted'
     AND (to_jsonb(NEW) - 'row_version' - 'invoice_key' - 'invoice_fy') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version' - 'invoice_key' - 'invoice_fy') THEN
    RAISE EXCEPTION 'A submitted bill is not edited: return it for correction first (A02)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.gst_override_by IS DISTINCT FROM OLD.gst_override_by OR NEW.gst_override_reason IS DISTINCT FROM OLD.gst_override_reason THEN
    PERFORM erp.require_actor('owner', 'override the GST of a bill');
  END IF;

  -- B02: changing the vendor of a draft clears the earlier vendor's GRNs and lines.
  IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'The vendor of a submitted bill cannot change' USING ERRCODE = 'restrict_violation'; END IF;
    PERFORM set_config('erp.bill_clearing', OLD.id::text, true);
    DELETE FROM erp.purchase_bill_line WHERE bill_id = OLD.id;
    UPDATE erp.purchase_bill_grn SET active = false, released_by = a, released_at = now(), note = 'Vendor changed on the draft (B02)' WHERE bill_id = OLD.id AND active;
    PERFORM set_config('erp.bill_clearing', '', true);
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('submitted', 'cancelled')) OR (OLD.status = 'submitted' AND NEW.status IN ('draft', 'posted'))) THEN
      RAISE EXCEPTION 'A % bill cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status IN ('submitted', 'posted')
       AND (NEW.vendor_id, NEW.invoice_date, NEW.supply_state, NEW.gst_override_by) IS DISTINCT FROM (OLD.vendor_id, OLD.invoice_date, OLD.supply_state, OLD.gst_override_by) THEN
      RAISE EXCEPTION 'Save the bill before submitting it' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status IN ('submitted', 'posted') THEN
      problems := erp.bill_problems(NEW.id, NEW.kind, NEW.vendor_id, NEW.invoice_date, NEW.bill_date, NEW.supply_state, NEW.gst_override_by IS NOT NULL);
      IF cardinality(problems) > 0 THEN
        RAISE EXCEPTION 'The bill cannot go forward yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation';
      END IF;
      IF (SELECT round_off FROM erp.bill_totals(NEW.id)) NOT BETWEEN -1 AND 1 THEN
        RAISE EXCEPTION 'The round-off is above ₹1: check the lines (B07)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    IF NEW.status = 'submitted' THEN
      PERFORM erp.require_actor('purchase.bill.create', 'submit a purchase bill');
      IF a IS NOT NULL AND NEW.submitted_by IS DISTINCT FROM a THEN RAISE EXCEPTION 'A bill is submitted under your own name' USING ERRCODE = 'restrict_violation'; END IF;
      NEW.return_note := NULL;
    ELSIF NEW.status = 'draft' THEN
      PERFORM erp.require_actor('purchase.bill.create', 'return a bill for correction');
      IF btrim(coalesce(NEW.return_note, '')) = '' THEN RAISE EXCEPTION 'Say what has to be corrected (A02)' USING ERRCODE = 'restrict_violation'; END IF;
      NEW.submitted_by := NULL; NEW.submitted_at := NULL;
    ELSIF NEW.status = 'posted' THEN
      PERFORM erp.require_actor('purchase.bill.approve', 'approve and post a purchase bill');
      IF a IS NOT NULL AND (a = OLD.created_by OR a = OLD.submitted_by) THEN
        RAISE EXCEPTION 'The person who entered or submitted a bill cannot approve it (A01)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.number IS NULL THEN RAISE EXCEPTION 'A posted bill has its number' USING ERRCODE = 'restrict_violation'; END IF;
      IF EXISTS (SELECT 1 FROM erp.purchase_bill_line WHERE bill_id = OLD.id AND order_rate IS NOT NULL AND rate > order_rate AND rate_approved_by IS NULL) THEN
        RAISE EXCEPTION 'A line is billed above the order rate: the approver must accept the higher rate before posting (B05)' USING ERRCODE = 'restrict_violation';
      END IF;
    ELSIF NEW.status = 'cancelled' THEN
      PERFORM erp.require_actor('purchase.bill.create', 'cancel a draft bill');
      PERFORM set_config('erp.bill_clearing', OLD.id::text, true);
      UPDATE erp.purchase_bill_grn SET active = false, released_by = a, released_at = now(), note = 'Draft cancelled (B12)' WHERE bill_id = OLD.id AND active;
      PERFORM set_config('erp.bill_clearing', '', true);
    END IF;
  ELSIF OLD.status = 'draft' THEN
    PERFORM erp.require_actor('purchase.bill.create', 'change a purchase bill');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_bill_guard BEFORE INSERT OR UPDATE ON purchase_bill FOR EACH ROW EXECUTE FUNCTION purchase_bill_guard();
CREATE TRIGGER purchase_bill_no_delete BEFORE DELETE ON purchase_bill FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_purchase_bill_row_version BEFORE UPDATE ON purchase_bill FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- Lines, charges and held GRNs change only while the bill is a draft, by someone who may enter bills (A02).
-- Returns NULL while the bill's own guard is clearing or cancelling a draft (it has checked everything already).
CREATE FUNCTION bill_open_for_edit(p_bill bigint) RETURNS erp.purchase_bill LANGUAGE plpgsql STABLE AS $$
DECLARE b erp.purchase_bill;
BEGIN
  IF erp.bill_marked('bill_clearing', p_bill) THEN RETURN NULL; END IF;
  SELECT * INTO b FROM erp.purchase_bill WHERE id = p_bill;
  IF b.status <> 'draft' THEN
    RAISE EXCEPTION 'The lines of a % bill do not change (A02)', b.status USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('purchase.bill.create', 'change a purchase bill');
  RETURN b;
END $$;

CREATE FUNCTION purchase_bill_grn_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b erp.purchase_bill; g erp.grn;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A GRN is released, never deleted (B02)' USING ERRCODE = 'restrict_violation'; END IF;
  -- Releasing (active -> false): allowed on a draft; the Owner may release another person's draft (B02).
  IF TG_OP = 'UPDATE' AND OLD.active AND NOT NEW.active THEN
    IF erp.bill_marked('bill_clearing', OLD.bill_id) THEN RETURN NEW; END IF;
    SELECT * INTO b FROM erp.purchase_bill WHERE id = OLD.bill_id;
    IF b.status = 'posted' THEN RAISE EXCEPTION 'A posted bill keeps its GRNs' USING ERRCODE = 'restrict_violation'; END IF;
    IF erp.actor_id() IS NOT NULL AND erp.actor_id() <> b.created_by THEN PERFORM erp.require_actor('owner', 'release the GRNs held by another person''s draft bill'); END IF;
    RETURN NEW;
  END IF;
  -- a draft that is saved again takes a GRN it had released back (the same checks as a new hold follow)
  IF TG_OP = 'UPDATE' AND NOT (NOT OLD.active AND NEW.active)
     AND (to_jsonb(NEW) - 'row_version' - 'note') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version' - 'note') THEN
    RAISE EXCEPTION 'A held GRN is only released, never changed (B02)' USING ERRCODE = 'restrict_violation';
  END IF;
  b := erp.bill_open_for_edit(NEW.bill_id);
  IF b.id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO g FROM erp.grn WHERE id = NEW.grn_id;
  IF b.kind <> 'material' THEN RAISE EXCEPTION 'An expense bill takes no GRN (B01)' USING ERRCODE = 'restrict_violation'; END IF;
  IF g.status <> 'posted' OR g.vendor_id <> b.vendor_id THEN
    RAISE EXCEPTION 'GRN % is not a posted GRN of this vendor', coalesce(g.number, '(draft)') USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.active AND EXISTS (SELECT 1 FROM erp.purchase_bill_grn h WHERE h.grn_id = NEW.grn_id AND h.active AND h.id IS DISTINCT FROM NEW.id) THEN
    RAISE EXCEPTION 'GRN % is already on %: one GRN is never split across two bills (B02, B11)', g.number,
      (SELECT coalesce(x.number, 'a draft bill (' || x.vendor_invoice_no || ')') FROM erp.purchase_bill_grn h JOIN erp.purchase_bill x ON x.id = h.bill_id WHERE h.grn_id = NEW.grn_id AND h.active LIMIT 1)
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION purchase_bill_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b erp.purchase_bill; gl erp.grn_line; prod erp.product;
BEGIN
  IF TG_OP = 'DELETE' THEN
    b := erp.bill_open_for_edit(OLD.bill_id);
    RETURN OLD;
  END IF;
  b := erp.bill_open_for_edit(NEW.bill_id);
  IF b.id IS NULL THEN RETURN NEW; END IF;
  IF NEW.grn_line_id IS NOT NULL THEN
    SELECT * INTO gl FROM erp.grn_line WHERE id = NEW.grn_line_id;
    IF NOT EXISTS (SELECT 1 FROM erp.purchase_bill_grn h WHERE h.bill_id = NEW.bill_id AND h.grn_id = gl.grn_id AND h.active) THEN
      RAISE EXCEPTION 'Add the GRN to the bill before billing its lines (B02)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- B05: the order's rate and basis come from the GRN line, not from the person
    NEW.order_rate := gl.rate;
    IF gl.rate_basis IS NOT NULL AND NEW.rate_basis IS DISTINCT FROM gl.rate_basis THEN
      RAISE EXCEPTION 'The rate basis follows the order (O02, B05)' USING ERRCODE = 'restrict_violation';
    END IF;
    SELECT * INTO prod FROM erp.product WHERE id = gl.product_id;
    IF NEW.hsn_id IS DISTINCT FROM prod.hsn_id THEN RAISE EXCEPTION 'The HSN of a material line is the product''s (G05)' USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  -- B05: only posting records the approver's acceptance of a higher rate (bill_post)
  IF TG_OP = 'INSERT' THEN NEW.rate_approved_by := NULL;
  ELSIF NEW.rate_approved_by IS DISTINCT FROM OLD.rate_approved_by THEN NEW.rate_approved_by := OLD.rate_approved_by; END IF;
  IF NEW.gst_rate_override IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.gst_rate_override IS DISTINCT FROM OLD.gst_rate_override) THEN
    PERFORM erp.require_actor('owner', 'override the GST rate of a bill line');
    IF b.gst_override_by IS NULL THEN RAISE EXCEPTION 'An Owner''s GST override needs its reason on the bill first (B06)' USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION purchase_bill_charge_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b erp.purchase_bill; c erp.charge;
BEGIN
  IF TG_OP = 'DELETE' THEN
    b := erp.bill_open_for_edit(OLD.bill_id);
    RETURN OLD;
  END IF;
  b := erp.bill_open_for_edit(NEW.bill_id);
  IF b.id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO c FROM erp.charge WHERE id = NEW.charge_id;
  IF NOT (c.applies_to IN ('purchase', 'both') AND c.is_active AND c.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'That charge is not usable on a purchase bill (G08)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.add_to_landed AND b.kind <> 'material' THEN
    RAISE EXCEPTION 'Charges on an expense bill are booked as an expense (F01)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.add_to_landed AND c.itc_blocked THEN
    RAISE EXCEPTION 'A charge whose GST cannot be claimed back is never added to material cost (F02)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_bill_grn_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_bill_grn FOR EACH ROW EXECUTE FUNCTION purchase_bill_grn_guard();
CREATE TRIGGER purchase_bill_line_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_bill_line FOR EACH ROW EXECUTE FUNCTION purchase_bill_line_guard();
CREATE TRIGGER purchase_bill_charge_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_bill_charge FOR EACH ROW EXECUTE FUNCTION purchase_bill_charge_guard();
CREATE TRIGGER zz_purchase_bill_grn_row_version BEFORE UPDATE ON purchase_bill_grn FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER zz_purchase_bill_line_row_version BEFORE UPDATE ON purchase_bill_line FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER zz_purchase_bill_charge_row_version BEFORE UPDATE ON purchase_bill_charge FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- Posting (A03): the approver accepts any higher-than-order rate, the number is issued and the status changes in one
-- step; a failed check rolls the number back with everything else.
CREATE FUNCTION bill_post(p_bill bigint, p_accept_higher_rates boolean DEFAULT false) RETURNS erp.purchase_bill LANGUAGE plpgsql AS $$
DECLARE
  b erp.purchase_bill;
  dn erp.document_number;
  a bigint := erp.actor_id();
BEGIN
  SELECT * INTO b FROM erp.purchase_bill WHERE id = p_bill FOR UPDATE;
  IF b.status <> 'submitted' THEN RAISE EXCEPTION 'Only a submitted bill is posted' USING ERRCODE = 'restrict_violation'; END IF;
  IF p_accept_higher_rates THEN
    PERFORM erp.require_actor('purchase.bill.approve', 'accept a higher rate');
    -- the approval is recorded on the lines; the guard of the lines allows it only on a draft, so mark the step
    PERFORM set_config('erp.bill_clearing', p_bill::text, true);
    UPDATE erp.purchase_bill_line SET rate_approved_by = a WHERE bill_id = p_bill AND order_rate IS NOT NULL AND rate > order_rate AND rate_approved_by IS NULL;
    PERFORM set_config('erp.bill_clearing', '', true);
  END IF;
  dn := erp.next_document_number('purchase_bill', 'purchase_bill', erp.today_ist(), a);
  UPDATE erp.purchase_bill SET status = 'posted', number = dn.formatted, document_number_id = dn.id, bill_date = erp.today_ist(),
         posted_by = a, posted_at = now() WHERE id = p_bill RETURNING * INTO b;
  RETURN b;
END $$;

-- -----------------------------------------------------------------------------
-- 6. Transporter bill, freight estimate and landed cost (F03–F05, T04, T05)
-- -----------------------------------------------------------------------------
CREATE TABLE transporter_bill (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id      smallint NOT NULL REFERENCES company,
  transporter_id  bigint NOT NULL REFERENCES vendor,
  bill_no         text NOT NULL CONSTRAINT transporter_bill_no_check CHECK (btrim(bill_no) <> '' AND length(bill_no) <= 40),
  bill_key        text GENERATED ALWAYS AS (upper(regexp_replace(bill_no, '\s', '', 'g'))) STORED,
  bill_date       date NOT NULL,
  bill_fy         text GENERATED ALWAYS AS (financial_year_label(bill_date)) STORED,
  lr_no           text NOT NULL CONSTRAINT transporter_bill_lr_check CHECK (btrim(lr_no) <> '' AND length(lr_no) <= 40),
  amount          numeric(14,2) NOT NULL CONSTRAINT transporter_bill_amount_check CHECK (amount > 0),   -- before GST: this is the cost
  gst_rate        numeric(5,2) NOT NULL DEFAULT 0 CONSTRAINT transporter_bill_gst_check CHECK (gst_rate IN (0, 0.10, 0.25, 1.50, 3, 5, 12, 18, 28, 40)),
  estimate        numeric(14,2),                                              -- F04: from the rate contract when there is one
  status          text NOT NULL DEFAULT 'posted' CONSTRAINT transporter_bill_status_check CHECK (status IN ('posted', 'cancelled')),
  approval        text NOT NULL DEFAULT 'not_needed' CONSTRAINT transporter_bill_approval_check CHECK (approval IN ('not_needed', 'pending', 'approved')),
  approved_by     bigint REFERENCES app_user,
  approved_at     timestamptz,
  status_reason   text CONSTRAINT transporter_bill_reason_check CHECK (length(status_reason) <= 300),
  created_by      bigint NOT NULL REFERENCES app_user,
  created_at      timestamptz NOT NULL DEFAULT now(),
  row_version     bigint NOT NULL DEFAULT 1,
  CONSTRAINT transporter_bill_approved CHECK ((approval = 'approved') = (approved_by IS NOT NULL) AND (approved_by IS NULL) = (approved_at IS NULL)),
  CONSTRAINT transporter_bill_cancel_reason CHECK (status <> 'cancelled' OR btrim(coalesce(status_reason, '')) <> '')
);
CREATE UNIQUE INDEX transporter_bill_uq ON transporter_bill (transporter_id, bill_key, bill_fy) WHERE status <> 'cancelled';

CREATE TABLE transporter_bill_grn (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transporter_bill_id bigint NOT NULL REFERENCES transporter_bill,
  grn_id            bigint NOT NULL REFERENCES grn,
  rejected_freight  text NOT NULL DEFAULT 'keep' CONSTRAINT transporter_bill_grn_choice_check CHECK (rejected_freight IN ('keep', 'recover')),   -- B03
  CONSTRAINT transporter_bill_grn_uq UNIQUE (transporter_bill_id, grn_id)
);

-- F04 / T05: the estimate from the finalized rate contract valid on the date, for a weight; NULL without a contract.
CREATE FUNCTION freight_estimate(p_transporter bigint, p_from text, p_to text, p_on date, p_kg numeric) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT greatest(round(CASE c.rate_basis WHEN 'per_kg' THEN c.rate * p_kg WHEN 'per_tonne' THEN c.rate * p_kg / 1000 ELSE c.rate END, 2),
                  coalesce(c.minimum_charge, 0))
    FROM erp.freight_contract c
   WHERE c.transporter_id = p_transporter AND c.status = 'finalized' AND c.effective @> p_on
     AND lower(c.from_city) = lower(p_from) AND lower(c.to_city) = lower(p_to)
   ORDER BY (c.vehicle_type = 'any'), c.id LIMIT 1
$$;

CREATE FUNCTION transporter_bill_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lim numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.bill.create', 'enter a transporter bill');
    IF NEW.status <> 'posted' OR NEW.approval = 'approved' THEN
      RAISE EXCEPTION 'A transporter bill is entered as posted, waiting for approval only above the limit (F05)' USING ERRCODE = 'restrict_violation';
    END IF;
    SELECT transporter_bill_limit_pct INTO lim FROM erp.purchase_settings WHERE company_id = NEW.company_id;
    NEW.approval := CASE WHEN NEW.estimate IS NOT NULL AND NEW.amount > NEW.estimate * (1 + lim / 100) THEN 'pending' ELSE 'not_needed' END;
    RETURN NEW;
  END IF;
  IF OLD.approval = 'pending' AND NEW.approval = 'approved' THEN
    PERFORM erp.require_actor('owner', 'approve a transporter bill above the estimate');
    IF (to_jsonb(NEW) - 'approval' - 'approved_by' - 'approved_at' - 'row_version' - 'bill_key' - 'bill_fy') IS DISTINCT FROM (to_jsonb(OLD) - 'approval' - 'approved_by' - 'approved_at' - 'row_version' - 'bill_key' - 'bill_fy') THEN
      RAISE EXCEPTION 'An approval changes nothing else on the bill' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF OLD.status = 'posted' AND NEW.status = 'cancelled' THEN
    PERFORM erp.require_actor('purchase.bill.approve', 'cancel a transporter bill');
    IF (to_jsonb(NEW) - 'status' - 'status_reason' - 'row_version' - 'bill_key' - 'bill_fy') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'status_reason' - 'row_version' - 'bill_key' - 'bill_fy') THEN
      RAISE EXCEPTION 'A cancellation changes nothing else on the bill' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    RAISE EXCEPTION 'A transporter bill never changes: cancel it with a reason and enter it again (F05)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER transporter_bill_guard BEFORE INSERT OR UPDATE ON transporter_bill FOR EACH ROW EXECUTE FUNCTION transporter_bill_guard();
CREATE TRIGGER transporter_bill_no_delete BEFORE DELETE ON transporter_bill FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_transporter_bill_row_version BEFORE UPDATE ON transporter_bill FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION transporter_bill_grn_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'A transporter bill''s GRNs never change' USING ERRCODE = 'restrict_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.grn WHERE id = NEW.grn_id AND status = 'posted') THEN
    RAISE EXCEPTION 'A transporter bill is linked to posted GRNs (F05)' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('purchase.bill.create', 'link a transporter bill to a GRN');
  RETURN NEW;
END $$;
CREATE TRIGGER transporter_bill_grn_guard BEFORE INSERT OR UPDATE OR DELETE ON transporter_bill_grn FOR EACH ROW EXECUTE FUNCTION transporter_bill_grn_guard();

-- Freight carried by one GRN that counts in its cost: its share of every transporter bill that is posted and not
-- waiting for approval, by gross kg; less the rejected bars' share where the choice is to recover it in the debit note.
CREATE FUNCTION grn_freight(p_grn bigint, OUT cost numeric, OUT recoverable numeric) LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(s.share - s.recov), 0.00), coalesce(sum(s.recov), 0.00)
    FROM (SELECT tg.id, round(tb.amount * g.gross / nullif(tot.gross, 0), 2) AS share,
                 CASE WHEN tg.rejected_freight = 'recover' THEN round(tb.amount * (g.gross - g.accepted) / nullif(tot.gross, 0), 2) ELSE 0.00 END AS recov
            FROM erp.transporter_bill_grn tg
            JOIN erp.transporter_bill tb ON tb.id = tg.transporter_bill_id AND tb.status = 'posted' AND tb.approval <> 'pending'
            CROSS JOIN LATERAL erp.grn_kg(tg.grn_id) g
            CROSS JOIN LATERAL (SELECT sum(k.gross) AS gross FROM erp.transporter_bill_grn o CROSS JOIN LATERAL erp.grn_kg(o.grn_id) k
                                 WHERE o.transporter_bill_id = tb.id) tot
           WHERE tg.grn_id = p_grn) s
$$;

-- F03: landed ₹/kg = (material + charges ticked "add to cost" + transporter freight) ÷ kg accepted into stock.
-- Charges are spread by accepted kg over the bill's material lines; freight by accepted kg over the GRN's lines.
CREATE VIEW bill_line_landed AS
SELECT l.bill_id, l.id AS bill_line_id, l.line_no, l.grn_line_id, l.amount AS material, k.accepted AS accepted_kg,
       coalesce(round(ch.total * k.accepted / nullif(bk.accepted, 0), 2), 0.00) AS charges,
       coalesce(round(f.cost * k.accepted / nullif(gk.accepted, 0), 2), 0.00) AS freight,
       l.amount + coalesce(round(ch.total * k.accepted / nullif(bk.accepted, 0), 2), 0.00) + coalesce(round(f.cost * k.accepted / nullif(gk.accepted, 0), 2), 0.00) AS landed_total,
       round((l.amount + coalesce(round(ch.total * k.accepted / nullif(bk.accepted, 0), 2), 0.00) + coalesce(round(f.cost * k.accepted / nullif(gk.accepted, 0), 2), 0.00))
             / nullif(k.accepted, 0), 2) AS landed_per_kg
  FROM erp.purchase_bill_line_calc l
  JOIN erp.grn_line gl ON gl.id = l.grn_line_id
  CROSS JOIN LATERAL erp.grn_line_kg(l.grn_line_id) k
  CROSS JOIN LATERAL erp.grn_kg(gl.grn_id) gk
  CROSS JOIN LATERAL erp.grn_freight(gl.grn_id) f
  CROSS JOIN LATERAL (SELECT coalesce(sum(c.amount), 0.00) AS total FROM erp.purchase_bill_charge c WHERE c.bill_id = l.bill_id AND c.add_to_landed) ch
  CROSS JOIN LATERAL (SELECT coalesce(sum(kk.accepted), 0.000) AS accepted
                        FROM erp.purchase_bill_line x CROSS JOIN LATERAL erp.grn_line_kg(x.grn_line_id) kk WHERE x.bill_id = l.bill_id AND x.grn_line_id IS NOT NULL) bk;

-- -----------------------------------------------------------------------------
-- 7. Corrections after posting (A04): two people, a short list
-- -----------------------------------------------------------------------------
CREATE TABLE purchase_bill_amendment (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id            bigint NOT NULL REFERENCES purchase_bill,
  reason             text NOT NULL CONSTRAINT purchase_bill_amendment_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  new_invoice_no     text CONSTRAINT purchase_bill_amendment_inv_check CHECK (btrim(new_invoice_no) <> '' AND length(new_invoice_no) <= 40),
  new_invoice_date   date,
  new_transporter_id bigint REFERENCES vendor,
  new_lr_no          text CONSTRAINT purchase_bill_amendment_lr_check CHECK (length(new_lr_no) <= 40),
  new_vehicle_no     text CONSTRAINT purchase_bill_amendment_vehicle_check CHECK (length(new_vehicle_no) <= 20),
  new_remarks        text CONSTRAINT purchase_bill_amendment_remarks_check CHECK (length(new_remarks) <= 500),
  status             text NOT NULL DEFAULT 'requested' CONSTRAINT purchase_bill_amendment_status_check CHECK (status IN ('requested', 'approved', 'refused')),
  requested_by       bigint NOT NULL REFERENCES app_user,
  requested_at       timestamptz NOT NULL DEFAULT now(),
  decided_by         bigint REFERENCES app_user,
  decided_at         timestamptz,
  decision_note      text CONSTRAINT purchase_bill_amendment_note_check CHECK (length(decision_note) <= 300),
  row_version        bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_bill_amendment_something CHECK (num_nonnulls(new_invoice_no, new_invoice_date, new_transporter_id, new_lr_no, new_vehicle_no, new_remarks) > 0),
  CONSTRAINT purchase_bill_amendment_decided CHECK ((status = 'requested') = (decided_by IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL)),
  CONSTRAINT purchase_bill_amendment_two_people CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE INDEX purchase_bill_amendment_bill_ix ON purchase_bill_amendment (bill_id, id DESC);

CREATE FUNCTION purchase_bill_amendment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.bill.create', 'ask for a correction of a posted bill');
    IF NEW.status <> 'requested' OR NOT EXISTS (SELECT 1 FROM erp.purchase_bill WHERE id = NEW.bill_id AND status = 'posted') THEN
      RAISE EXCEPTION 'Only a posted bill is amended, and a request starts as requested (A04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF erp.actor_id() IS NOT NULL AND NEW.requested_by <> erp.actor_id() THEN RAISE EXCEPTION 'A request is made under your own name' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'requested' OR (to_jsonb(NEW) - 'status' - 'decided_by' - 'decided_at' - 'decision_note' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'decided_by' - 'decided_at' - 'decision_note' - 'row_version') THEN
    RAISE EXCEPTION 'A request is decided once and never changes (A04)' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('purchase.bill.approve', 'decide a correction of a posted bill');
  IF erp.actor_id() IS NOT NULL AND (NEW.decided_by IS DISTINCT FROM erp.actor_id() OR erp.actor_id() = OLD.requested_by) THEN
    RAISE EXCEPTION 'The person who asked for a correction cannot approve it (A04)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'refused' AND btrim(coalesce(NEW.decision_note, '')) = '' THEN RAISE EXCEPTION 'Say why it is refused' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.status = 'approved' THEN
    -- the invoice number and date repeat the duplicate check through the bill's own unique index (A04)
    PERFORM set_config('erp.bill_amend', OLD.bill_id::text, true);
    UPDATE erp.purchase_bill SET vendor_invoice_no = coalesce(NEW.new_invoice_no, vendor_invoice_no), invoice_date = coalesce(NEW.new_invoice_date, invoice_date),
           transporter_id = coalesce(NEW.new_transporter_id, transporter_id), lr_no = coalesce(NEW.new_lr_no, lr_no),
           vehicle_no = coalesce(NEW.new_vehicle_no, vehicle_no), remarks = coalesce(NEW.new_remarks, remarks) WHERE id = OLD.bill_id;
    PERFORM set_config('erp.bill_amend', '', true);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_bill_amendment_guard BEFORE INSERT OR UPDATE ON purchase_bill_amendment FOR EACH ROW EXECUTE FUNCTION purchase_bill_amendment_guard();
CREATE TRIGGER purchase_bill_amendment_no_delete BEFORE DELETE ON purchase_bill_amendment FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_purchase_bill_amendment_row_version BEFORE UPDATE ON purchase_bill_amendment FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 8. Debit notes (D01–D04)
-- -----------------------------------------------------------------------------
CREATE TABLE purchase_debit_note (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT purchase_debit_note_number_key UNIQUE,      -- DN/26-27/0001, at posting
  document_number_id  bigint REFERENCES document_number,
  dn_date             date NOT NULL,
  vendor_id           bigint NOT NULL REFERENCES vendor,
  kind                text NOT NULL CONSTRAINT purchase_debit_note_kind_check CHECK (kind IN ('return', 'rate_difference', 'short_weight')),   -- D01–D03
  bill_id             bigint REFERENCES purchase_bill,                            -- D04: the bill it reduces
  vendor_return_id    bigint REFERENCES vendor_return,                            -- D01/D02: the rejected bars sent back
  inter_state         boolean NOT NULL,
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT purchase_debit_note_status_check CHECK (status IN ('draft', 'posted', 'cancelled')),
  reason              text NOT NULL CONSTRAINT purchase_debit_note_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  status_reason       text CONSTRAINT purchase_debit_note_status_reason_check CHECK (length(status_reason) <= 300),
  posted_by           bigint REFERENCES app_user,
  posted_at           timestamptz,
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_debit_note_source CHECK (bill_id IS NOT NULL OR vendor_return_id IS NOT NULL),   -- D01
  CONSTRAINT purchase_debit_note_return CHECK ((kind = 'return') = (vendor_return_id IS NOT NULL)),
  CONSTRAINT purchase_debit_note_numbered CHECK ((status = 'posted') = (number IS NOT NULL) AND (number IS NULL) = (document_number_id IS NULL)
                                                 AND (status = 'posted') = (posted_by IS NOT NULL) AND (posted_by IS NULL) = (posted_at IS NULL)),
  CONSTRAINT purchase_debit_note_cancel CHECK (status <> 'cancelled' OR btrim(coalesce(status_reason, '')) <> ''),
  CONSTRAINT purchase_debit_note_maker_checker CHECK (posted_by IS NULL OR posted_by <> created_by)
);
CREATE INDEX purchase_debit_note_bill_ix ON purchase_debit_note (bill_id) WHERE bill_id IS NOT NULL;
CREATE INDEX purchase_debit_note_return_ix ON purchase_debit_note (vendor_return_id) WHERE vendor_return_id IS NOT NULL;

CREATE TABLE purchase_debit_note_line (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  note_id       bigint NOT NULL REFERENCES purchase_debit_note,
  line_no       smallint NOT NULL CONSTRAINT purchase_debit_note_line_no_check CHECK (line_no BETWEEN 1 AND 200),
  line_kind     text NOT NULL CONSTRAINT purchase_debit_note_line_kind_check CHECK (line_kind IN ('material', 'charge')),   -- D02: freight or other charges
  bill_line_id  bigint REFERENCES purchase_bill_line,
  description   text NOT NULL CONSTRAINT purchase_debit_note_line_description_check CHECK (btrim(description) <> '' AND length(description) <= 200),
  hsn_id        bigint NOT NULL REFERENCES hsn_code,
  unit          text NOT NULL CONSTRAINT purchase_debit_note_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm', 'nos')),
  quantity      numeric(14,3) NOT NULL CONSTRAINT purchase_debit_note_line_quantity_check CHECK (quantity > 0),
  length_mm     numeric(8,2) CONSTRAINT purchase_debit_note_line_length_check CHECK (length_mm > 0),
  weight_kg     numeric(14,3) CONSTRAINT purchase_debit_note_line_weight_check CHECK (weight_kg > 0),
  rate_basis    text NOT NULL CONSTRAINT purchase_debit_note_line_basis_check CHECK (rate_basis IN ('per_kg', 'per_piece', 'per_bar', 'per_metre', 'per_lot', 'per_service')),
  rate          numeric(14,2) NOT NULL CONSTRAINT purchase_debit_note_line_rate_check CHECK (rate > 0),
  gst_rate      numeric(5,2) NOT NULL CONSTRAINT purchase_debit_note_line_gst_check CHECK (gst_rate IN (0, 0.10, 0.25, 1.50, 3, 5, 12, 18, 28, 40)),
  row_version   bigint NOT NULL DEFAULT 1,
  CONSTRAINT purchase_debit_note_line_no_uq UNIQUE (note_id, line_no) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT purchase_debit_note_line_material CHECK (line_kind = 'material' OR (rate_basis = 'per_service' AND bill_line_id IS NULL))
);
CREATE INDEX purchase_debit_note_line_note_ix ON purchase_debit_note_line (note_id);

CREATE VIEW purchase_debit_note_line_calc AS
SELECT l.*, a.amount, t.cgst, t.sgst, t.igst
  FROM erp.purchase_debit_note_line l
  JOIN erp.purchase_debit_note n ON n.id = l.note_id
 CROSS JOIN LATERAL (SELECT erp.po_line_amount(l.rate_basis, CASE l.unit WHEN 'nos' THEN 'pcs' ELSE l.unit END, l.quantity, l.weight_kg, l.length_mm, l.rate) AS amount) a
 CROSS JOIN LATERAL erp.gst_split(a.amount, l.gst_rate, n.inter_state) t;

CREATE FUNCTION debit_note_totals(p_note bigint, OUT taxable numeric, OUT cgst numeric, OUT sgst numeric, OUT igst numeric, OUT round_off numeric, OUT grand_total numeric)
LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(amount), 0.00), coalesce(sum(cgst), 0.00), coalesce(sum(sgst), 0.00), coalesce(sum(igst), 0.00),
         round(coalesce(sum(amount + cgst + sgst + igst), 0.00), 0) - coalesce(sum(amount + cgst + sgst + igst), 0.00),
         round(coalesce(sum(amount + cgst + sgst + igst), 0.00), 0)
    FROM erp.purchase_debit_note_line_calc WHERE note_id = p_note
$$;

-- D04: what the vendor still has to be paid on a posted bill: its total less every posted debit note against it.
-- Payments join this in Phase 4. B13: only posted bills count.
CREATE FUNCTION bill_balance(p_bill bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT (SELECT grand_total FROM erp.bill_totals(b.id))
         - coalesce((SELECT sum((erp.debit_note_totals(n.id)).grand_total) FROM erp.purchase_debit_note n WHERE n.bill_id = b.id AND n.status = 'posted'), 0.00)
    FROM erp.purchase_bill b WHERE b.id = p_bill AND b.status = 'posted'
$$;

CREATE FUNCTION purchase_debit_note_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a bigint := erp.actor_id();
  b erp.purchase_bill;
  ours char(2);
  theirs char(2);
  t record;
  ret numeric;
  used numeric;
  tot numeric;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.bill.create', 'raise a debit note');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL THEN RAISE EXCEPTION 'A debit note starts as a draft; it gets its number when it is posted' USING ERRCODE = 'restrict_violation'; END IF;
  ELSE
    IF OLD.status <> 'draft' AND (to_jsonb(NEW) - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version') THEN
      RAISE EXCEPTION 'A % debit note never changes', OLD.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.company_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'A debit note''s maker never changes' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.bill_id IS NOT NULL THEN
    SELECT * INTO b FROM erp.purchase_bill WHERE id = NEW.bill_id;
    IF b.status <> 'posted' OR b.vendor_id <> NEW.vendor_id THEN
      RAISE EXCEPTION 'A debit note is raised from a posted bill of the same vendor (D01)' USING ERRCODE = 'restrict_violation';
    END IF;
    NEW.inter_state := b.inter_state;
  ELSE
    SELECT state_code INTO ours FROM erp.company WHERE id = NEW.company_id;
    SELECT state_code INTO theirs FROM erp.vendor WHERE id = NEW.vendor_id;
    NEW.inter_state := ours IS DISTINCT FROM theirs;
  END IF;
  IF NEW.vendor_return_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.vendor_return WHERE id = NEW.vendor_return_id AND vendor_id = NEW.vendor_id AND settlement = 'debit_note') THEN
    RAISE EXCEPTION 'A return challan of this vendor whose settlement is a debit note is needed (D01)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status <> OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('posted', 'cancelled'))) THEN
      RAISE EXCEPTION 'A % debit note cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'cancelled' THEN PERFORM erp.require_actor('purchase.bill.create', 'cancel a draft debit note'); END IF;
    IF NEW.status = 'posted' THEN
      PERFORM erp.require_actor('purchase.bill.approve', 'post a debit note');
      IF a IS NOT NULL AND a = OLD.created_by THEN RAISE EXCEPTION 'The person who raised a debit note cannot post it (A01)' USING ERRCODE = 'restrict_violation'; END IF;
      IF NEW.number IS NULL THEN RAISE EXCEPTION 'A posted debit note has its number' USING ERRCODE = 'restrict_violation'; END IF;
      SELECT grand_total INTO tot FROM erp.debit_note_totals(NEW.id);
      IF tot <= 0 THEN RAISE EXCEPTION 'A debit note has no value yet' USING ERRCODE = 'restrict_violation'; END IF;
      IF NEW.bill_id IS NOT NULL AND tot > erp.bill_balance(NEW.bill_id) THEN
        RAISE EXCEPTION 'The debit notes would be more than the bill: its balance is ₹%', erp.bill_balance(NEW.bill_id) USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.vendor_return_id IS NOT NULL THEN
        SELECT coalesce(sum(weight_kg), 0) INTO ret FROM erp.vendor_return_line WHERE return_id = NEW.vendor_return_id;
        SELECT coalesce(sum(l.weight_kg), 0) INTO used FROM erp.purchase_debit_note n JOIN erp.purchase_debit_note_line l ON l.note_id = n.id AND l.line_kind = 'material'
         WHERE n.vendor_return_id = NEW.vendor_return_id AND n.status = 'posted' AND n.id <> NEW.id;
        IF used + coalesce((SELECT sum(weight_kg) FROM erp.purchase_debit_note_line WHERE note_id = NEW.id AND line_kind = 'material'), 0) > ret THEN
          RAISE EXCEPTION 'More kg are debited than the return challan carried back (%)', ret USING ERRCODE = 'restrict_violation';
        END IF;
      END IF;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM erp.require_actor('purchase.bill.create', 'change a debit note');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_debit_note_guard BEFORE INSERT OR UPDATE ON purchase_debit_note FOR EACH ROW EXECUTE FUNCTION purchase_debit_note_guard();
CREATE TRIGGER purchase_debit_note_no_delete BEFORE DELETE ON purchase_debit_note FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_purchase_debit_note_row_version BEFORE UPDATE ON purchase_debit_note FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION purchase_debit_note_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  nid bigint := CASE WHEN TG_OP = 'DELETE' THEN OLD.note_id ELSE NEW.note_id END;
  n erp.purchase_debit_note;
BEGIN
  SELECT * INTO n FROM erp.purchase_debit_note WHERE id = nid;
  IF n.status <> 'draft' THEN RAISE EXCEPTION 'The lines of a % debit note do not change', n.status USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('purchase.bill.create', 'change a debit note');
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.bill_line_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.purchase_bill_line WHERE id = NEW.bill_line_id AND bill_id = n.bill_id) THEN
    RAISE EXCEPTION 'A debit note line follows a line of the bill it is raised from (D01)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF n.kind = 'return' AND NEW.line_kind = 'material' AND NEW.weight_kg IS NULL THEN
    RAISE EXCEPTION 'A returned line says its kg (D02)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_debit_note_line_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_debit_note_line FOR EACH ROW EXECUTE FUNCTION purchase_debit_note_line_guard();
CREATE TRIGGER zz_purchase_debit_note_line_row_version BEFORE UPDATE ON purchase_debit_note_line FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION debit_note_post(p_note bigint) RETURNS erp.purchase_debit_note LANGUAGE plpgsql AS $$
DECLARE n erp.purchase_debit_note; dn erp.document_number;
BEGIN
  SELECT * INTO n FROM erp.purchase_debit_note WHERE id = p_note FOR UPDATE;
  IF n.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft debit note is posted' USING ERRCODE = 'restrict_violation'; END IF;
  dn := erp.next_document_number('purchase_debit_note', 'purchase_debit_note', erp.today_ist(), erp.actor_id());
  UPDATE erp.purchase_debit_note SET status = 'posted', number = dn.formatted, document_number_id = dn.id, dn_date = erp.today_ist(),
         posted_by = erp.actor_id(), posted_at = now() WHERE id = p_note RETURNING * INTO n;
  RETURN n;
END $$;

-- The return challans waiting for their debit note (Q10 → D01): settlement "debit note" and no live debit note yet.
CREATE VIEW debit_note_pending AS
SELECT r.id AS return_id, r.number, r.return_date, r.vendor_id,
       (SELECT sum(weight_kg) FROM erp.vendor_return_line WHERE return_id = r.id) AS weight_kg
  FROM erp.vendor_return r
 WHERE r.settlement = 'debit_note'
   AND NOT EXISTS (SELECT 1 FROM erp.purchase_debit_note n WHERE n.vendor_return_id = r.id AND n.status <> 'cancelled');

-- B13: only posted bills count in payables; the balance falls with each debit note (D04).
CREATE VIEW payable_bill AS
SELECT b.id AS bill_id, b.number, b.vendor_id, b.invoice_date, b.due_date, b.vendor_invoice_no,
       (SELECT grand_total FROM erp.bill_totals(b.id)) AS total, erp.bill_balance(b.id) AS balance
  FROM erp.purchase_bill b WHERE b.status = 'posted';

-- F05: a transporter's bill is payable to the transporter once it is posted and any approval is given.
CREATE VIEW payable_transporter_bill AS
SELECT t.id AS transporter_bill_id, t.transporter_id, t.bill_no, t.bill_date, t.lr_no, t.amount, t.gst_rate,
       t.amount + round(t.amount * t.gst_rate / 100, 2) AS total
  FROM erp.transporter_bill t WHERE t.status = 'posted' AND t.approval <> 'pending';

-- -----------------------------------------------------------------------------
-- 9. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('purchase_bill');
SELECT erp.enable_audit('purchase_bill_grn');
SELECT erp.enable_audit('purchase_bill_line');
SELECT erp.enable_audit('purchase_bill_charge');
SELECT erp.enable_audit('transporter_bill');
SELECT erp.enable_audit('transporter_bill_grn');
SELECT erp.enable_audit('purchase_bill_amendment');
SELECT erp.enable_audit('purchase_debit_note');
SELECT erp.enable_audit('purchase_debit_note_line');

GRANT SELECT, INSERT, UPDATE ON purchase_bill, purchase_bill_grn, transporter_bill, purchase_bill_amendment, purchase_debit_note TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON purchase_bill_line, purchase_bill_charge, purchase_debit_note_line TO erp_app;
GRANT SELECT, INSERT ON transporter_bill_grn TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE purchase_bill_id_seq, purchase_bill_grn_id_seq, purchase_bill_line_id_seq, purchase_bill_charge_id_seq,
  transporter_bill_id_seq, transporter_bill_grn_id_seq, purchase_bill_amendment_id_seq, purchase_debit_note_id_seq, purchase_debit_note_line_id_seq TO erp_app;
GRANT SELECT ON purchase_bill_line_calc, purchase_bill_charge_calc, bill_line_landed, purchase_debit_note_line_calc, debit_note_pending, payable_bill, payable_transporter_bill TO erp_app;
