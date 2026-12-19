-- =============================================================================
-- 031 — Receipts from customers and payments to vendors (Phase 4c)
--
-- Rules: docs/blueprint/Money.md M01–M17, U01–U04, W01–W15, X01, X04, X05; Sales S09, I18, I19.
-- Links: a receipt is allocated to posted invoices (030); what is not allocated stays on account as an advance (M09),
-- and an advance against a sales order lets its challan go (S09). A vendor payment is made against posted purchase and
-- transporter bills (022) and lowers what they still owe. The invoice and bill balances are replaced to count them.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- Money settings: the limits the money rules use, changed by an Owner.
CREATE TABLE money_settings (
  company_id         smallint PRIMARY KEY REFERENCES company,
  cash_receipt_limit numeric(14,2) NOT NULL DEFAULT 199999.99 CONSTRAINT money_settings_cash_in_check CHECK (cash_receipt_limit >= 0),   -- X05: under ₹2 lakh a day
  cash_payment_limit numeric(14,2) NOT NULL DEFAULT 10000.00  CONSTRAINT money_settings_cash_out_check CHECK (cash_payment_limit >= 0),   -- X04
  cash_transporter_limit numeric(14,2) NOT NULL DEFAULT 35000.00 CONSTRAINT money_settings_cash_tr_check CHECK (cash_transporter_limit >= 0),
  writeoff_limit     numeric(14,2) NOT NULL DEFAULT 100.00 CONSTRAINT money_settings_writeoff_check CHECK (writeoff_limit >= 0),   -- [PENDING M10-limit]
  grace_days         smallint NOT NULL DEFAULT 0 CONSTRAINT money_settings_grace_check CHECK (grace_days BETWEEN 0 AND 60),          -- U03
  row_version        bigint NOT NULL DEFAULT 1
);
INSERT INTO money_settings (company_id) SELECT id FROM company;
CREATE FUNCTION money_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'The money settings are never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('company.settings', 'change the money settings');
  RETURN NEW;
END $$;
CREATE TRIGGER money_settings_guard BEFORE UPDATE OR DELETE ON money_settings FOR EACH ROW EXECUTE FUNCTION money_settings_guard();
CREATE TRIGGER zz_money_settings_row_version BEFORE UPDATE ON money_settings FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 1. Receipts (M01–M17)
-- -----------------------------------------------------------------------------
CREATE TABLE receipt (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT receipt_number_key UNIQUE,                   -- RCT/26-27/0001 (M01)
  document_number_id  bigint REFERENCES document_number,
  customer_id         bigint NOT NULL REFERENCES customer,
  receipt_date        date NOT NULL,
  amount              numeric(14,2) NOT NULL CONSTRAINT receipt_amount_check CHECK (amount > 0),
  mode                text NOT NULL CONSTRAINT receipt_mode_check CHECK (mode IN ('neft', 'rtgs', 'upi', 'imps', 'cheque', 'dd', 'cash')),
  bank                text CONSTRAINT receipt_bank_check CHECK (length(bank) <= 80),                  -- our bank it went into
  cheque_no           text CONSTRAINT receipt_cheque_check CHECK (cheque_no ~ '^[0-9]{6}$'),
  cheque_date         date,
  utr                 text CONSTRAINT receipt_utr_check CHECK (length(utr) BETWEEN 6 AND 30),
  utr_key             text GENERATED ALWAYS AS (upper(regexp_replace(utr, '\s', '', 'g'))) STORED,
  tds_amount          numeric(14,2) NOT NULL DEFAULT 0 CONSTRAINT receipt_tds_check CHECK (tds_amount >= 0),   -- the TDS the customer deducted (M)
  tds_section         text CONSTRAINT receipt_tds_section_check CHECK (tds_section IN ('194Q', '194C', '194J', '194H')),   -- M11
  tds_seen_on         date,                                                       -- M11: seen in Form 26AS, or its certificate came
  tds_seen_by         bigint REFERENCES app_user,
  advance_order_id    bigint REFERENCES sales_order,                              -- an advance against an order (S09, I18)
  note                text CONSTRAINT receipt_note_check CHECK (length(note) <= 300),
  status              text NOT NULL DEFAULT 'posted' CONSTRAINT receipt_status_check CHECK (status IN ('posted', 'bounced', 'cancelled')),
  status_reason       text CONSTRAINT receipt_reason_check CHECK (length(status_reason) <= 300),
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT receipt_cheque CHECK ((mode = 'cheque') = (cheque_no IS NOT NULL)),   -- the cheque number is compulsory for a cheque
  CONSTRAINT receipt_tds_seen CHECK ((tds_seen_on IS NULL) = (tds_seen_by IS NULL) AND (tds_seen_on IS NULL OR tds_amount > 0)),
  CONSTRAINT receipt_closed CHECK (status = 'posted' OR btrim(coalesce(status_reason, '')) <> '')
);
-- The same cheque or UTR is never entered twice, for one customer or another (M).
CREATE UNIQUE INDEX receipt_utr_uq ON receipt (utr_key) WHERE utr_key IS NOT NULL AND status <> 'cancelled';
CREATE UNIQUE INDEX receipt_cheque_uq ON receipt (cheque_no, bank, cheque_date) WHERE cheque_no IS NOT NULL AND status <> 'cancelled';
CREATE INDEX receipt_customer_ix ON receipt (customer_id);

