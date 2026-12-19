-- =============================================================================
-- 037 — Invoice discount approval and Tally reversals (Phases 4b, 6)
--
-- Rules: docs/blueprint/Sales.md I10 (discount above the limit needs the Owner), I22 (Tally gets the reversal of a
-- cancelled invoice); Money M (a bounced or cancelled receipt is reversed). I21's correction screen uses 030's step.
-- Changes to merged objects: sales_invoice gets the Owner's discount approval; invoice_problems checks it; tally_voucher's
-- source and type lists are widened for reversals (every earlier voucher still passes).
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

ALTER TABLE sales_invoice ADD COLUMN discount_approved_by bigint REFERENCES app_user, ADD COLUMN discount_approved_at timestamptz;

-- I10: only an Owner approves a discount above the limit, while the invoice is a draft.
CREATE FUNCTION invoice_discount_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.discount_approved_by IS DISTINCT FROM OLD.discount_approved_by AND NEW.discount_approved_by IS NOT NULL THEN
    PERFORM erp.require_actor('owner', 'approve a discount above the limit');
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'A discount is approved while the invoice is a draft (I10)' USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_discount_guard BEFORE UPDATE ON sales_invoice FOR EACH ROW EXECUTE FUNCTION invoice_discount_guard();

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
  IF NOT EXISTS (SELECT 1 FROM erp.sales_invoice_line WHERE invoice_id = p_invoice)
     AND NOT (c.kind = 'labour' AND EXISTS (SELECT 1 FROM erp.sales_invoice_charge WHERE invoice_id = p_invoice)) THEN out := out || 'The invoice has no lines.'::text; END IF;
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
  -- I10: a rate cut below the order's by more than the discount limit waits for the Owner.
  IF i.discount_approved_by IS NULL THEN
    FOR r IN SELECT l.line_no, erp.percent_of(l.order_rate - l.rate, l.order_rate, 2) AS pct FROM erp.sales_invoice_line l, erp.sales_settings s
              WHERE l.invoice_id = p_invoice AND s.company_id = i.company_id AND l.order_rate > 0 AND l.rate < l.order_rate
                AND erp.percent_of(l.order_rate - l.rate, l.order_rate, 2) > s.discount_limit_pct LOOP
      out := out || format('Line %s: a discount of %s%% is above your limit: the Owner approves it (I10).', r.line_no, r.pct);
    END LOOP;
  END IF;
  RETURN out;
END $$;

-- I22, M, TL08: a cancelled invoice or receipt is cancelled in Tally, a bounced cheque turned round by a journal; queued in the same step.
ALTER TABLE tally_voucher DROP CONSTRAINT tally_voucher_source_check, DROP CONSTRAINT tally_voucher_type_check;
ALTER TABLE tally_voucher
  ADD CONSTRAINT tally_voucher_source_check CHECK (source_type IN ('purchase_bill', 'purchase_debit_note', 'sales_invoice', 'sales_credit_note', 'receipt', 'vendor_payment',
                                                                    'sales_invoice_cancel', 'receipt_cancel')),
  ADD CONSTRAINT tally_voucher_type_check CHECK (voucher_type IN ('Purchase', 'Debit Note', 'Sales', 'Credit Note', 'Receipt', 'Payment', 'Journal'));

CREATE FUNCTION tally_queue_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('erp.tally_queueing', 'on', true);
  IF TG_TABLE_NAME = 'sales_invoice' AND NEW.status = 'cancelled' AND OLD.status = 'posted' THEN
    INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
    SELECT NEW.company_id, 'sales_invoice_cancel', NEW.id, 'Sales', NEW.number || '-CANCEL', erp.today_ist(), c.legal_name, (erp.invoice_totals(NEW.id)).grand_total
      FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE s.id = NEW.customer_site_id ON CONFLICT DO NOTHING;
  ELSIF TG_TABLE_NAME = 'receipt' AND NEW.status IN ('bounced', 'cancelled') AND OLD.status = 'posted' THEN
    INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
    SELECT NEW.company_id, 'receipt_cancel', NEW.id, CASE NEW.status WHEN 'bounced' THEN 'Journal' ELSE 'Receipt' END, NEW.number || '-' || upper(NEW.status), erp.today_ist(), c.legal_name, NEW.amount + NEW.tds_amount
      FROM erp.customer c WHERE c.id = NEW.customer_id ON CONFLICT DO NOTHING;
  END IF;
  PERFORM set_config('erp.tally_queueing', '', true);
  RETURN NULL;
END $$;
CREATE TRIGGER tally_queue_invoice_cancel AFTER UPDATE ON sales_invoice FOR EACH ROW EXECUTE FUNCTION tally_queue_reversal();
CREATE TRIGGER tally_queue_receipt_cancel AFTER UPDATE ON receipt FOR EACH ROW EXECUTE FUNCTION tally_queue_reversal();
