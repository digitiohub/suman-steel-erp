-- 046_bill_reasons.sql — the plain reasons why a purchase bill cannot go forward reach the person again.
--
-- Rules: docs/blueprint/Purchase.md B01, B09, F02 (the messages of 022_purchase_bill.sql). In 022 six of them were added to
-- the list as untyped text, which PostgreSQL reads as a list: instead of "The bill has no lines." the person saw a server
-- error. The bill was refused then too; only the words were missing. No stored data changes.
SET search_path = erp, public;

CREATE OR REPLACE FUNCTION bill_problems(p_bill bigint, p_kind text, p_vendor bigint, p_invoice_date date, p_bill_date date, p_supply_state char(2),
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
  IF p_invoice_date > p_bill_date THEN prob := array_append(prob, 'The invoice date is after the voucher date (B09).'); END IF;
  IF p_invoice_date > erp.today_ist() THEN prob := array_append(prob, 'The invoice date is in the future (B09).'); END IF;
  -- B06: the supplier's state code against the first two digits of its GSTIN
  IF v.gstin IS NOT NULL AND left(v.gstin, 2) <> p_supply_state AND NOT p_override THEN
    prob := prob || format('The supplier state %s does not match the vendor''s GSTIN (%s): only an Owner can override it, with a reason (B06).', p_supply_state, left(v.gstin, 2));
  END IF;
  SELECT count(*) INTO n FROM erp.purchase_bill_line WHERE bill_id = p_bill;
  IF n = 0 THEN prob := array_append(prob, 'The bill has no lines.'); END IF;
  IF p_kind = 'material' THEN
    IF EXISTS (SELECT 1 FROM erp.purchase_bill_line WHERE bill_id = p_bill AND grn_line_id IS NULL) THEN
      prob := array_append(prob, 'A material bill needs a GRN for every line; service and repair bills are entered as expense bills (B01).');
    END IF;
    IF EXISTS (SELECT 1 FROM erp.purchase_bill_charge_calc WHERE bill_id = p_bill AND itc_blocked) THEN
      prob := array_append(prob, 'A charge whose GST cannot be claimed back makes the whole bill an expense bill, not a material bill (F02).');
    END IF;
  ELSIF EXISTS (SELECT 1 FROM erp.purchase_bill_line WHERE bill_id = p_bill AND grn_line_id IS NOT NULL) THEN
    prob := array_append(prob, 'An expense bill has no GRN lines (B01).');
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
