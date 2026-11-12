-- =============================================================================
-- SUMAN STEELS ERP — step 2r1, owner's answers of 13 Nov 2026 (review of the step 2r1 pull request)
--   * V03/C13: a vendor's contact has two ticks, like a customer's: "Purchase orders" (orders go to this person)
--     and "Payments & ledger" (payment advice and the ledger). One person may have both, or neither. Stored now;
--     sending comes later. A customer's contact never carries the vendor ticks (and the reverse, 016).
--   * O05/O03: an order to an Unregistered supplier shows NO GST: rate and amount without tax. The order keeps its
--     HSN rate line (G05) for the CA's answer on reverse charge (step 3c, [PENDING Q-2r1-RCM]).
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Vendor contact ticks
-- -----------------------------------------------------------------------------
ALTER TABLE contact
  ADD COLUMN for_purchase_orders boolean NOT NULL DEFAULT false,
  ADD COLUMN for_payments boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT contact_purposes_vendor_only CHECK (customer_site_id IS NULL OR NOT (for_purchase_orders OR for_payments));

-- -----------------------------------------------------------------------------
-- 2. No GST on an order to an Unregistered supplier
-- -----------------------------------------------------------------------------
-- no_gst is set from the vendor while the order is a draft, and kept as it was confirmed afterwards (what the vendor
-- was sent never changes, even if the vendor registers later).
ALTER TABLE purchase_order ADD COLUMN no_gst boolean NOT NULL DEFAULT false;

CREATE FUNCTION purchase_order_no_gst() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status = 'draft' THEN
    NEW.no_gst := coalesce((SELECT v.is_unregistered FROM erp.vendor v WHERE v.id = NEW.vendor_id), false);
  ELSE
    NEW.no_gst := OLD.no_gst;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_order_no_gst BEFORE INSERT OR UPDATE ON purchase_order FOR EACH ROW EXECUTE FUNCTION purchase_order_no_gst();

-- Each line's value and GST, worked out when read: no GST when the order says so.
CREATE OR REPLACE VIEW purchase_order_line_calc AS
SELECT l.*, a.amount, t.cgst, t.sgst, t.igst
  FROM erp.purchase_order_line l
  JOIN erp.purchase_order o ON o.id = l.po_id
 CROSS JOIN LATERAL (SELECT erp.po_line_amount(l.rate_basis, l.unit, l.quantity, l.weight_kg, l.length_mm, l.rate) AS amount) a
 CROSS JOIN LATERAL erp.gst_split(a.amount, CASE WHEN o.no_gst THEN 0 ELSE l.gst_rate END, o.inter_state) t;

-- Drafts to unregistered suppliers made by the previous version take the new rule; confirmed orders stay as sent.
UPDATE purchase_order o SET no_gst = true
  FROM vendor v WHERE v.id = o.vendor_id AND v.is_unregistered AND o.status = 'draft';
