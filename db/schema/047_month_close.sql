-- =============================================================================
-- 047 — Closing a month, and who was sent an invoice
--
-- Rules: Purchase A05 (bills lock when the month is closed in accounts), Money M03 and Sales I06 (a date a few days back
-- only within an open month), Sales I23 (an invoice sent to the customer is recorded: who, how and when).
-- A closed month takes no new receipt, invoice, credit note, bill, debit note or payment with a date in it, and none of
-- them is cancelled or changed there. A cheque that bounces later is still recorded: it is news of today.
-- [PENDING A05-who] the Accounts head or an Owner closes a month; only an Owner opens it again, with a reason.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE TABLE month_close (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id     smallint NOT NULL REFERENCES company,
  month          date NOT NULL CONSTRAINT month_close_first CHECK (month = date_trunc('month', month)::date),
  closed_by      bigint NOT NULL REFERENCES app_user,
  closed_at      timestamptz NOT NULL DEFAULT now(),
  reopened_by    bigint REFERENCES app_user,
  reopened_at    timestamptz,
  reopen_reason  text CONSTRAINT month_close_reason_check CHECK (length(reopen_reason) <= 300),
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT month_close_reopened CHECK ((reopened_at IS NULL) = (reopened_by IS NULL) AND (reopened_at IS NULL OR btrim(coalesce(reopen_reason, '')) <> ''))
);
CREATE UNIQUE INDEX month_close_once ON month_close (company_id, month) WHERE reopened_at IS NULL;

CREATE FUNCTION month_close_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A closed month is opened again with a reason, never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.bill.approve', 'close a month');
    IF NEW.month >= date_trunc('month', erp.today_ist())::date THEN RAISE EXCEPTION 'Only a month that is over can be closed (A05)' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.reopened_at IS NOT NULL THEN RAISE EXCEPTION 'A month is closed first' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  PERFORM erp.require_actor('owner', 'open a closed month again');
  IF OLD.reopened_at IS NOT NULL OR (NEW.company_id, NEW.month, NEW.closed_by, NEW.closed_at) IS DISTINCT FROM (OLD.company_id, OLD.month, OLD.closed_by, OLD.closed_at) THEN
    RAISE EXCEPTION 'A closed month only changes by being opened again, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER month_close_guard BEFORE INSERT OR UPDATE OR DELETE ON month_close FOR EACH ROW EXECUTE FUNCTION month_close_guard();
CREATE TRIGGER zz_month_close_row_version BEFORE UPDATE ON month_close FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- The document's date (the column named by the trigger), before and after the change, is in an open month.
CREATE FUNCTION month_open_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d date;
BEGIN
  IF NOT to_jsonb(NEW) ? TG_ARGV[0] THEN RAISE EXCEPTION '% has no date called %', TG_TABLE_NAME, TG_ARGV[0]; END IF;
  FOR d IN SELECT DISTINCT x::date FROM unnest(ARRAY[to_jsonb(NEW) ->> TG_ARGV[0], CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ->> TG_ARGV[0] END]) x WHERE x IS NOT NULL LOOP
    -- FOR SHARE: a month being closed at this moment waits for this document, or the other way round.
    PERFORM 1 FROM erp.company WHERE id = NEW.company_id FOR KEY SHARE;
    IF EXISTS (SELECT 1 FROM erp.month_close m WHERE m.company_id = NEW.company_id AND m.reopened_at IS NULL AND m.month = date_trunc('month', d)::date) THEN
      RAISE EXCEPTION '% is closed in accounts: use a date in an open month, or ask an Owner to open it again (A05)', to_char(d, 'FMMonth YYYY') USING ERRCODE = 'restrict_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER aa_month_open BEFORE INSERT ON receipt FOR EACH ROW EXECUTE FUNCTION month_open_guard('receipt_date');
CREATE TRIGGER aa_month_open_change BEFORE UPDATE ON receipt FOR EACH ROW WHEN (NEW.status = 'cancelled' OR NEW.customer_id <> OLD.customer_id) EXECUTE FUNCTION month_open_guard('receipt_date');
CREATE TRIGGER aa_month_open BEFORE UPDATE OF status ON sales_invoice FOR EACH ROW WHEN (NEW.status = 'posted' OR OLD.status = 'posted') EXECUTE FUNCTION month_open_guard('invoice_date');
CREATE TRIGGER aa_month_open BEFORE UPDATE OF status ON sales_credit_note FOR EACH ROW WHEN (NEW.status = 'posted' OR OLD.status = 'posted') EXECUTE FUNCTION month_open_guard('note_date');
CREATE TRIGGER aa_month_open BEFORE UPDATE ON purchase_bill FOR EACH ROW WHEN (NEW.status = 'posted' OR OLD.status = 'posted') EXECUTE FUNCTION month_open_guard('bill_date');
CREATE TRIGGER aa_month_open BEFORE UPDATE OF status ON purchase_debit_note FOR EACH ROW WHEN (NEW.status = 'posted' OR OLD.status = 'posted') EXECUTE FUNCTION month_open_guard('dn_date');
CREATE TRIGGER aa_month_open BEFORE INSERT OR UPDATE OF status, approval ON transporter_bill FOR EACH ROW EXECUTE FUNCTION month_open_guard('bill_date');
CREATE TRIGGER aa_month_open BEFORE UPDATE OF status ON vendor_payment FOR EACH ROW WHEN (NEW.status IN ('approved', 'paid')) EXECUTE FUNCTION month_open_guard('payment_date');

-- I23: each time an invoice was sent to the customer. Nothing is changed or removed here.
CREATE TABLE invoice_sent (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id  bigint NOT NULL REFERENCES sales_invoice,
  via         text NOT NULL CONSTRAINT invoice_sent_via_check CHECK (via IN ('whatsapp', 'email', 'hand', 'other')),
  sent_to     text NOT NULL CONSTRAINT invoice_sent_to_check CHECK (btrim(sent_to) <> '' AND length(sent_to) <= 200),
  sent_by     bigint NOT NULL REFERENCES app_user,
  sent_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invoice_sent_invoice_ix ON invoice_sent (invoice_id);
CREATE FUNCTION invoice_sent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'What was noted as sent never changes (I23)' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('sales.invoice.create', 'note that an invoice was sent');
  IF (SELECT status FROM erp.sales_invoice WHERE id = NEW.invoice_id) <> 'posted' THEN RAISE EXCEPTION 'Only a posted invoice is sent to the customer (I23)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_sent_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_sent FOR EACH ROW EXECUTE FUNCTION invoice_sent_guard();

SELECT erp.enable_audit('month_close');
SELECT erp.enable_audit('invoice_sent');
GRANT SELECT, INSERT, UPDATE ON month_close TO erp_app;
GRANT SELECT, INSERT ON invoice_sent TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
