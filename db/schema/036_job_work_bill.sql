-- =============================================================================
-- 036 — The vendor's job-work bill matched to the jobs received (Phase 5d)
--
-- Rule: docs/blueprint/Operations.md JW10 — a job-work bill is entered in the purchase bill screen like any bill
-- (an expense bill, with the SAC the CA sets and TDS 194C at payment), matched to the jobs received, and checked
-- against the agreed rate: a difference alerts the Owner when the bill is posted.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE TABLE job_work_bill_match (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bill_id          bigint NOT NULL REFERENCES purchase_bill,
  challan_line_id  bigint NOT NULL REFERENCES job_work_challan_line,
  matched_by       bigint NOT NULL REFERENCES app_user,
  matched_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_work_bill_match_once UNIQUE (challan_line_id)          -- a job received is billed once
);
CREATE INDEX job_work_bill_match_bill ON job_work_bill_match (bill_id);

CREATE FUNCTION job_work_bill_match_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b erp.purchase_bill; l record;
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'A job-work match is not changed: take it off and match again' USING ERRCODE = 'restrict_violation'; END IF;
  SELECT * INTO b FROM erp.purchase_bill WHERE id = coalesce(NEW.bill_id, OLD.bill_id);
  PERFORM erp.require_actor('purchase.bill.create', 'match a job-work bill');
  IF b.status <> 'draft' THEN RAISE EXCEPTION 'Jobs are matched while the bill is a draft (JW10)' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF b.kind <> 'expense' THEN RAISE EXCEPTION 'A job-work bill is entered as an expense bill (JW10)' USING ERRCODE = 'restrict_violation'; END IF;
  SELECT o.vendor_id, x.received_at, x.rejected INTO l
    FROM erp.job_work_challan_line x JOIN erp.job_work_challan c ON c.id = x.challan_id JOIN erp.job_work_order o ON o.id = c.order_id WHERE x.id = NEW.challan_line_id;
  IF l.vendor_id IS DISTINCT FROM b.vendor_id THEN RAISE EXCEPTION 'That job was done by another vendor (JW10)' USING ERRCODE = 'restrict_violation'; END IF;
  IF l.received_at IS NULL OR l.rejected THEN RAISE EXCEPTION 'Only a job received back and accepted is billed (JW10)' USING ERRCODE = 'restrict_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER job_work_bill_match_guard BEFORE INSERT OR UPDATE OR DELETE ON job_work_bill_match FOR EACH ROW EXECUTE FUNCTION job_work_bill_match_guard();

-- What the matched jobs cost at the agreed rate.
CREATE FUNCTION job_work_bill_expected(p_bill bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT sum(x.job_cost) FROM erp.job_work_bill_match m JOIN erp.job_work_challan_line x ON x.id = m.challan_line_id WHERE m.bill_id = p_bill
$$;

-- JW10: posting a job-work bill whose value differs from the agreed rate alerts the Owner.
CREATE FUNCTION job_work_bill_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE want numeric; got numeric;
BEGIN
  IF NEW.status = 'posted' AND OLD.status <> 'posted' THEN
    want := erp.job_work_bill_expected(NEW.id);
    IF want IS NOT NULL THEN
      got := (erp.bill_totals(NEW.id)).taxable;
      IF got <> want THEN
        INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
        VALUES ('job_work_bill_rate', 'purchase_bill', NEW.id, format('Job-work bill %s of %s: ₹%s before GST, but the jobs received at the agreed rate come to ₹%s.',
                                                                      NEW.number, (SELECT legal_name FROM erp.vendor WHERE id = NEW.vendor_id), got, want));
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER job_work_bill_check AFTER UPDATE ON purchase_bill FOR EACH ROW EXECUTE FUNCTION job_work_bill_check();

SELECT erp.enable_audit('job_work_bill_match');
GRANT SELECT, INSERT, DELETE ON job_work_bill_match TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