CREATE TABLE receipt_allocation (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_id   bigint NOT NULL REFERENCES receipt,
  invoice_id   bigint NOT NULL REFERENCES sales_invoice,
  amount       numeric(14,2) NOT NULL CONSTRAINT receipt_allocation_amount_check CHECK (amount > 0),
  made_by      bigint REFERENCES app_user,
  made_at      timestamptz NOT NULL DEFAULT now(),
  undone_by    bigint REFERENCES app_user,                                         -- M09: taken back off, with a reason
  undone_at    timestamptz,
  undo_reason  text CONSTRAINT receipt_allocation_reason_check CHECK (length(undo_reason) <= 300),
  row_version  bigint NOT NULL DEFAULT 1,
  CONSTRAINT receipt_allocation_undone CHECK ((undone_at IS NULL) = (undone_by IS NULL) AND (undone_at IS NULL OR btrim(coalesce(undo_reason, '')) <> ''))
);
CREATE INDEX receipt_allocation_invoice_ix ON receipt_allocation (invoice_id) WHERE undone_at IS NULL;

-- I19, M09: an invoice is owed its total less posted credit notes and receipts applied to it.
CREATE OR REPLACE FUNCTION invoice_balance(p_invoice bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN i.status = 'posted' THEN (erp.invoice_totals(i.id)).grand_total
              - coalesce((SELECT sum((erp.credit_note_totals(n.id)).grand_total) FROM erp.sales_credit_note n WHERE n.invoice_id = i.id AND n.status = 'posted'), 0)
              - coalesce((SELECT sum(a.amount) FROM erp.receipt_allocation a JOIN erp.receipt r ON r.id = a.receipt_id WHERE a.invoice_id = i.id AND a.undone_at IS NULL AND r.status = 'posted'), 0)
         ELSE 0.00 END::numeric(14,2)
    FROM erp.sales_invoice i WHERE i.id = p_invoice
$$;

-- M09: what of a receipt (with its TDS) is not yet applied to an invoice: money on account.
CREATE FUNCTION receipt_unallocated(p_receipt bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN r.status = 'posted' THEN r.amount + r.tds_amount - coalesce((SELECT sum(a.amount) FROM erp.receipt_allocation a WHERE a.receipt_id = r.id AND a.undone_at IS NULL), 0) ELSE 0.00 END
    FROM erp.receipt r WHERE r.id = p_receipt
$$;

-- S09: the advance of an order has come in when posted receipts against it cover it.
CREATE OR REPLACE FUNCTION sales_order_advance_received(p_order bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(sum(r.amount), 0.00) FROM erp.receipt r WHERE r.advance_order_id = p_order AND r.status = 'posted'
$$;

CREATE FUNCTION receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cash numeric; lim numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A receipt is never deleted: cancel it with a reason' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('money.receipt.create', 'enter a receipt');
  IF TG_OP = 'INSERT' THEN
    IF NEW.number IS NULL OR NEW.status <> 'posted' THEN RAISE EXCEPTION 'A receipt is entered with its number' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.receipt_date > erp.today_ist() THEN RAISE EXCEPTION 'The receipt date is in the future' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.advance_order_id IS NOT NULL AND (SELECT customer_id FROM erp.sales_order WHERE id = NEW.advance_order_id) <> NEW.customer_id THEN
      RAISE EXCEPTION 'That order is another customer''s' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.mode = 'cash' THEN   -- X05: cash of ₹2 lakh or more from one customer in a day is refused
      SELECT cash_receipt_limit INTO lim FROM erp.money_settings WHERE company_id = NEW.company_id;
      SELECT coalesce(sum(amount), 0) + NEW.amount INTO cash FROM erp.receipt WHERE customer_id = NEW.customer_id AND receipt_date = NEW.receipt_date AND mode = 'cash' AND status = 'posted';
      IF cash > lim THEN RAISE EXCEPTION 'Cash of ₹% from one customer in one day is above the ₹% allowed (X05)', cash, lim USING ERRCODE = 'restrict_violation'; END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'posted' THEN RAISE EXCEPTION 'A % receipt never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  -- M: a receipt entered for the wrong customer is moved, while nothing of it is applied.
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id AND EXISTS (SELECT 1 FROM erp.receipt_allocation WHERE receipt_id = OLD.id AND undone_at IS NULL) THEN
    RAISE EXCEPTION 'Take the receipt off its invoices before moving it to another customer' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - 'customer_id' - 'status' - 'status_reason' - 'note' - 'advance_order_id' - 'tds_seen_on' - 'tds_seen_by' - 'row_version' - 'utr_key')
      IS DISTINCT FROM (to_jsonb(OLD) - 'customer_id' - 'status' - 'status_reason' - 'note' - 'advance_order_id' - 'tds_seen_on' - 'tds_seen_by' - 'row_version' - 'utr_key') THEN
    RAISE EXCEPTION 'A receipt''s amount, date and bank details never change: cancel it and enter it again' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IN ('bounced', 'cancelled') THEN
    -- M: a bounced (or cancelled) receipt comes off every invoice it paid.
    UPDATE erp.receipt_allocation SET undone_by = erp.actor_id(), undone_at = now(), undo_reason = initcap(NEW.status) || ': ' || NEW.status_reason
     WHERE receipt_id = OLD.id AND undone_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt FOR EACH ROW EXECUTE FUNCTION receipt_guard();

-- M17: each move of a receipt to the right customer, so the statement of the wrong one shows the entry and its removal.
CREATE TABLE receipt_move (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_id        bigint NOT NULL REFERENCES receipt,
  from_customer_id  bigint NOT NULL REFERENCES customer,
  to_customer_id    bigint NOT NULL REFERENCES customer,
  reason            text NOT NULL CONSTRAINT receipt_move_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  moved_on          date NOT NULL DEFAULT erp.today_ist(),
  moved_by          bigint NOT NULL REFERENCES app_user
);
CREATE INDEX receipt_move_from_ix ON receipt_move (from_customer_id);
CREATE FUNCTION receipt_moved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF btrim(coalesce(current_setting('erp.reason', true), '')) = '' THEN RAISE EXCEPTION 'Say why the receipt is moved to another customer (M17)' USING ERRCODE = 'restrict_violation'; END IF;
  INSERT INTO erp.receipt_move (receipt_id, from_customer_id, to_customer_id, reason, moved_by)
  VALUES (NEW.id, OLD.customer_id, NEW.customer_id, left(current_setting('erp.reason', true), 300), erp.actor_id());
  RETURN NULL;
END $$;
CREATE TRIGGER receipt_moved AFTER UPDATE OF customer_id ON receipt FOR EACH ROW WHEN (NEW.customer_id <> OLD.customer_id) EXECUTE FUNCTION receipt_moved();
CREATE FUNCTION receipt_move_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' OR pg_trigger_depth() < 2 THEN RAISE EXCEPTION 'A move is written by moving the receipt, and never changes (M17)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receipt_move_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_move FOR EACH ROW EXECUTE FUNCTION receipt_move_guard();
CREATE TRIGGER zz_receipt_row_version BEFORE UPDATE ON receipt FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION receipt_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r erp.receipt; i erp.sales_invoice; free numeric; bal numeric;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An allocation is taken back with a reason, never deleted (M09)' USING ERRCODE = 'restrict_violation'; END IF;
  -- M08: money on account is applied by the posting of the next invoice, whoever posts it.
  IF NOT (TG_OP = 'INSERT' AND erp.po_marked('advance_apply', NEW.invoice_id)) THEN PERFORM erp.require_actor('money.receipt.create', 'apply a receipt'); END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.undone_at IS NOT NULL OR (to_jsonb(NEW) - 'undone_by' - 'undone_at' - 'undo_reason' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'undone_by' - 'undone_at' - 'undo_reason' - 'row_version') THEN
      RAISE EXCEPTION 'An allocation only changes by being taken back, once' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO r FROM erp.receipt WHERE id = NEW.receipt_id FOR UPDATE;
  SELECT * INTO i FROM erp.sales_invoice WHERE id = NEW.invoice_id FOR UPDATE;
  IF r.status <> 'posted' THEN RAISE EXCEPTION 'This receipt is %', r.status USING ERRCODE = 'restrict_violation'; END IF;
  IF i.status <> 'posted' THEN RAISE EXCEPTION 'Invoice % is not posted: only posted invoices are owed (I19)', i.number USING ERRCODE = 'restrict_violation'; END IF;
  IF (SELECT customer_id FROM erp.customer_site WHERE id = i.customer_site_id) <> r.customer_id THEN RAISE EXCEPTION 'Invoice % is another customer''s', i.number USING ERRCODE = 'restrict_violation'; END IF;
  free := erp.receipt_unallocated(r.id);
  bal := erp.invoice_balance(i.id);
  IF NEW.amount > free THEN RAISE EXCEPTION 'Only ₹% of this receipt is still free to apply', free USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.amount > bal THEN RAISE EXCEPTION 'Invoice % owes only ₹%', i.number, bal USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER receipt_allocation_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_allocation FOR EACH ROW EXECUTE FUNCTION receipt_allocation_guard();
CREATE TRIGGER zz_receipt_allocation_row_version BEFORE UPDATE ON receipt_allocation FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- M08: the suggestion — the invoice, or the group of invoices, that owes exactly what is free; else the oldest due first.
CREATE FUNCTION receipt_auto_allocate(p_receipt bigint, p_user bigint) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE r erp.receipt; free numeric; inv record; take numeric; n integer := 0; grp bigint[];
BEGIN
  SELECT * INTO r FROM erp.receipt WHERE id = p_receipt;
  free := erp.receipt_unallocated(p_receipt);
  SELECT i.id, erp.invoice_balance(i.id) AS bal INTO inv FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id
   WHERE s.customer_id = r.customer_id AND i.status = 'posted' AND erp.invoice_balance(i.id) = free ORDER BY i.due_date, i.id LIMIT 1;
  IF FOUND AND free > 0 THEN
    INSERT INTO erp.receipt_allocation (receipt_id, invoice_id, amount, made_by) VALUES (p_receipt, inv.id, free, p_user);
    RETURN 1;
  END IF;
  -- shortcut: only the 15 oldest open invoices are tried for a group; raise it if customers pay larger groups.
  WITH RECURSIVE o AS (
    SELECT row_number() OVER (ORDER BY i.due_date, i.id) AS n, i.id, b.bal FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id CROSS JOIN LATERAL (SELECT erp.invoice_balance(i.id) AS bal) b
     WHERE s.customer_id = r.customer_id AND i.status = 'posted' AND b.bal > 0 ORDER BY i.due_date, i.id LIMIT 15
  ), g AS (
    SELECT o.n, ARRAY[o.id] AS ids, o.bal AS total FROM o WHERE o.bal < free
    UNION ALL SELECT o.n, g.ids || o.id, g.total + o.bal FROM g JOIN o ON o.n > g.n WHERE g.total + o.bal <= free
  ) SELECT ids INTO grp FROM g WHERE total = free ORDER BY cardinality(ids), ids LIMIT 1;
  IF grp IS NOT NULL THEN
    INSERT INTO erp.receipt_allocation (receipt_id, invoice_id, amount, made_by) SELECT p_receipt, x, erp.invoice_balance(x), p_user FROM unnest(grp) x;
    RETURN cardinality(grp);
  END IF;
  FOR inv IN SELECT i.id, erp.invoice_balance(i.id) AS bal FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id
              WHERE s.customer_id = r.customer_id AND i.status = 'posted' AND erp.invoice_balance(i.id) > 0 ORDER BY i.due_date, i.id LOOP
    EXIT WHEN free <= 0;
    take := least(free, inv.bal);
    INSERT INTO erp.receipt_allocation (receipt_id, invoice_id, amount, made_by) VALUES (p_receipt, inv.id, take, p_user);
    free := free - take; n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- U03: the customer's own grace days, else the default for everyone.
CREATE FUNCTION customer_grace_days(p_customer bigint) RETURNS integer LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT grace_days FROM erp.customer_dispatch_rule WHERE customer_id = p_customer), (SELECT grace_days FROM erp.money_settings ORDER BY company_id LIMIT 1), 0)::integer
$$;

