-- =============================================================================
-- 034 — Collections: write-off journals, promises to pay, post-dated cheques, interest claims, reminders (Phase 4c)
--
-- Rules: docs/blueprint/Money.md M12 (small differences by a journal with a reason, to Tally; above the limit the Owner
-- approves), M14 (post-dated cheque register), U05 (interest claims approved, waived or settled, the working sent with the
-- period dates), U06 (one reminder schedule; a final notice needs approval), U07 (a receipt closes the promise; missed
-- promises on the follow-up list).
-- Changes to merged objects: invoice_balance takes posted write-offs off; tally_voucher takes the write-off journal;
-- tally_connection gets the write-off ledger. Every earlier row still passes.
-- Not here: sending reminders by WhatsApp or email (needs the messaging set-up), the interest debit note (U05: a new GST
-- document, open question for the CA).
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

ALTER TABLE money_settings ADD COLUMN interest_rate_pct numeric(5,2) NOT NULL DEFAULT 18.00 CONSTRAINT money_settings_interest_check CHECK (interest_rate_pct BETWEEN 0 AND 36);   -- [PENDING U05-rate]
ALTER TABLE tally_connection ADD COLUMN writeoff_ledger_id bigint REFERENCES tally_ledger;   -- M12: small differences and discounts are debited here

-- -----------------------------------------------------------------------------
-- M12: a write-off journal closes a small difference on an invoice.
-- -----------------------------------------------------------------------------
CREATE TABLE money_writeoff (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id   smallint NOT NULL REFERENCES company,
  invoice_id   bigint NOT NULL REFERENCES sales_invoice,
  amount       numeric(14,2) NOT NULL CONSTRAINT money_writeoff_amount_check CHECK (amount > 0),
  kind         text NOT NULL CONSTRAINT money_writeoff_kind_check CHECK (kind IN ('bank_charges', 'cash_discount', 'round_off', 'other')),
  reason       text NOT NULL CONSTRAINT money_writeoff_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  status       text NOT NULL DEFAULT 'pending' CONSTRAINT money_writeoff_status_check CHECK (status IN ('pending', 'posted', 'refused')),
  entered_by   bigint NOT NULL REFERENCES app_user,
  entered_at   timestamptz NOT NULL DEFAULT now(),
  decided_by   bigint REFERENCES app_user,
  decided_at   timestamptz,
  decide_note  text CONSTRAINT money_writeoff_note_check CHECK (length(decide_note) <= 300),
  row_version  bigint NOT NULL DEFAULT 1
);
CREATE INDEX money_writeoff_invoice ON money_writeoff (invoice_id) WHERE status = 'posted';

