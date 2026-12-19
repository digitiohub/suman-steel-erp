-- =============================================================================
-- 041 — The e-invoice number, and TDS on vendor bills (Phases 4b and 4c)
--
-- Rules: docs/blueprint/Sales.md I16, I22; docs/blueprint/Money.md X01, X02.
-- The e-invoice number (IRN) of a registered customer's invoice is entered from the government portal, once; an e-invoice
-- is cancelled only within 24 hours of it. TDS is worked out per bill, with the running total of the vendor's PAN for the
-- year; what was really deducted stays on the payment (031).
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. e-Invoice (I16, I22)
-- -----------------------------------------------------------------------------
-- [PENDING I16-CA] whether the turnover makes e-invoices compulsory. Off: the number may be entered. On: no print without it.
ALTER TABLE sales_settings ADD COLUMN einvoice_on boolean NOT NULL DEFAULT false;
ALTER TABLE sales_invoice
  ADD COLUMN irn        text CONSTRAINT sales_invoice_irn_check CHECK (irn ~ '^[0-9a-f]{64}$') CONSTRAINT sales_invoice_irn_key UNIQUE,
  ADD COLUMN irn_ack_no text CONSTRAINT sales_invoice_irn_ack_check CHECK (irn_ack_no ~ '^[0-9]{10,20}$'),
  ADD COLUMN irn_ack_at timestamptz,
  ADD CONSTRAINT sales_invoice_irn_complete CHECK (num_nonnulls(irn, irn_ack_no, irn_ack_at) IN (0, 3));

CREATE FUNCTION invoice_irn_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.irn IS DISTINCT FROM OLD.irn OR NEW.irn_ack_no IS DISTINCT FROM OLD.irn_ack_no OR NEW.irn_ack_at IS DISTINCT FROM OLD.irn_ack_at THEN
    PERFORM erp.require_actor('sales.invoice.create', 'enter the e-invoice number');
    IF OLD.irn IS NOT NULL THEN RAISE EXCEPTION 'The e-invoice number is entered once and never changes (I16)' USING ERRCODE = 'restrict_violation'; END IF;
    IF OLD.status <> 'posted' THEN RAISE EXCEPTION 'The e-invoice number is entered on a posted invoice (I16)' USING ERRCODE = 'restrict_violation'; END IF;
    IF (SELECT c.gstin FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id WHERE s.id = OLD.customer_site_id) IS NULL THEN
      RAISE EXCEPTION 'Only a registered customer''s invoice has an e-invoice number (I16)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.irn_ack_at > now() + interval '5 minutes' THEN RAISE EXCEPTION 'The time the portal gave is in the future (I16)' USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  -- I22: the portal cancels an e-invoice only within 24 hours.
  IF NEW.status = 'cancelled' AND OLD.status = 'posted' AND OLD.irn_ack_at < now() - interval '24 hours' THEN
    RAISE EXCEPTION 'This e-invoice is older than 24 hours: the portal no longer cancels it. Make a credit note for the full amount (I22)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_irn_guard BEFORE UPDATE ON sales_invoice FOR EACH ROW EXECUTE FUNCTION invoice_irn_guard();

-- -----------------------------------------------------------------------------
-- 2. TDS on vendor bills (X01, X02)
-- -----------------------------------------------------------------------------
-- [PENDING X01-CA] the sections, rates and limits below wait for the CA; a correction changes these rows only.
CREATE TABLE tds_rule (
  section         text PRIMARY KEY CONSTRAINT tds_rule_section_check CHECK (section IN ('194Q', '194C', '194J', '194H')),
  what            text NOT NULL,
  rate_pct        numeric(5,2) NOT NULL CONSTRAINT tds_rule_rate_check CHECK (rate_pct BETWEEN 0 AND 100),          -- companies, firms
  person_rate_pct numeric(5,2) NOT NULL CONSTRAINT tds_rule_person_check CHECK (person_rate_pct BETWEEN 0 AND 100),  -- an individual or HUF
  no_pan_rate_pct numeric(5,2) NOT NULL CONSTRAINT tds_rule_nopan_check CHECK (no_pan_rate_pct BETWEEN 0 AND 100),
  bill_limit      numeric(14,2),                                                   -- one bill above this: TDS at once
  year_limit      numeric(14,2) NOT NULL,                                          -- the year's bills above this: TDS
  only_above      boolean NOT NULL,                                                -- true: only on the part above the year's limit (194Q)
  row_version     bigint NOT NULL DEFAULT 1
);
INSERT INTO tds_rule (section, what, rate_pct, person_rate_pct, no_pan_rate_pct, bill_limit, year_limit, only_above) VALUES
  ('194Q', 'Goods bought', 0.10, 0.10, 5, NULL, 5000000, true),
  ('194C', 'Job work and transport', 2, 1, 20, 30000, 100000, false);
CREATE FUNCTION tds_rule_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('company.settings', 'change the TDS rates');
  RETURN NEW;
