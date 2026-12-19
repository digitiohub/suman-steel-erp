-- =============================================================================
-- 045 — GSTR-2B: what the suppliers filed, against our purchase bills (Phase 6)
--
-- Rule: docs/blueprint/Tally_Reports.md RP03 — Accounts imports the GSTR-2B file of a month; the ERP lists what matches, what
-- differs, portal entries with no bill, and bills the portal does not show. Nothing is changed in the bills.
-- [PENDING RP03-format] the columns are those of the portal's Excel file (sheet B2B) as known today; the owner confirms
-- with a real file. Credit notes of suppliers are not matched yet.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE TABLE gstr2b_import (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id   smallint NOT NULL REFERENCES company,
  month        date NOT NULL CONSTRAINT gstr2b_import_month_check CHECK (extract(day FROM month) = 1),
  file_name    text NOT NULL CONSTRAINT gstr2b_import_file_check CHECK (length(file_name) <= 200),
  imported_by  bigint NOT NULL REFERENCES app_user,
  imported_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gstr2b_import_month_ix ON gstr2b_import (company_id, month, id DESC);
CREATE TABLE gstr2b_row (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  import_id    bigint NOT NULL REFERENCES gstr2b_import,
  gstin        text NOT NULL CONSTRAINT gstr2b_row_gstin_check CHECK (gstin ~ '^[0-9A-Z]{15}$'),
  supplier     text CONSTRAINT gstr2b_row_supplier_check CHECK (length(supplier) <= 200),
  invoice_no   text NOT NULL CONSTRAINT gstr2b_row_invoice_check CHECK (btrim(invoice_no) <> '' AND length(invoice_no) <= 40),
  invoice_key  text GENERATED ALWAYS AS (upper(regexp_replace(invoice_no, '\s', '', 'g'))) STORED,
  invoice_date date,
  taxable      numeric(14,2) NOT NULL,
  igst         numeric(14,2) NOT NULL,
  cgst         numeric(14,2) NOT NULL,
  sgst         numeric(14,2) NOT NULL,
  CONSTRAINT gstr2b_row_uq UNIQUE (import_id, gstin, invoice_key, invoice_date)
);
CREATE FUNCTION gstr2b_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'An imported GSTR-2B file is never changed: import the month again' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('purchase.bill.create', 'import a GSTR-2B file');
  RETURN NEW;
END $$;
CREATE TRIGGER gstr2b_import_guard BEFORE INSERT OR UPDATE OR DELETE ON gstr2b_import FOR EACH ROW EXECUTE FUNCTION gstr2b_guard();
CREATE TRIGGER gstr2b_row_guard BEFORE INSERT OR UPDATE OR DELETE ON gstr2b_row FOR EACH ROW EXECUTE FUNCTION gstr2b_guard();

-- The last file of each month counts; an earlier one of the same month stays as history.
CREATE VIEW gstr2b_current AS
SELECT r.*, i.month FROM erp.gstr2b_row r JOIN erp.gstr2b_import i ON i.id = r.import_id
 WHERE i.id = (SELECT max(x.id) FROM erp.gstr2b_import x WHERE x.company_id = i.company_id AND x.month = i.month);

-- One month: the portal's rows against our posted bills (of any month: a supplier may file late), and our bills dated
-- up to that month's end that no file has shown yet. A difference of up to ₹1 is rounding.
CREATE FUNCTION gstr2b_check(p_month date) RETURNS TABLE (result text, gstin text, supplier text, invoice_no text, invoice_date date, bill_id bigint, bill_no text,
  portal_taxable numeric, portal_gst numeric, bill_taxable numeric, bill_gst numeric) LANGUAGE sql STABLE AS $$
  WITH b AS (SELECT b.id, b.number, v.gstin, v.legal_name, b.vendor_invoice_no, b.invoice_key, b.invoice_date, t.taxable, t.cgst + t.sgst + t.igst AS gst
               FROM erp.purchase_bill b JOIN erp.vendor v ON v.id = b.vendor_id CROSS JOIN LATERAL erp.bill_totals(b.id) t WHERE b.status = 'posted' AND v.gstin IS NOT NULL)
  SELECT CASE WHEN b.id IS NULL THEN 'no_bill' WHEN abs(b.taxable - r.taxable) > 1 OR abs(b.gst - r.igst - r.cgst - r.sgst) > 1 THEN 'differs' ELSE 'matched' END,
         r.gstin, coalesce(b.legal_name, r.supplier), r.invoice_no, r.invoice_date, b.id, b.number, r.taxable, r.igst + r.cgst + r.sgst, b.taxable, b.gst
    FROM erp.gstr2b_current r LEFT JOIN b ON b.gstin = r.gstin AND b.invoice_key = r.invoice_key AND erp.financial_year_label(b.invoice_date) = erp.financial_year_label(coalesce(r.invoice_date, b.invoice_date))
   WHERE r.month = p_month
  UNION ALL
  SELECT 'not_on_portal', b.gstin, b.legal_name, b.vendor_invoice_no, b.invoice_date, b.id, b.number, NULL, NULL, b.taxable, b.gst FROM b
   WHERE b.gst > 0 AND b.invoice_date < p_month + interval '1 month' AND NOT EXISTS (SELECT 1 FROM erp.gstr2b_current r WHERE r.gstin = b.gstin AND r.invoice_key = b.invoice_key)
$$;

SELECT erp.enable_audit('gstr2b_import');
GRANT SELECT, INSERT ON gstr2b_import, gstr2b_row TO erp_app;
GRANT SELECT ON gstr2b_current TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