CREATE OR REPLACE FUNCTION invoice_balance(p_invoice bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN i.status = 'posted' THEN (erp.invoice_totals(i.id)).grand_total
              - coalesce((SELECT sum((erp.credit_note_totals(n.id)).grand_total) FROM erp.sales_credit_note n WHERE n.invoice_id = i.id AND n.status = 'posted'), 0)
              - coalesce((SELECT sum(a.amount) FROM erp.receipt_allocation a JOIN erp.receipt r ON r.id = a.receipt_id WHERE a.invoice_id = i.id AND a.undone_at IS NULL AND r.status = 'posted'), 0)
              - coalesce((SELECT sum(w.amount) FROM erp.money_writeoff w WHERE w.invoice_id = i.id AND w.status = 'posted'), 0)
         ELSE 0.00 END::numeric(14,2)
    FROM erp.sales_invoice i WHERE i.id = p_invoice
$$;

CREATE FUNCTION money_writeoff_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE lim numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A write-off is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  SELECT writeoff_limit INTO lim FROM erp.money_settings WHERE company_id = NEW.company_id;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('money.receipt.create', 'write off a small difference');
    IF NEW.amount > erp.invoice_balance(NEW.invoice_id) THEN
      RAISE EXCEPTION 'The write-off is more than the invoice still owes (%)', erp.invoice_balance(NEW.invoice_id) USING ERRCODE = 'restrict_violation';
    END IF;
    -- M12: up to the limit Accounts writes off at once; above it the Owner approves.
    NEW.status := CASE WHEN NEW.amount <= lim THEN 'posted' ELSE 'pending' END;
    IF NEW.status = 'posted' THEN NEW.decided_by := NEW.entered_by; NEW.decided_at := now(); END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'A % write-off never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF (to_jsonb(NEW) - 'status' - 'decided_by' - 'decided_at' - 'decide_note' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'decided_by' - 'decided_at' - 'decide_note' - 'row_version') THEN
    RAISE EXCEPTION 'Only the Owner''s decision changes on a write-off' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('owner', 'approve a write-off above the limit');
  IF NEW.status = 'posted' AND NEW.amount > erp.invoice_balance(NEW.invoice_id) THEN
    RAISE EXCEPTION 'The invoice now owes less than this write-off (%)', erp.invoice_balance(NEW.invoice_id) USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER money_writeoff_guard BEFORE INSERT OR UPDATE OR DELETE ON money_writeoff FOR EACH ROW EXECUTE FUNCTION money_writeoff_guard();
CREATE TRIGGER zz_money_writeoff_row_version BEFORE UPDATE ON money_writeoff FOR EACH ROW EXECUTE FUNCTION bump_row_version();

ALTER TABLE tally_voucher DROP CONSTRAINT tally_voucher_source_check;
ALTER TABLE tally_voucher ADD CONSTRAINT tally_voucher_source_check CHECK (source_type IN ('purchase_bill', 'purchase_debit_note', 'sales_invoice', 'sales_credit_note', 'receipt', 'vendor_payment',
                                                                                         'sales_invoice_cancel', 'receipt_cancel', 'money_writeoff'));
CREATE FUNCTION tally_queue_writeoff() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'posted' AND (TG_OP = 'INSERT' OR OLD.status <> 'posted') THEN
    PERFORM set_config('erp.tally_queueing', 'on', true);
    INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
    SELECT NEW.company_id, 'money_writeoff', NEW.id, 'Journal', 'WO-' || i.number || '-' || NEW.id, erp.today_ist(), c.legal_name, NEW.amount
      FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id WHERE i.id = NEW.invoice_id ON CONFLICT DO NOTHING;
    PERFORM set_config('erp.tally_queueing', '', true);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tally_queue_writeoff AFTER INSERT OR UPDATE ON money_writeoff FOR EACH ROW EXECUTE FUNCTION tally_queue_writeoff();

-- -----------------------------------------------------------------------------
-- U07: promises to pay; a receipt from the customer closes them.
-- -----------------------------------------------------------------------------
CREATE TABLE payment_promise (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id    bigint NOT NULL REFERENCES customer,
  promised_date  date NOT NULL,
  amount         numeric(14,2) NOT NULL CONSTRAINT payment_promise_amount_check CHECK (amount > 0),
  note           text CONSTRAINT payment_promise_note_check CHECK (length(note) <= 300),
  status         text NOT NULL DEFAULT 'open' CONSTRAINT payment_promise_status_check CHECK (status IN ('open', 'kept', 'withdrawn')),
  receipt_id     bigint REFERENCES receipt,
  entered_by     bigint NOT NULL REFERENCES app_user,
  entered_at     timestamptz NOT NULL DEFAULT now(),
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT payment_promise_kept CHECK ((status = 'kept') = (receipt_id IS NOT NULL))
);
CREATE FUNCTION payment_promise_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A promise is never deleted: withdraw it' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN PERFORM erp.require_actor('money.receipt.create', 'note a promise to pay'); RETURN NEW; END IF;
  IF OLD.status <> 'open' THEN RAISE EXCEPTION 'A % promise never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_promise_guard BEFORE INSERT OR UPDATE OR DELETE ON payment_promise FOR EACH ROW EXECUTE FUNCTION payment_promise_guard();
CREATE TRIGGER zz_payment_promise_row_version BEFORE UPDATE ON payment_promise FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION receipt_closes_promise() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE erp.payment_promise SET status = 'kept', receipt_id = NEW.id WHERE customer_id = NEW.customer_id AND status = 'open';
  RETURN NULL;
END $$;
CREATE TRIGGER receipt_closes_promise AFTER INSERT ON receipt FOR EACH ROW WHEN (NEW.status = 'posted') EXECUTE FUNCTION receipt_closes_promise();

-- -----------------------------------------------------------------------------
-- M14: post-dated cheques — held, deposited on the cheque date, cleared into a receipt (or returned).
-- -----------------------------------------------------------------------------
CREATE TABLE pdc_cheque (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id   smallint NOT NULL REFERENCES company,
  customer_id  bigint NOT NULL REFERENCES customer,
  cheque_no    text NOT NULL CONSTRAINT pdc_cheque_no_check CHECK (cheque_no ~ '^[0-9]{6}$'),
  bank         text NOT NULL CONSTRAINT pdc_cheque_bank_check CHECK (btrim(bank) <> '' AND length(bank) <= 80),
  cheque_date  date NOT NULL,
  amount       numeric(14,2) NOT NULL CONSTRAINT pdc_cheque_amount_check CHECK (amount > 0),
  status       text NOT NULL DEFAULT 'held' CONSTRAINT pdc_cheque_status_check CHECK (status IN ('held', 'deposited', 'cleared', 'returned', 'cancelled')),
  status_note  text CONSTRAINT pdc_cheque_note_check CHECK (length(status_note) <= 300),
  receipt_id   bigint REFERENCES receipt,
  entered_by   bigint NOT NULL REFERENCES app_user,
  entered_at   timestamptz NOT NULL DEFAULT now(),
  row_version  bigint NOT NULL DEFAULT 1,
  CONSTRAINT pdc_cheque_once UNIQUE (customer_id, bank, cheque_no),
  CONSTRAINT pdc_cheque_cleared CHECK ((status = 'cleared') = (receipt_id IS NOT NULL))
);
CREATE FUNCTION pdc_cheque_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A cheque in the register is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('money.receipt.create', 'keep the post-dated cheque register');
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'held' THEN RAISE EXCEPTION 'A cheque comes into the register as held' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('cleared', 'returned', 'cancelled') THEN RAISE EXCEPTION 'A % cheque never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF NOT ((OLD.status = 'held' AND NEW.status IN ('deposited', 'cancelled')) OR (OLD.status = 'deposited' AND NEW.status IN ('cleared', 'returned')) OR OLD.status = NEW.status) THEN
    RAISE EXCEPTION 'A % cheque cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'deposited' AND OLD.status = 'held' AND NEW.cheque_date > erp.today_ist() THEN
    RAISE EXCEPTION 'The cheque is dated %: it is deposited on or after that date (M14)', to_char(NEW.cheque_date, 'DD Mon YYYY') USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pdc_cheque_guard BEFORE INSERT OR UPDATE OR DELETE ON pdc_cheque FOR EACH ROW EXECUTE FUNCTION pdc_cheque_guard();
CREATE TRIGGER zz_pdc_cheque_row_version BEFORE UPDATE ON pdc_cheque FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- U05: interest claims on late invoices. The working: invoice, due date, the date it was paid (or the claim date), days
-- late and the rate; amount = amount due × rate × days ÷ 365, to the paisa. [PENDING U05-basis]
-- -----------------------------------------------------------------------------
CREATE TABLE interest_claim (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id   bigint NOT NULL REFERENCES sales_invoice,
  principal    numeric(14,2) NOT NULL CONSTRAINT interest_claim_principal_check CHECK (principal > 0),
  from_date    date NOT NULL,
  to_date      date NOT NULL,
  rate_pct     numeric(5,2) NOT NULL CONSTRAINT interest_claim_rate_check CHECK (rate_pct > 0),
  days         integer GENERATED ALWAYS AS (to_date - from_date) STORED,
  amount       numeric(14,2) GENERATED ALWAYS AS (round(principal * rate_pct * (to_date - from_date) / 36500, 2)) STORED,
  status       text NOT NULL DEFAULT 'claimed' CONSTRAINT interest_claim_status_check CHECK (status IN ('claimed', 'approved', 'waived', 'settled')),
  status_note  text CONSTRAINT interest_claim_note_check CHECK (length(status_note) <= 300),
  entered_by   bigint NOT NULL REFERENCES app_user,
  entered_at   timestamptz NOT NULL DEFAULT now(),
  decided_by   bigint REFERENCES app_user,
  row_version  bigint NOT NULL DEFAULT 1,
  CONSTRAINT interest_claim_period CHECK (to_date > from_date)
);
CREATE UNIQUE INDEX interest_claim_open_once ON interest_claim (invoice_id) WHERE status IN ('claimed', 'approved');
CREATE FUNCTION interest_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An interest claim is never deleted: waive it' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('money.receipt.create', 'work out interest on a late invoice');
    IF NEW.status <> 'claimed' THEN RAISE EXCEPTION 'An interest claim starts as worked out' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('waived', 'settled') THEN RAISE EXCEPTION 'A % interest claim never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF (NEW.invoice_id, NEW.principal, NEW.from_date, NEW.to_date, NEW.rate_pct) IS DISTINCT FROM (OLD.invoice_id, OLD.principal, OLD.from_date, OLD.to_date, OLD.rate_pct) THEN
    RAISE EXCEPTION 'An interest claim''s working does not change: waive it and work it out again' USING ERRCODE = 'restrict_violation';
  END IF;
  -- U05: the Owner approves or waives; a settled claim follows an approved one.
  IF NEW.status IN ('approved', 'waived') THEN PERFORM erp.require_actor('owner', 'approve or waive an interest claim'); END IF;
  IF NEW.status = 'settled' AND OLD.status <> 'approved' THEN RAISE EXCEPTION 'An interest claim is approved before it is settled (U05)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER interest_claim_guard BEFORE INSERT OR UPDATE OR DELETE ON interest_claim FOR EACH ROW EXECUTE FUNCTION interest_claim_guard();
CREATE TRIGGER zz_interest_claim_row_version BEFORE UPDATE ON interest_claim FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- U06: one reminder schedule — 3 days before due, on the due date, 7 days overdue, 30 days overdue (final).
-- -----------------------------------------------------------------------------
CREATE TABLE reminder_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id   bigint NOT NULL REFERENCES sales_invoice,
  stage        text NOT NULL CONSTRAINT reminder_log_stage_check CHECK (stage IN ('before', 'due', 'overdue', 'final')),
  channel      text NOT NULL CONSTRAINT reminder_log_channel_check CHECK (channel IN ('whatsapp', 'email', 'phone')),
  approved_by  bigint REFERENCES app_user,
  sent_by      bigint NOT NULL REFERENCES app_user,
  sent_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reminder_log_once UNIQUE (invoice_id, stage),
  CONSTRAINT reminder_log_final_approved CHECK (stage <> 'final' OR approved_by IS NOT NULL)
);
CREATE FUNCTION reminder_log_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'A reminder sent stays on record' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('money.receipt.create', 'send a payment reminder');
  -- U06: a final notice keeps the approval of the Owner or the Accounts head.
  IF NEW.stage = 'final' AND NOT EXISTS (SELECT 1 FROM erp.user_role ur JOIN erp.role r ON r.id = ur.role_id WHERE ur.user_id = NEW.approved_by AND (r.is_owner OR r.key = 'accounts_head')) THEN
    RAISE EXCEPTION 'A final notice is approved by the Owner or the Accounts head (U06)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reminder_log_guard BEFORE INSERT OR UPDATE OR DELETE ON reminder_log FOR EACH ROW EXECUTE FUNCTION reminder_log_guard();

-- Reminders due today: the unpaid invoices at one of the four steps, not yet reminded at that step.
CREATE VIEW reminder_due AS
SELECT r.invoice_id, r.number, r.customer_id, r.due_date, r.balance, x.stage
  FROM erp.receivable r
 CROSS JOIN LATERAL (SELECT CASE erp.today_ist() - r.due_date WHEN -3 THEN 'before' WHEN 0 THEN 'due' WHEN 7 THEN 'overdue' ELSE CASE WHEN erp.today_ist() - r.due_date >= 30 THEN 'final' END END AS stage) x
 WHERE r.balance > 0 AND x.stage IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.reminder_log l WHERE l.invoice_id = r.invoice_id AND l.stage = x.stage);

SELECT erp.enable_audit('money_writeoff');
SELECT erp.enable_audit('payment_promise');
SELECT erp.enable_audit('pdc_cheque');
SELECT erp.enable_audit('interest_claim');
SELECT erp.enable_audit('reminder_log');
GRANT SELECT, INSERT, UPDATE ON money_writeoff, payment_promise, pdc_cheque, interest_claim TO erp_app;
GRANT SELECT, INSERT ON reminder_log TO erp_app;
GRANT SELECT ON reminder_due TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