-- M08, M10: money on account goes to the customer's next invoice when it is posted: first an advance for its own order,
-- then the oldest. An advance for another order stays for that order.
CREATE FUNCTION invoice_takes_advances() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record; bal numeric;
BEGIN
  PERFORM set_config('erp.advance_apply', NEW.id::text, true);
  FOR r IN SELECT x.id, erp.receipt_unallocated(x.id) AS free FROM erp.receipt x
            WHERE x.customer_id = (SELECT customer_id FROM erp.customer_site WHERE id = NEW.customer_site_id) AND x.status = 'posted'
              AND (x.advance_order_id IS NULL OR x.advance_order_id IN (SELECT ol.order_id FROM erp.delivery_challan_line d JOIN erp.sales_order_line ol ON ol.id = d.order_line_id WHERE d.challan_id = NEW.challan_id))
            ORDER BY x.advance_order_id IS NULL, x.receipt_date, x.id FOR UPDATE OF x LOOP
    bal := erp.invoice_balance(NEW.id);
    EXIT WHEN bal <= 0;
    IF r.free > 0 THEN INSERT INTO erp.receipt_allocation (receipt_id, invoice_id, amount, made_by) VALUES (r.id, NEW.id, least(r.free, bal), erp.actor_id()); END IF;
  END LOOP;
  PERFORM set_config('erp.advance_apply', '', true);
  RETURN NULL;
