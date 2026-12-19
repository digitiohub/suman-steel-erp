-- =============================================================================
-- 032 — Sales invoices, credit notes, receipts and vendor payments to Tally (Phase 6, second slice)
--
-- Rules: docs/blueprint/Tally_Reports.md TL02, TL07–TL10; Sales I24, K08; Money J01, J02.
-- Links: posting an invoice or a credit note, entering a receipt and paying a vendor each queue their voucher in the same
-- step (TL02), once (TL07), for the connector of 023 to carry. The ledgers they need are chosen on the Tally connection.
-- Changes to merged objects: tally_connection gets five ledger choices; tally_voucher's source and type lists are widened
-- (every earlier voucher still passes).
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

ALTER TABLE tally_connection
  ADD COLUMN sales_ledger_id          bigint REFERENCES tally_ledger,   -- I24: the goods of an invoice are credited here
  ADD COLUMN sales_return_ledger_id   bigint REFERENCES tally_ledger,   -- K08: a credit note is debited here
  ADD COLUMN bank_ledger_id           bigint REFERENCES tally_ledger,   -- receipts and payments by bank
  ADD COLUMN cash_ledger_id           bigint REFERENCES tally_ledger,   -- and in cash
  ADD COLUMN tds_receivable_ledger_id bigint REFERENCES tally_ledger;   -- the TDS a customer deducts

ALTER TABLE tally_voucher DROP CONSTRAINT tally_voucher_source_check, DROP CONSTRAINT tally_voucher_type_check;
ALTER TABLE tally_voucher
  ADD CONSTRAINT tally_voucher_source_check CHECK (source_type IN ('purchase_bill', 'purchase_debit_note', 'sales_invoice', 'sales_credit_note', 'receipt', 'vendor_payment')),
  ADD CONSTRAINT tally_voucher_type_check CHECK (voucher_type IN ('Purchase', 'Debit Note', 'Sales', 'Credit Note', 'Receipt', 'Payment'));

-- TL02: the voucher is queued by the step that makes the document final, in the same transaction.
CREATE FUNCTION tally_queue_sales() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('erp.tally_queueing', 'on', true);
  IF TG_TABLE_NAME = 'sales_invoice' AND NEW.status = 'posted' AND OLD.status IS DISTINCT FROM 'posted' THEN
    INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
    SELECT NEW.company_id, 'sales_invoice', NEW.id, 'Sales', NEW.number, NEW.invoice_date, c.legal_name, (erp.invoice_totals(NEW.id)).grand_total
      FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE s.id = NEW.customer_site_id ON CONFLICT DO NOTHING;
  ELSIF TG_TABLE_NAME = 'sales_credit_note' AND NEW.status = 'posted' AND OLD.status IS DISTINCT FROM 'posted' THEN
    INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
    SELECT NEW.company_id, 'sales_credit_note', NEW.id, 'Credit Note', NEW.number, NEW.note_date, c.legal_name, (erp.credit_note_totals(NEW.id)).grand_total
      FROM erp.sales_invoice i JOIN erp.customer_site s ON s.id = i.customer_site_id JOIN erp.customer c ON c.id = s.customer_id WHERE i.id = NEW.invoice_id ON CONFLICT DO NOTHING;
  ELSIF TG_TABLE_NAME = 'receipt' AND TG_OP = 'INSERT' THEN
    INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
    SELECT NEW.company_id, 'receipt', NEW.id, 'Receipt', NEW.number, NEW.receipt_date, c.legal_name, NEW.amount + NEW.tds_amount FROM erp.customer c WHERE c.id = NEW.customer_id ON CONFLICT DO NOTHING;
  ELSIF TG_TABLE_NAME = 'vendor_payment' AND NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid' THEN
    INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
    SELECT NEW.company_id, 'vendor_payment', NEW.id, 'Payment', NEW.number, NEW.payment_date, v.legal_name, NEW.amount + NEW.tds_amount FROM erp.vendor v WHERE v.id = NEW.vendor_id ON CONFLICT DO NOTHING;
  END IF;
  PERFORM set_config('erp.tally_queueing', '', true);
  RETURN NULL;
END $$;
CREATE TRIGGER tally_queue_invoice AFTER UPDATE ON sales_invoice FOR EACH ROW EXECUTE FUNCTION tally_queue_sales();
CREATE TRIGGER tally_queue_credit_note AFTER UPDATE ON sales_credit_note FOR EACH ROW EXECUTE FUNCTION tally_queue_sales();
CREATE TRIGGER tally_queue_receipt AFTER INSERT ON receipt FOR EACH ROW EXECUTE FUNCTION tally_queue_sales();
CREATE TRIGGER tally_queue_payment AFTER UPDATE ON vendor_payment FOR EACH ROW EXECUTE FUNCTION tally_queue_sales();