END $$;
CREATE TRIGGER tds_rule_guard BEFORE INSERT OR UPDATE ON tds_rule FOR EACH ROW EXECUTE FUNCTION tds_rule_guard();
CREATE TRIGGER tds_rule_no_delete BEFORE DELETE ON tds_rule FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_tds_rule_row_version BEFORE UPDATE ON tds_rule FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- X02: a transporter's declaration of owning 10 trucks or fewer, for one financial year.
CREATE TABLE transporter_declaration (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vendor_id     bigint NOT NULL REFERENCES vendor,
  fy            text NOT NULL,
  declared_on   date NOT NULL,
  created_by    bigint NOT NULL REFERENCES app_user,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transporter_declaration_uq UNIQUE (vendor_id, fy)
);
CREATE FUNCTION transporter_declaration_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'A declaration is never changed or deleted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('money.payment.create', 'record a transporter''s declaration');
  IF NOT erp.vendor_is_transporter(NEW.vendor_id) THEN RAISE EXCEPTION 'Only a transporter gives this declaration (X02)' USING ERRCODE = 'restrict_violation'; END IF;
  IF (SELECT pan FROM erp.vendor WHERE id = NEW.vendor_id) IS NULL THEN RAISE EXCEPTION 'Enter the transporter''s PAN first: without it the declaration does not count (X02)' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.declared_on > erp.today_ist() THEN RAISE EXCEPTION 'The day of the declaration is in the future' USING ERRCODE = 'restrict_violation'; END IF;
  NEW.fy := erp.financial_year_label(NEW.declared_on);
  RETURN NEW;
END $$;
CREATE TRIGGER transporter_declaration_guard BEFORE INSERT OR UPDATE OR DELETE ON transporter_declaration FOR EACH ROW EXECUTE FUNCTION transporter_declaration_guard();

-- Each posted bill with its section, the value before GST, the year's running total of the PAN, and the TDS.
-- Goods: 194Q. A job-work bill (an expense bill matched to jobs, 040) and a transporter's bill: 194C. Other expense bills
-- (professional fees, commission) have no section here: the payment says it (194J, 194H).
CREATE VIEW payable_tds AS
WITH b AS (
  SELECT 'bill'::text AS kind, b.id, b.number, b.vendor_id, b.bill_date, (erp.bill_totals(b.id)).taxable AS base,
         CASE WHEN b.kind = 'material' THEN '194Q' ELSE '194C' END AS section
    FROM erp.purchase_bill b WHERE b.status = 'posted' AND (b.kind = 'material' OR EXISTS (SELECT 1 FROM erp.job_work_bill_match m WHERE m.bill_id = b.id))
  UNION ALL
  SELECT 'transporter', t.transporter_bill_id, t.bill_no, t.transporter_id, t.bill_date, t.amount, '194C' FROM erp.payable_transporter_bill t
), r AS (
  SELECT b.*, v.legal_name AS vendor, v.pan, erp.financial_year_label(b.bill_date) AS fy, coalesce(v.pan, 'V' || v.id) AS party, u.bill_limit, u.year_limit, u.only_above,
         CASE WHEN b.kind = 'transporter' AND v.pan IS NOT NULL AND EXISTS (SELECT 1 FROM erp.transporter_declaration d WHERE d.vendor_id = v.id AND d.fy = erp.financial_year_label(b.bill_date)) THEN 0
              WHEN v.pan IS NULL THEN u.no_pan_rate_pct WHEN substr(v.pan, 4, 1) IN ('P', 'H') THEN u.person_rate_pct ELSE u.rate_pct END AS rate
    FROM b JOIN erp.vendor v ON v.id = b.vendor_id JOIN erp.tds_rule u ON u.section = b.section
), w AS (
  SELECT r.*, sum(base) OVER y AS running,
         coalesce(sum(CASE WHEN base > bill_limit THEN base ELSE 0 END) OVER (PARTITION BY party, section, fy ORDER BY bill_date, kind, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS taxed_before
    FROM r WINDOW y AS (PARTITION BY party, section, fy ORDER BY bill_date, kind, id)
)
SELECT w.kind, w.id, w.number, w.vendor_id, w.vendor, w.pan, w.bill_date, w.fy, w.section, w.base, w.running, w.rate, x.on_amount, round(x.on_amount * w.rate / 100, 0)::numeric(14,2) AS tds,
       EXISTS (SELECT 1 FROM erp.vendor_payment_allocation a JOIN erp.vendor_payment p ON p.id = a.payment_id
                WHERE p.status <> 'cancelled' AND p.tds_section IS NOT NULL AND (w.kind = 'bill' AND a.bill_id = w.id OR w.kind = 'transporter' AND a.transporter_bill_id = w.id)) AS deducted
  FROM w CROSS JOIN LATERAL (SELECT CASE
         WHEN w.only_above THEN least(w.base, greatest(w.running - w.year_limit, 0))
         WHEN w.running > w.year_limit AND w.running - w.base <= w.year_limit THEN w.running - w.taxed_before     -- the year's limit is crossed here: the earlier bills count too
         WHEN w.running > w.year_limit OR w.base > w.bill_limit THEN w.base ELSE 0.00 END AS on_amount) x;

SELECT erp.enable_audit('tds_rule');
SELECT erp.enable_audit('transporter_declaration');
GRANT SELECT, UPDATE ON tds_rule TO erp_app;
GRANT SELECT, INSERT ON transporter_declaration TO erp_app;
GRANT SELECT ON payable_tds TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