END $$;
CREATE TRIGGER invoice_takes_advances AFTER UPDATE OF status ON sales_invoice FOR EACH ROW WHEN (NEW.status = 'posted' AND OLD.status <> 'posted') EXECUTE FUNCTION invoice_takes_advances();

-- U02, U03: what each posted invoice still owes, with its age past the due date (grace days allowed).
CREATE VIEW receivable AS
SELECT i.id AS invoice_id, i.number, i.invoice_date, i.due_date, i.customer_site_id, s.customer_id, (erp.invoice_totals(i.id)).grand_total AS total, erp.invoice_balance(i.id) AS balance,
       greatest(erp.today_ist() - i.due_date - erp.customer_grace_days(s.customer_id), 0) AS days_overdue
  FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id WHERE i.status = 'posted';

-- U02: the ageing buckets.
CREATE FUNCTION ageing_bucket(p_days integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_days <= 0 THEN 'Not due' WHEN p_days <= 30 THEN '1–30' WHEN p_days <= 60 THEN '31–60' WHEN p_days <= 90 THEN '61–90'
              WHEN p_days <= 120 THEN '91–120' WHEN p_days <= 180 THEN '121–180' ELSE 'Over 180' END
$$;

-- -----------------------------------------------------------------------------
-- 2. Vendor payments (W01–W15, X01, X04)
-- -----------------------------------------------------------------------------
CREATE TABLE vendor_payment (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT vendor_payment_number_key UNIQUE,            -- VP/26-27/0001 (W01), when approved
  document_number_id  bigint REFERENCES document_number,
  vendor_id           bigint NOT NULL REFERENCES vendor,
  payment_date        date NOT NULL,
  amount              numeric(14,2) NOT NULL CONSTRAINT vendor_payment_amount_check CHECK (amount > 0),
  tds_amount          numeric(14,2) NOT NULL DEFAULT 0 CONSTRAINT vendor_payment_tds_check CHECK (tds_amount >= 0),   -- X01
  tds_section         text CONSTRAINT vendor_payment_section_check CHECK (tds_section IN ('194Q', '194C', '194J', '194H')),
  mode                text NOT NULL CONSTRAINT vendor_payment_mode_check CHECK (mode IN ('neft', 'rtgs', 'upi', 'imps', 'cheque', 'cash')),
  bank_account_id     bigint REFERENCES vendor_bank_account,                       -- W: only an approved account
  utr                 text CONSTRAINT vendor_payment_utr_check CHECK (length(utr) BETWEEN 6 AND 30),
  utr_key             text GENERATED ALWAYS AS (upper(regexp_replace(utr, '\s', '', 'g'))) STORED,
  cheque_no           text CONSTRAINT vendor_payment_cheque_check CHECK (cheque_no ~ '^[0-9]{6}$'),
  is_advance          boolean NOT NULL DEFAULT false,
  note                text CONSTRAINT vendor_payment_note_check CHECK (length(note) <= 300),
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT vendor_payment_status_check CHECK (status IN ('draft', 'approved', 'paid', 'cancelled')),   -- W03
  status_reason       text CONSTRAINT vendor_payment_reason_check CHECK (length(status_reason) <= 300),
  plan_date           date,                                                        -- W16: the weekly plan it belongs to
  advice_sent_at      timestamptz,                                                 -- W17: the advice given to the vendor
  advice_sent_to      text CONSTRAINT vendor_payment_advice_check CHECK (length(advice_sent_to) <= 120),
  created_by          bigint NOT NULL REFERENCES app_user,
  approved_by         bigint REFERENCES app_user,
  paid_by             bigint REFERENCES app_user,
  paid_at             timestamptz,
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT vendor_payment_tds CHECK ((tds_amount = 0) = (tds_section IS NULL)),
  CONSTRAINT vendor_payment_paid CHECK (status <> 'paid' OR (paid_at IS NOT NULL AND (mode = 'cash' OR utr IS NOT NULL OR cheque_no IS NOT NULL)))   -- W: the UTR or cheque at Paid
);
CREATE UNIQUE INDEX vendor_payment_utr_uq ON vendor_payment (utr_key) WHERE utr_key IS NOT NULL AND status <> 'cancelled';   -- same UTR blocked

CREATE TABLE vendor_payment_allocation (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payment_id           bigint NOT NULL REFERENCES vendor_payment,
  bill_id              bigint REFERENCES purchase_bill,
  transporter_bill_id  bigint REFERENCES transporter_bill,
  amount               numeric(14,2) NOT NULL CONSTRAINT vendor_payment_allocation_amount_check CHECK (amount > 0),
  row_version          bigint NOT NULL DEFAULT 1,
  CONSTRAINT vendor_payment_allocation_one CHECK ((bill_id IS NULL) <> (transporter_bill_id IS NULL))
);

-- B13, W12, W15: what a bill still owes after posted debit notes and payments marked Paid.
CREATE OR REPLACE FUNCTION bill_balance(p_bill bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT (SELECT grand_total FROM erp.bill_totals(b.id))
         - coalesce((SELECT sum((erp.debit_note_totals(n.id)).grand_total) FROM erp.purchase_debit_note n WHERE n.bill_id = b.id AND n.status = 'posted'), 0.00)
         - coalesce((SELECT sum(a.amount) FROM erp.vendor_payment_allocation a JOIN erp.vendor_payment p ON p.id = a.payment_id WHERE a.bill_id = b.id AND p.status = 'paid'), 0.00)
    FROM erp.purchase_bill b WHERE b.id = p_bill AND b.status = 'posted'
$$;
CREATE FUNCTION transporter_bill_balance(p_bill bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT t.total - coalesce((SELECT sum(a.amount) FROM erp.vendor_payment_allocation a JOIN erp.vendor_payment p ON p.id = a.payment_id
                              WHERE a.transporter_bill_id = t.transporter_bill_id AND p.status = 'paid'), 0.00)
    FROM erp.payable_transporter_bill t WHERE t.transporter_bill_id = p_bill
$$;
-- W07: what another payment may still be approved for: the balance, less what is approved and not yet paid.
CREATE FUNCTION bill_open_to_pay(p_bill bigint, p_transporter_bill bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(erp.bill_balance(p_bill), erp.transporter_bill_balance(p_transporter_bill), 0)
         - coalesce((SELECT sum(a.amount) FROM erp.vendor_payment_allocation a JOIN erp.vendor_payment p ON p.id = a.payment_id
                      WHERE (a.bill_id = p_bill OR a.transporter_bill_id = p_transporter_bill) AND p.status = 'approved'), 0.00)
$$;

-- W11: one bill kept back from payment. Whoever enters bills or payments may hold it; the Accounts head or an Owner releases it.
CREATE TABLE payable_hold (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id              bigint REFERENCES purchase_bill,
  transporter_bill_id  bigint REFERENCES transporter_bill,
  reason               text NOT NULL CONSTRAINT payable_hold_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 300),
  held_by              bigint NOT NULL REFERENCES app_user,
  held_at              timestamptz NOT NULL DEFAULT now(),
  released_by          bigint REFERENCES app_user,
  released_at          timestamptz,
  release_reason       text CONSTRAINT payable_hold_release_check CHECK (length(release_reason) <= 300),
  row_version          bigint NOT NULL DEFAULT 1,
  CONSTRAINT payable_hold_one_bill CHECK (num_nonnulls(bill_id, transporter_bill_id) = 1),
  CONSTRAINT payable_hold_released CHECK ((released_at IS NULL) = (released_by IS NULL) AND (released_at IS NULL OR btrim(coalesce(release_reason, '')) <> ''))
);
CREATE UNIQUE INDEX payable_hold_bill_uq ON payable_hold (bill_id) WHERE released_at IS NULL;
CREATE UNIQUE INDEX payable_hold_transporter_uq ON payable_hold (transporter_bill_id) WHERE released_at IS NULL;
CREATE FUNCTION payable_hold_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A payment hold is released with a reason, never deleted (W11)' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF erp.actor_id() IS NOT NULL AND NOT erp.user_may(erp.actor_id(), 'purchase.bill.create') THEN PERFORM erp.require_actor('money.payment.create', 'hold a bill'); END IF;
    IF NEW.released_at IS NOT NULL THEN RAISE EXCEPTION 'A bill is held first' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  PERFORM erp.require_actor('purchase.bill.approve', 'release a bill for payment');
  IF OLD.released_at IS NOT NULL OR (to_jsonb(NEW) - 'released_by' - 'released_at' - 'release_reason' - 'row_version') <> (to_jsonb(OLD) - 'released_by' - 'released_at' - 'release_reason' - 'row_version') THEN
    RAISE EXCEPTION 'A payment hold only changes by being released, once (W11)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payable_hold_guard BEFORE INSERT OR UPDATE OR DELETE ON payable_hold FOR EACH ROW EXECUTE FUNCTION payable_hold_guard();
CREATE TRIGGER zz_payable_hold_row_version BEFORE UPDATE ON payable_hold FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- W08: what of a paid advance is not yet put against a bill.
CREATE FUNCTION vendor_advance_free(p_payment bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p.is_advance AND p.status = 'paid' THEN p.amount + p.tds_amount - coalesce((SELECT sum(a.amount) FROM erp.vendor_payment_allocation a WHERE a.payment_id = p.id), 0) ELSE 0.00 END
    FROM erp.vendor_payment p WHERE p.id = p_payment
$$;

CREATE FUNCTION vendor_payment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id(); v erp.vendor; alloc numeric; held text;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A payment is never deleted: cancel it with a reason' USING ERRCODE = 'restrict_violation'; END IF;
  SELECT * INTO v FROM erp.vendor WHERE id = NEW.vendor_id;
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('money.payment.create', 'enter a payment');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL THEN RAISE EXCEPTION 'A payment starts as a draft (W03)' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  -- W17: on a paid payment only the sending of its advice is noted (utr_key is worked out after this trigger).
  IF OLD.status = 'paid' AND NEW.advice_sent_at IS NOT NULL AND (to_jsonb(NEW) - 'advice_sent_at' - 'advice_sent_to' - 'utr_key' - 'row_version') = (to_jsonb(OLD) - 'advice_sent_at' - 'advice_sent_to' - 'utr_key' - 'row_version') THEN
    PERFORM erp.require_actor('money.payment.create', 'note that the advice was sent');
    RETURN NEW;
  END IF;
  IF OLD.status IN ('paid', 'cancelled') THEN RAISE EXCEPTION 'A % payment never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
  IF OLD.status = 'approved' AND (to_jsonb(NEW) - 'status' - 'status_reason' - 'utr' - 'utr_key' - 'cheque_no' - 'paid_by' - 'paid_at' - 'row_version')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'status_reason' - 'utr' - 'utr_key' - 'cheque_no' - 'paid_by' - 'paid_at' - 'row_version') THEN
    RAISE EXCEPTION 'An approved payment does not change: cancel it and enter it again (W03)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('approved', 'cancelled')) OR (OLD.status = 'approved' AND NEW.status IN ('paid', 'cancelled'))) THEN
      RAISE EXCEPTION 'A % payment cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status IN ('approved', 'paid') THEN
      -- Two approvals for one bill wait for each other.
      PERFORM 1 FROM erp.purchase_bill WHERE id IN (SELECT bill_id FROM erp.vendor_payment_allocation WHERE payment_id = OLD.id) ORDER BY id FOR NO KEY UPDATE;
      PERFORM 1 FROM erp.transporter_bill WHERE id IN (SELECT transporter_bill_id FROM erp.vendor_payment_allocation WHERE payment_id = OLD.id) ORDER BY id FOR NO KEY UPDATE;
      SELECT format('Bill %s is kept back from payment: %s (W11)', coalesce(b.number, t.bill_no), h.reason) INTO held FROM erp.vendor_payment_allocation x
        JOIN erp.payable_hold h ON (h.bill_id = x.bill_id OR h.transporter_bill_id = x.transporter_bill_id) AND h.released_at IS NULL
        LEFT JOIN erp.purchase_bill b ON b.id = x.bill_id LEFT JOIN erp.transporter_bill t ON t.id = x.transporter_bill_id WHERE x.payment_id = OLD.id LIMIT 1;
      IF held IS NOT NULL THEN RAISE EXCEPTION '%', held USING ERRCODE = 'restrict_violation'; END IF;
    END IF;
    IF NEW.status = 'approved' THEN
      PERFORM erp.require_actor('owner', 'approve a payment');   -- W: only the Owner approves, for now
      IF a IS NOT NULL AND a = OLD.created_by THEN RAISE EXCEPTION 'The person who entered a payment cannot approve it (W02)' USING ERRCODE = 'restrict_violation'; END IF;
      IF v.payment_hold THEN RAISE EXCEPTION 'Vendor % is on payment hold: %', v.legal_name, v.payment_hold_reason USING ERRCODE = 'restrict_violation'; END IF;
      IF NEW.mode <> 'cash' AND (NEW.bank_account_id IS NULL OR NOT erp.bank_account_usable_for_payment(NEW.bank_account_id)
                                 OR (SELECT vendor_id FROM erp.vendor_bank_account WHERE id = NEW.bank_account_id) <> NEW.vendor_id) THEN
        RAISE EXCEPTION 'Pay only to an approved bank account of this vendor (V08)' USING ERRCODE = 'restrict_violation';
      END IF;
      SELECT coalesce(sum(amount), 0) INTO alloc FROM erp.vendor_payment_allocation WHERE payment_id = OLD.id;
      IF NOT NEW.is_advance AND alloc <> NEW.amount + NEW.tds_amount THEN
        RAISE EXCEPTION 'The bills paid (₹%) do not add up to the payment with its TDS (₹%): mark it an advance or match the bills (W07)', alloc, NEW.amount + NEW.tds_amount USING ERRCODE = 'restrict_violation';
      END IF;
      IF EXISTS (SELECT 1 FROM erp.vendor_payment_allocation x WHERE x.payment_id = OLD.id
                  AND x.amount > erp.bill_open_to_pay(x.bill_id, x.transporter_bill_id)) THEN
        RAISE EXCEPTION 'A bill is paid more than it still owes, counting what is already approved (W07)' USING ERRCODE = 'restrict_violation';
      END IF;
      NEW.approved_by := a;
    ELSIF NEW.status = 'paid' THEN
      PERFORM erp.require_actor('money.payment.create', 'mark a payment paid');
      NEW.paid_by := a; NEW.paid_at := now();
    ELSIF NEW.status = 'cancelled' AND btrim(coalesce(NEW.status_reason, '')) = '' THEN
      RAISE EXCEPTION 'Give a reason for cancelling the payment' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF OLD.status = 'draft' THEN
    PERFORM erp.require_actor('money.payment.create', 'change a payment');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vendor_payment_guard BEFORE INSERT OR UPDATE OR DELETE ON vendor_payment FOR EACH ROW EXECUTE FUNCTION vendor_payment_guard();
CREATE TRIGGER zz_vendor_payment_row_version BEFORE UPDATE ON vendor_payment FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION vendor_payment_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p erp.vendor_payment;
BEGIN
  SELECT * INTO p FROM erp.vendor_payment WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.payment_id ELSE NEW.payment_id END FOR UPDATE;
  -- W08: a paid advance is put against a later bill, or taken back off it, by its own step.
  IF p.is_advance AND p.status = 'paid' AND TG_OP <> 'UPDATE' AND erp.sales_marked('advance_apply', p.id) THEN
    PERFORM erp.require_actor('money.payment.create', 'use an advance for a bill');
    IF TG_OP = 'INSERT' THEN
      IF NEW.amount > erp.vendor_advance_free(p.id) THEN RAISE EXCEPTION 'Only ₹% of this advance is still free (W08)', erp.vendor_advance_free(p.id) USING ERRCODE = 'restrict_violation'; END IF;
      IF NEW.amount > erp.bill_open_to_pay(NEW.bill_id, NEW.transporter_bill_id) THEN
        RAISE EXCEPTION 'The bill owes only ₹%, counting what is already approved (W08)', erp.bill_open_to_pay(NEW.bill_id, NEW.transporter_bill_id) USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
  ELSIF p.status <> 'draft' THEN RAISE EXCEPTION 'The bills of an approved payment do not change' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP <> 'DELETE' AND coalesce((SELECT vendor_id FROM erp.purchase_bill WHERE id = NEW.bill_id), (SELECT transporter_id FROM erp.transporter_bill WHERE id = NEW.transporter_bill_id)) <> p.vendor_id THEN
    RAISE EXCEPTION 'That bill is another vendor''s' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER vendor_payment_allocation_guard BEFORE INSERT OR UPDATE OR DELETE ON vendor_payment_allocation FOR EACH ROW EXECUTE FUNCTION vendor_payment_allocation_guard();

-- W13, X03: every bill still owed, by due date; MSME vendors are marked (a highlight, never a rule).
CREATE VIEW payable_due AS
SELECT 'bill' AS kind, b.bill_id AS id, b.number, b.vendor_id, b.due_date, b.total, erp.bill_balance(b.bill_id) AS balance, v.msme_udyam IS NOT NULL AS msme,
       b.invoice_date AS bill_date, v.msme_udyam IS NOT NULL AND b.invoice_date + coalesce(nullif(v.credit_days, 0), 15) < erp.today_ist() AS msme_late   -- X03: 15 days, or the agreed days
  FROM erp.payable_bill b JOIN erp.vendor v ON v.id = b.vendor_id
UNION ALL
SELECT 'transporter', t.transporter_bill_id, t.bill_no, t.transporter_id, t.bill_date + v.credit_days, t.total, erp.transporter_bill_balance(t.transporter_bill_id), v.msme_udyam IS NOT NULL,
       t.bill_date, v.msme_udyam IS NOT NULL AND t.bill_date + coalesce(nullif(v.credit_days, 0), 15) < erp.today_ist()
  FROM erp.payable_transporter_bill t JOIN erp.vendor v ON v.id = t.transporter_id;

-- -----------------------------------------------------------------------------
-- 3. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('money_settings');
SELECT erp.enable_audit('receipt');
SELECT erp.enable_audit('receipt_move');
SELECT erp.enable_audit('receipt_allocation');
SELECT erp.enable_audit('vendor_payment');
SELECT erp.enable_audit('payable_hold');
SELECT erp.enable_audit('vendor_payment_allocation');
GRANT SELECT, UPDATE ON money_settings TO erp_app;
GRANT SELECT, INSERT, UPDATE ON receipt, receipt_allocation, vendor_payment TO erp_app;
GRANT SELECT, INSERT ON receipt_move TO erp_app;
GRANT SELECT, INSERT, UPDATE ON payable_hold TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON vendor_payment_allocation TO erp_app;
GRANT SELECT ON receivable, payable_due TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
