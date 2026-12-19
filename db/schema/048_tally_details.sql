-- =============================================================================
-- 048 — What every Tally voucher must carry (Phase 6)
--
-- Rules: docs/blueprint/Tally_Reports.md TL02 (transporter bills too), TL06 (HSN stock item, kg and value), TL07 (a changed
-- document is sent again as an alteration), TL08 (a cancelled document is cancelled in Tally), TL09, TL10.
-- The GST details, the stock lines and the bill-wise split are written when the voucher is handed over (server/src/tally/).
-- Changes to earlier objects: tally_voucher gets change_no (0 = the first time), its "once" rule counts it, and its source
-- list is widened. Transporter bills posted before this migration are queued now: they were never sent.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

ALTER TABLE tally_voucher
  ADD COLUMN change_no smallint NOT NULL DEFAULT 0,
  DROP CONSTRAINT tally_voucher_once,
  DROP CONSTRAINT tally_voucher_source_check;
ALTER TABLE tally_voucher
  ADD CONSTRAINT tally_voucher_once UNIQUE (source_type, source_id, change_no),
  ADD CONSTRAINT tally_voucher_source_check CHECK (source_type IN ('purchase_bill', 'purchase_debit_note', 'sales_invoice', 'sales_credit_note', 'receipt', 'vendor_payment',
                                                                  'sales_invoice_cancel', 'receipt_cancel', 'money_writeoff', 'transporter_bill', 'transporter_bill_cancel'));

-- TL02: a transporter's bill goes once it is payable; TL08: cancelled after that, it is cancelled in Tally too.
CREATE FUNCTION tally_queue_transporter(p_bill bigint, p_source text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('erp.tally_queueing', 'on', true);
  INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
  SELECT t.company_id, p_source, t.id, 'Purchase', 'TB-' || t.id, t.bill_date, v.legal_name, t.amount + round(t.amount * t.gst_rate / 100, 2)
    FROM erp.transporter_bill t JOIN erp.vendor v ON v.id = t.transporter_id WHERE t.id = p_bill ON CONFLICT DO NOTHING;
  PERFORM set_config('erp.tally_queueing', '', true);
END $$;
CREATE FUNCTION tally_queue_transporter_bill() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'posted' AND NEW.approval <> 'pending' THEN
    PERFORM erp.tally_queue_transporter(NEW.id, 'transporter_bill');
  ELSIF NEW.status = 'cancelled' AND EXISTS (SELECT 1 FROM erp.tally_voucher WHERE source_type = 'transporter_bill' AND source_id = NEW.id) THEN
    PERFORM erp.tally_queue_transporter(NEW.id, 'transporter_bill_cancel');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tally_queue_transporter_bill AFTER INSERT OR UPDATE ON transporter_bill FOR EACH ROW EXECUTE FUNCTION tally_queue_transporter_bill();
SELECT tally_queue_transporter(transporter_bill_id, 'transporter_bill') FROM payable_transporter_bill ORDER BY transporter_bill_id;

-- TL07, TL10: money already in Tally is matched to other invoices or bills, or moves to the right customer: it goes again as an
-- alteration. Checked at the end of the step, so one step sends one alteration; a voucher still waiting needs none, because it
-- is written when it is handed over.
CREATE FUNCTION tally_queue_change(p_source text, p_id bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE last erp.tally_voucher;
BEGIN
  SELECT * INTO last FROM erp.tally_voucher WHERE source_type = p_source AND source_id = p_id ORDER BY change_no DESC LIMIT 1;
  IF last.status IS NULL OR last.status NOT IN ('claimed', 'sent') THEN RETURN; END IF;
  PERFORM set_config('erp.tally_queueing', 'on', true);
  INSERT INTO erp.tally_voucher (company_id, source_type, source_id, change_no, voucher_type, voucher_number, voucher_date, party, amount)
  VALUES (last.company_id, p_source, p_id, last.change_no + 1, last.voucher_type, last.voucher_number, last.voucher_date,
          CASE p_source WHEN 'receipt' THEN (SELECT c.legal_name FROM erp.receipt r JOIN erp.customer c ON c.id = r.customer_id WHERE r.id = p_id) ELSE last.party END, last.amount);
  PERFORM set_config('erp.tally_queueing', '', true);
END $$;
CREATE FUNCTION tally_money_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'receipt_allocation' THEN
    IF EXISTS (SELECT 1 FROM erp.receipt WHERE id = NEW.receipt_id AND status = 'posted') THEN PERFORM erp.tally_queue_change('receipt', NEW.receipt_id); END IF;
  ELSIF TG_TABLE_NAME = 'receipt' THEN
    IF EXISTS (SELECT 1 FROM erp.receipt WHERE id = NEW.id AND status = 'posted') THEN PERFORM erp.tally_queue_change('receipt', NEW.id); END IF;
  ELSE PERFORM erp.tally_queue_change('vendor_payment', (CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END).payment_id);
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER tally_receipt_matched AFTER INSERT OR UPDATE ON receipt_allocation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tally_money_changed();
CREATE CONSTRAINT TRIGGER tally_receipt_moved AFTER UPDATE OF customer_id ON receipt DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.customer_id <> OLD.customer_id) EXECUTE FUNCTION tally_money_changed();
CREATE CONSTRAINT TRIGGER tally_payment_matched AFTER INSERT OR DELETE ON vendor_payment_allocation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tally_money_changed();
