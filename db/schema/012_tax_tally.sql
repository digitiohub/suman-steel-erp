-- =============================================================================
-- SUMAN STEELS ERP — Phase 2b1: HSN/SAC and GST rates, charges, Tally ledgers,
-- the GST ledger mapping, Tally stock items and company settings
--
--   0. Permissions (owner's answers, 25 and 26 Oct 2026): tax.edit also for
--      Accounts and Sales (add codes, propose rates); new tax.approve (Owners,
--      Accounts head) verifies codes, makes rates usable and confirms the GST
--      ledger mapping; new company.settings (Owners) for the company settings
--      and for recording the CA's confirmation of a charge (or reopening it).
--   1. Company settings (G01, G13): our GSTIN is set at setup and never typed
--      by staff; the round-off ledger is one of our Tally ledgers.
--   2. HSN/SAC codes (G04–G06): created by tax.edit, verified by tax.approve;
--      deactivated with a reason, never deleted; code and kind never change;
--      a verified code never goes back to provisional.
--   3. GST rate lines (G04, G05): a rate change is a new dated line, never an
--      edit of the old one; proposed by tax.edit, made usable by tax.approve,
--      withdrawn by an Owner (with a reason) while no document uses it. Usable
--      lines of one code follow each other without a gap or an overlap; the
--      latest is open-ended. A provisional code has no usable rate (gst_rate_on).
--   4. Charges (G07, G08, G10, G11, Purchase F01): the SAC is a verified SAC
--      code; the CA's confirmation (name or note, date) locks the SAC, the
--      GST ticks and the use; an Owner reopens with a reason.
--   5. Tally ledgers (C14, G09, G12, TL04, TL05): a party's ledger is never a
--      GST head, round-off or charge ledger, and the other way round.
--   6. GST ledger mapping (G12): each head picks a Tally ledger and is then
--      confirmed; input, output and reverse-charge GST never share a ledger; a changed ledger
--      must be confirmed again; posting (later phases) asks tax_ledger_for(),
--      which refuses a head that is not confirmed.
--   7. Tally stock items (P14, TL06): each carries a verified HSN code.
--   8. Import batches for HSN codes, charges, Tally ledgers and stock items,
--      with "Undo this import" as for customers and vendors (C16).
--   9. The demo lock also looks at the new masters.
--
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 0. Permissions (docs/security/role_permissions.md)
-- -----------------------------------------------------------------------------
UPDATE permission
   SET description = 'Add HSN/SAC codes and propose GST rates with a date; charges (until the CA confirms them); Tally stock items; pick the Tally ledger of each GST head'
 WHERE key = 'tax.edit';
INSERT INTO role_permission (role_id, permission_key)
SELECT id, 'tax.edit' FROM role WHERE key IN ('accounts', 'sales');

UPDATE permission SET sort_order = sort_order + 1 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'tax.edit');
INSERT INTO permission (key, description, "group", sort_order)
SELECT 'tax.approve', 'Verify HSN/SAC codes and make proposed GST rates usable; confirm the Tally ledger picked for each GST, TDS and TCS head (posting waits until it is confirmed)', 'Masters', sort_order + 1
  FROM permission WHERE key = 'tax.edit';
INSERT INTO role_permission (role_id, permission_key)
SELECT id, 'tax.approve' FROM role WHERE key IN ('owner', 'accounts_head');

UPDATE permission SET sort_order = sort_order + 1 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'activity.log.view');
INSERT INTO permission (key, description, "group", sort_order)
SELECT 'company.settings', 'Company settings (name, round-off ledger, rate-wise GST ledgers); record the CA''s confirmation of a charge, or reopen it with a reason', 'Users and security', sort_order + 1
  FROM permission WHERE key = 'activity.log.view';
INSERT INTO role_permission (role_id, permission_key)
SELECT id, 'company.settings' FROM role WHERE key = 'owner';

-- -----------------------------------------------------------------------------
-- 1. A ledger's other links (TL04): a party's ledger is never also a GST head,
--    the round-off ledger or a charge's ledger.
-- -----------------------------------------------------------------------------
ALTER TABLE charge
  ADD COLUMN purchase_ledger_id bigint REFERENCES tally_ledger,
  ADD COLUMN sales_ledger_id    bigint REFERENCES tally_ledger;

-- What a ledger is linked to as a party ledger, or NULL.
CREATE FUNCTION ledger_party(p_ledger bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT 'customer ' || c.legal_name FROM erp.customer_ledger cl JOIN erp.customer c ON c.id = cl.customer_id WHERE cl.ledger_id = p_ledger LIMIT 1),
    (SELECT 'vendor ' || v.legal_name FROM erp.vendor_ledger vl JOIN erp.vendor v ON v.id = vl.vendor_id WHERE vl.ledger_id = p_ledger LIMIT 1))
$$;

-- A head in words, for messages: CGST_INPUT → "CGST input", RCM_IGST → "reverse-charge IGST".
CREATE FUNCTION tax_head_label(p_head text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_head
    WHEN 'TDS_PAYABLE' THEN 'TDS payable' WHEN 'TCS_PAYABLE' THEN 'TCS payable' WHEN 'FREIGHT_INWARD' THEN 'freight inward'
    WHEN 'ROUND_OFF' THEN 'round-off'
    ELSE CASE WHEN p_head LIKE 'RCM\_%' THEN 'reverse-charge ' || substr(p_head, 5) ELSE split_part(p_head, '_', 1) || ' ' || lower(split_part(p_head, '_', 2)) END
  END
$$;

-- What a ledger is linked to as a GST head, round-off or charge ledger, or NULL.
CREATE FUNCTION ledger_tax_use(p_ledger bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT 'the GST head ' || erp.tax_head_label(m.tax_head) FROM erp.tax_ledger_map m WHERE m.ledger_id = p_ledger LIMIT 1),
    (SELECT 'round-off' FROM erp.company WHERE round_off_ledger_id = p_ledger LIMIT 1),
    (SELECT 'the charge ' || ch.name FROM erp.charge ch WHERE p_ledger IN (ch.purchase_ledger_id, ch.sales_ledger_id) LIMIT 1))
$$;

-- Every check of a ledger's other uses first locks the ledger row, so two people linking one ledger at the
-- same moment are taken one after the other and the second sees the first (review, Codex P1).
CREATE FUNCTION lock_ledger(p_ledger bigint) RETURNS void LANGUAGE sql AS $$
  SELECT 1 FROM erp.tally_ledger WHERE id = p_ledger FOR UPDATE
$$;

CREATE FUNCTION party_ledger_not_tax() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE used text;
BEGIN
  PERFORM erp.lock_ledger(NEW.ledger_id);
  used := erp.ledger_tax_use(NEW.ledger_id);
  IF used IS NOT NULL THEN
    RAISE EXCEPTION 'This Tally ledger is linked to % — a customer''s or vendor''s ledger must be its own (TL04)', used;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_ledger_not_tax BEFORE INSERT OR UPDATE OF ledger_id ON customer_ledger FOR EACH ROW EXECUTE FUNCTION party_ledger_not_tax();
CREATE TRIGGER vendor_ledger_not_tax BEFORE INSERT OR UPDATE OF ledger_id ON vendor_ledger FOR EACH ROW EXECUTE FUNCTION party_ledger_not_tax();

CREATE FUNCTION tax_ledger_not_party(p_ledger bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE used text;
BEGIN
  PERFORM erp.lock_ledger(p_ledger);
  used := erp.ledger_party(p_ledger);
  IF used IS NOT NULL THEN
    RAISE EXCEPTION 'This Tally ledger belongs to the % — pick a GST, round-off or expense ledger instead (TL04)', used;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Company settings (G01, G13)
-- -----------------------------------------------------------------------------
ALTER TABLE company
  ADD COLUMN gst_ledgers_rate_wise boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT company_name_given CHECK (btrim(name) <> '' AND length(name) <= 200);

CREATE FUNCTION company_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.gstin IS DISTINCT FROM OLD.gstin THEN
    RAISE EXCEPTION 'Our GSTIN is set when the system is set up and is never typed by staff (G01)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.name, NEW.round_off_ledger_id, NEW.gst_ledgers_rate_wise) IS DISTINCT FROM (OLD.name, OLD.round_off_ledger_id, OLD.gst_ledgers_rate_wise) THEN
    PERFORM erp.require_actor('company.settings', 'change the company settings');
  END IF;
  IF NEW.round_off_ledger_id IS DISTINCT FROM OLD.round_off_ledger_id AND NEW.round_off_ledger_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM erp.tally_ledger WHERE id = NEW.round_off_ledger_id AND company_id = NEW.id) THEN
      RAISE EXCEPTION 'The round-off ledger must be one of this company''s Tally ledgers' USING ERRCODE = 'restrict_violation';
    END IF;
    PERFORM erp.tax_ledger_not_party(NEW.round_off_ledger_id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER company_guard BEFORE UPDATE ON company FOR EACH ROW EXECUTE FUNCTION company_guard();
CREATE TRIGGER company_no_delete BEFORE DELETE ON company FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- -----------------------------------------------------------------------------
-- 3. HSN / SAC codes (G04)
-- -----------------------------------------------------------------------------
ALTER TABLE hsn_code
  ADD COLUMN is_active       boolean NOT NULL DEFAULT true,
  ADD COLUMN status_reason   text,
  ADD COLUMN created_by      bigint REFERENCES app_user,
  ADD COLUMN created_at      timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN import_batch_id bigint REFERENCES import_batch,
  ADD CONSTRAINT hsn_description_given CHECK (btrim(description) <> '' AND length(description) <= 300),
  ADD CONSTRAINT hsn_inactive_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> '');
ALTER TABLE hsn_code RENAME CONSTRAINT hsn_code_check TO hsn_code_format;
ALTER TABLE hsn_code RENAME CONSTRAINT hsn_code_check1 TO hsn_verified_by_whom;

CREATE FUNCTION hsn_code_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('tax.edit', 'add an HSN or SAC code');
  ELSE
    IF (NEW.code, NEW.kind) IS DISTINCT FROM (OLD.code, OLD.kind) THEN
      RAISE EXCEPTION 'An HSN or SAC code and its kind never change: deactivate it with a reason and add the right one' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status = 'verified' AND NEW.status = 'provisional' THEN
      RAISE EXCEPTION 'A verified code does not go back to provisional: deactivate it with a reason instead' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.description, NEW.status, NEW.is_active, NEW.status_reason) IS DISTINCT FROM (OLD.description, OLD.status, OLD.is_active, OLD.status_reason) THEN
      PERFORM erp.require_actor('tax.edit', 'change an HSN or SAC code');
    END IF;
  END IF;
  IF NEW.status = 'verified' AND (TG_OP = 'INSERT' OR OLD.status = 'provisional') THEN
    -- Owner's answer, 26 Oct 2026: a verified code's rate goes onto invoices, so verifying is tax.approve.
    PERFORM erp.require_actor('tax.approve', 'verify an HSN or SAC code');
    IF NOT NEW.is_active THEN
      RAISE EXCEPTION 'A deactivated code cannot be verified' USING ERRCODE = 'restrict_violation';
    END IF;
    IF erp.actor_id() IS NOT NULL AND NEW.verified_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person verifying must be the one recorded' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hsn_code_guard BEFORE INSERT OR UPDATE ON hsn_code FOR EACH ROW EXECUTE FUNCTION hsn_code_guard();

-- -----------------------------------------------------------------------------
-- 4. GST rate lines (G04, G05): proposed, made usable, never edited
-- -----------------------------------------------------------------------------
-- Owner's answers, 26 Oct 2026: anyone with tax.edit adds a code and PROPOSES a
-- rate line; only tax.approve (Owners, Accounts head) makes a line usable (a
-- wrong usable rate goes onto invoices). An Owner may WITHDRAW a line, with a
-- reason, while no document uses it; it is kept, marked withdrawn, and logged.
-- Usable lines of one code follow each other without a gap or an overlap; the
-- latest usable line is open-ended. At most one proposal waits per code.
ALTER TABLE hsn_rate
  ADD COLUMN created_by      bigint REFERENCES app_user,
  ADD COLUMN created_at      timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN import_batch_id bigint REFERENCES import_batch,
  ADD COLUMN approved_by     bigint REFERENCES app_user,
  ADD COLUMN approved_at     timestamptz,
  ADD COLUMN withdrawn_by    bigint REFERENCES app_user,
  ADD COLUMN withdrawn_at    timestamptz,
  ADD COLUMN withdraw_reason text,
  ADD CONSTRAINT hsn_rate_approved_by_whom CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  ADD CONSTRAINT hsn_rate_withdrawn CHECK ((withdrawn_by IS NULL) = (withdrawn_at IS NULL)
    AND (withdrawn_at IS NULL OR (btrim(coalesce(withdraw_reason, '')) <> '' AND length(withdraw_reason) <= 500)));
ALTER TABLE hsn_rate RENAME CONSTRAINT hsn_rate_gst_rate_check TO hsn_rate_from_list;
ALTER TABLE hsn_rate RENAME CONSTRAINT hsn_rate_effective_check TO hsn_rate_has_start;
-- Only usable lines (approved, not withdrawn) take part in "never overlap".
ALTER TABLE hsn_rate DROP CONSTRAINT hsn_rate_hsn_id_effective_excl;
ALTER TABLE hsn_rate ADD CONSTRAINT hsn_rate_no_overlap
  EXCLUDE USING gist (hsn_id WITH =, effective WITH &&) WHERE (approved_at IS NOT NULL AND withdrawn_at IS NULL);
CREATE UNIQUE INDEX hsn_rate_one_proposal ON hsn_rate (hsn_id) WHERE approved_at IS NULL AND withdrawn_at IS NULL;

-- Is a rate line used by a document? Any foreign key from any table (every
-- future document) to it counts — found from the catalogue, so a document table
-- added in Phase 3 is covered without changing this function.
CREATE FUNCTION rate_line_in_use(p_rate bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE r record; found int;
BEGIN
  FOR r IN
    SELECT src.relname AS src_table, a.attname AS col, format('%I.%I', ns.nspname, src.relname) AS qualified
      FROM pg_constraint c
      JOIN pg_class src ON src.oid = c.conrelid JOIN pg_namespace ns ON ns.oid = src.relnamespace
      JOIN pg_class tgt ON tgt.oid = c.confrelid JOIN pg_namespace tns ON tns.oid = tgt.relnamespace AND tns.nspname = 'erp'
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND tgt.relname = 'hsn_rate'
  LOOP
    EXECUTE format('SELECT 1 FROM %s WHERE %I = $1 LIMIT 1', r.qualified, r.col) INTO found USING p_rate;
    IF found IS NOT NULL THEN RETURN replace(r.src_table, '_', ' '); END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION hsn_rate_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest erp.hsn_rate; used text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('tax.edit', 'propose a GST rate');
    IF NEW.withdrawn_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new rate line is not withdrawn' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT upper_inf(NEW.effective) THEN
      RAISE EXCEPTION 'A new rate line runs until the next rate change: give only the date it starts' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.hsn_code WHERE id = NEW.hsn_id AND is_active) THEN
      RAISE EXCEPTION 'This code is deactivated: it gets no new rate' USING ERRCODE = 'restrict_violation';
    END IF;
    SELECT * INTO latest FROM erp.hsn_rate
     WHERE hsn_id = NEW.hsn_id AND approved_at IS NOT NULL AND withdrawn_at IS NULL ORDER BY lower(effective) DESC LIMIT 1;
    IF latest.id IS NOT NULL AND lower(NEW.effective) <= lower(latest.effective) THEN
      RAISE EXCEPTION 'A rate change starts after the last one (from %): earlier rate lines are never changed', to_char(lower(latest.effective), 'DD Mon YYYY')
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.approved_at IS NOT NULL THEN
      PERFORM erp.require_actor('tax.approve', 'make a GST rate usable');
      IF erp.actor_id() IS NOT NULL AND NEW.approved_by IS DISTINCT FROM erp.actor_id() THEN
        RAISE EXCEPTION 'The person approving must be the one recorded' USING ERRCODE = 'restrict_violation';
      END IF;
      IF latest.id IS NOT NULL AND upper(latest.effective) IS DISTINCT FROM lower(NEW.effective) THEN
        RAISE EXCEPTION 'The rate before must end the day before this one starts (no gap, no overlap)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.withdrawn_at IS NOT NULL THEN
    RAISE EXCEPTION 'A withdrawn rate line is never changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.hsn_id, NEW.gst_rate, lower(NEW.effective), NEW.created_by, NEW.created_at, NEW.import_batch_id)
     IS DISTINCT FROM (OLD.hsn_id, OLD.gst_rate, lower(OLD.effective), OLD.created_by, OLD.created_at, OLD.import_batch_id) THEN
    RAISE EXCEPTION 'A GST rate line is never edited: a rate change is a new line from its date' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.approved_at IS NOT NULL AND NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
    RAISE EXCEPTION 'A usable rate line stays approved: an Owner may withdraw it instead' USING ERRCODE = 'restrict_violation';
  END IF;

  IF NEW.withdrawn_at IS NOT NULL THEN
    -- Withdrawn: an Owner, with a reason, only while no document uses the line; only the latest usable line.
    PERFORM erp.require_actor('owner', 'withdraw a GST rate line');
    IF erp.actor_id() IS NOT NULL AND NEW.withdrawn_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person withdrawing must be the one recorded' USING ERRCODE = 'restrict_violation';
    END IF;
    used := erp.rate_line_in_use(OLD.id);
    IF used IS NOT NULL THEN
      RAISE EXCEPTION 'This rate line is used by a document (%): it cannot be withdrawn', used USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.approved_at IS NOT NULL AND NOT upper_inf(OLD.effective) THEN
      RAISE EXCEPTION 'Only the latest rate line can be withdrawn: a later rate starts after it' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.approved_at IS DISTINCT FROM OLD.approved_at OR upper(NEW.effective) IS DISTINCT FROM upper(OLD.effective) THEN
      RAISE EXCEPTION 'Withdraw the line on its own' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF NEW.approved_at IS NOT NULL AND OLD.approved_at IS NULL THEN
    -- Made usable: tax.approve; it must follow the latest usable line, which ends the day before.
    PERFORM erp.require_actor('tax.approve', 'make a GST rate usable');
    IF erp.actor_id() IS NOT NULL AND NEW.approved_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person approving must be the one recorded' USING ERRCODE = 'restrict_violation';
    END IF;
    SELECT * INTO latest FROM erp.hsn_rate
     WHERE hsn_id = NEW.hsn_id AND approved_at IS NOT NULL AND withdrawn_at IS NULL AND id <> NEW.id ORDER BY lower(effective) DESC LIMIT 1;
    IF latest.id IS NOT NULL AND lower(NEW.effective) <= lower(latest.effective) THEN
      RAISE EXCEPTION 'A usable rate from % is later than this proposal: withdraw this proposal and propose again', to_char(lower(latest.effective), 'DD Mon YYYY')
        USING ERRCODE = 'restrict_violation';
    END IF;
    IF latest.id IS NOT NULL AND upper(latest.effective) IS DISTINCT FROM lower(NEW.effective) THEN
      RAISE EXCEPTION 'The rate before must end the day before this one starts (no gap, no overlap)' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF upper(NEW.effective) IS DISTINCT FROM upper(OLD.effective) THEN
    IF OLD.approved_at IS NULL THEN
      RAISE EXCEPTION 'A proposed rate line is not ended: it waits for approval' USING ERRCODE = 'restrict_violation';
    END IF;
    IF upper_inf(OLD.effective) THEN
      -- Ended by the next usable line, in the same transaction.
      PERFORM erp.require_actor('tax.approve', 'make a GST rate usable');
    ELSIF upper_inf(NEW.effective) AND NOT EXISTS (
        SELECT 1 FROM erp.hsn_rate WHERE hsn_id = NEW.hsn_id AND approved_at IS NOT NULL AND withdrawn_at IS NULL AND lower(effective) = upper(OLD.effective)) THEN
      -- Running on again because the line after it was withdrawn (an Owner).
      PERFORM erp.require_actor('owner', 'withdraw a GST rate line');
    ELSE
      RAISE EXCEPTION 'A closed rate line is never changed' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hsn_rate_guard BEFORE INSERT OR UPDATE ON hsn_rate FOR EACH ROW EXECUTE FUNCTION hsn_rate_guard();

-- At the end of the transaction the usable lines of the code follow each other: every ended line has a
-- usable line from the next day, and the latest usable line runs until changed.
CREATE FUNCTION hsn_rate_contiguous() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM erp.hsn_rate u
              WHERE u.hsn_id = NEW.hsn_id AND u.approved_at IS NOT NULL AND u.withdrawn_at IS NULL AND NOT upper_inf(u.effective)
                AND NOT EXISTS (SELECT 1 FROM erp.hsn_rate s WHERE s.hsn_id = u.hsn_id AND s.approved_at IS NOT NULL AND s.withdrawn_at IS NULL
                                   AND lower(s.effective) = upper(u.effective))) THEN
    RAISE EXCEPTION 'A rate line was ended without a usable rate from the next day' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER hsn_rate_contiguous AFTER INSERT OR UPDATE ON hsn_rate
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION hsn_rate_contiguous();

-- GST rate on a date (G05, G06): only a usable line of a verified code; NULL means "unresolved" → posting refused.
CREATE OR REPLACE FUNCTION gst_rate_on(p_hsn bigint, p_date date) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT r.gst_rate FROM erp.hsn_rate r JOIN erp.hsn_code h ON h.id = r.hsn_id
   WHERE r.hsn_id = p_hsn AND r.effective @> p_date AND h.status = 'verified'
     AND r.approved_at IS NOT NULL AND r.withdrawn_at IS NULL
$$;

-- -----------------------------------------------------------------------------
-- 5. Charges (G07, G08, G10, G11, Purchase F01)
-- -----------------------------------------------------------------------------
ALTER TABLE charge
  ADD COLUMN status_reason   text,
  ADD COLUMN ca_note         text,
  ADD COLUMN ca_date         date,
  ADD COLUMN created_by      bigint REFERENCES app_user,
  ADD COLUMN created_at      timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN import_batch_id bigint REFERENCES import_batch,
  ADD CONSTRAINT charge_code_format CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{1,19}$'),
  ADD CONSTRAINT charge_name_given CHECK (btrim(name) <> '' AND length(name) <= 100),
  ADD CONSTRAINT charge_ca_details CHECK (
    (confirmed_at IS NULL AND ca_note IS NULL AND ca_date IS NULL)
    OR (confirmed_at IS NOT NULL AND btrim(coalesce(ca_note, '')) <> '' AND length(ca_note) <= 300 AND ca_date IS NOT NULL)),
  ADD CONSTRAINT charge_inactive_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> ''),
  ADD CONSTRAINT charge_ledgers_match_use CHECK (
    (purchase_ledger_id IS NULL OR applies_to IN ('purchase', 'both')) AND (sales_ledger_id IS NULL OR applies_to IN ('sales', 'both')));
ALTER TABLE charge RENAME CONSTRAINT charge_check TO charge_confirmed_by_whom;
CREATE UNIQUE INDEX charge_name_uq ON charge (lower(name));

-- Replaces the 001 lock: confirming and reopening are the Owner's (company.settings);
-- once confirmed, the SAC, the GST ticks and the use stay as the CA confirmed them.
CREATE OR REPLACE FUNCTION charge_locked() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  locked_changed boolean := (NEW.sac_id, NEW.itc_blocked, NEW.reverse_charge, NEW.applies_to)
                            IS DISTINCT FROM (OLD.sac_id, OLD.itc_blocked, OLD.reverse_charge, OLD.applies_to);
BEGIN
  IF OLD.confirmed_at IS NOT NULL AND NEW.confirmed_at IS NULL THEN
    PERFORM erp.require_actor('company.settings', 'reopen a charge confirmed by the CA');
    IF erp.actor_id() IS NOT NULL AND btrim(coalesce(current_setting('erp.reason', true), '')) = '' THEN
      RAISE EXCEPTION 'Give a reason for reopening a charge confirmed by the CA' USING ERRCODE = 'restrict_violation';
    END IF;
    IF locked_changed THEN
      RAISE EXCEPTION 'Reopen the charge first, then change it' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF OLD.confirmed_at IS NOT NULL THEN
    IF locked_changed OR (NEW.confirmed_at, NEW.confirmed_by, NEW.ca_note, NEW.ca_date) IS DISTINCT FROM (OLD.confirmed_at, OLD.confirmed_by, OLD.ca_note, OLD.ca_date) THEN
      RAISE EXCEPTION 'Charge % is confirmed by the CA and locked: an Owner reopens it with a reason first', OLD.code USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF NEW.confirmed_at IS NOT NULL THEN
    PERFORM erp.require_actor('company.settings', 'record the CA''s confirmation of a charge');
    IF erp.actor_id() IS NOT NULL AND NEW.confirmed_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person recording the CA''s confirmation must be the one recorded' USING ERRCODE = 'restrict_violation';
    END IF;
    IF locked_changed THEN
      RAISE EXCEPTION 'Save the change first, then record the CA''s confirmation' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF (NEW.name, NEW.add_to_landed_cost, NEW.is_active, NEW.status_reason, NEW.purchase_ledger_id, NEW.sales_ledger_id) IS DISTINCT FROM
     (OLD.name, OLD.add_to_landed_cost, OLD.is_active, OLD.status_reason, OLD.purchase_ledger_id, OLD.sales_ledger_id) OR locked_changed THEN
    PERFORM erp.require_actor('tax.edit', 'change a charge');
  END IF;
  RETURN NEW;
END $$;

-- On every new charge or change: a verified, active SAC code; the ledgers are not a party's; the CA's date not in the future.
CREATE FUNCTION charge_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('tax.edit', 'add a charge');
    IF NEW.confirmed_at IS NOT NULL AND erp.actor_id() IS NOT NULL THEN
      RAISE EXCEPTION 'A new charge waits for the CA: record the CA''s confirmation after saving it' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.sac_id IS DISTINCT FROM OLD.sac_id THEN
    IF NOT EXISTS (SELECT 1 FROM erp.hsn_code WHERE id = NEW.sac_id AND kind = 'SAC' AND status = 'verified' AND is_active) THEN
      RAISE EXCEPTION 'A charge''s SAC must be a verified, active SAC code (G08)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.purchase_ledger_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.purchase_ledger_id IS DISTINCT FROM OLD.purchase_ledger_id) THEN
    PERFORM erp.tax_ledger_not_party(NEW.purchase_ledger_id);
  END IF;
  IF NEW.sales_ledger_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.sales_ledger_id IS DISTINCT FROM OLD.sales_ledger_id) THEN
    PERFORM erp.tax_ledger_not_party(NEW.sales_ledger_id);
  END IF;
  IF NEW.ca_date IS NOT NULL AND NEW.ca_date > current_date THEN
    RAISE EXCEPTION 'The CA''s date cannot be in the future' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER charge_guard BEFORE INSERT OR UPDATE ON charge FOR EACH ROW EXECUTE FUNCTION charge_guard();

-- -----------------------------------------------------------------------------
-- 6. Tally ledgers (C14, TL05)
-- -----------------------------------------------------------------------------
ALTER TABLE tally_ledger
  ADD COLUMN created_by bigint REFERENCES app_user,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT tally_ledger_group_given CHECK (btrim(tally_group) <> '' AND length(tally_group) <= 200),
  ADD CONSTRAINT tally_ledger_name_length CHECK (length(name) <= 200);

-- -----------------------------------------------------------------------------
-- 7. GST ledger mapping (G09, G12, G14)
-- -----------------------------------------------------------------------------
-- Round-off is the company's round-off ledger (section 2, Owner), so it is no
-- longer a head here. Rate-wise lines only for the six GST heads.
ALTER TABLE tax_ledger_map DROP CONSTRAINT tax_ledger_map_tax_head_check;
ALTER TABLE tax_ledger_map
  ADD CONSTRAINT tax_ledger_map_head CHECK (tax_head IN
    ('CGST_INPUT', 'SGST_INPUT', 'IGST_INPUT', 'CGST_OUTPUT', 'SGST_OUTPUT', 'IGST_OUTPUT',
     'RCM_CGST', 'RCM_SGST', 'RCM_IGST', 'TDS_PAYABLE', 'TCS_PAYABLE', 'FREIGHT_INWARD')),
  ADD CONSTRAINT tax_ledger_map_rate CHECK (gst_rate IS NULL OR (
    tax_head IN ('CGST_INPUT', 'SGST_INPUT', 'IGST_INPUT', 'CGST_OUTPUT', 'SGST_OUTPUT', 'IGST_OUTPUT')
    AND gst_rate IN (0.10, 0.25, 1.50, 3, 5, 12, 18, 28, 40))),
  ADD COLUMN mapped_by bigint REFERENCES app_user,
  ADD COLUMN mapped_at timestamptz;
ALTER TABLE tax_ledger_map RENAME CONSTRAINT tax_ledger_map_check TO tax_ledger_map_confirmed_by_whom;

CREATE FUNCTION tax_head_side(p_head text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_head LIKE '%\_INPUT' THEN 'input' WHEN p_head LIKE '%\_OUTPUT' THEN 'output' END
$$;

-- Which GST ledgers may never be shared (owner, 26 Oct 2026): input, output and reverse-charge GST each
-- keep their own ledgers, until the CA says otherwise.
CREATE FUNCTION tax_head_class(p_head text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_head LIKE 'RCM\_%' THEN 'reverse charge' ELSE erp.tax_head_side(p_head) END
$$;

CREATE FUNCTION tax_ledger_map_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE other text;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.ledger_id IS DISTINCT FROM OLD.ledger_id THEN
    PERFORM erp.require_actor('tax.edit', 'pick the Tally ledger of a GST head');
    IF NEW.confirmed_at IS NOT NULL AND erp.actor_id() IS NOT NULL THEN
      RAISE EXCEPTION 'A newly picked ledger must be confirmed again' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.tally_ledger WHERE id = NEW.ledger_id AND company_id = NEW.company_id) THEN
      RAISE EXCEPTION 'The ledger must be one of this company''s Tally ledgers' USING ERRCODE = 'restrict_violation';
    END IF;
    PERFORM erp.tax_ledger_not_party(NEW.ledger_id);
    SELECT erp.tax_head_label(m.tax_head) INTO other FROM erp.tax_ledger_map m
     WHERE m.ledger_id = NEW.ledger_id AND m.id IS DISTINCT FROM NEW.id
       AND erp.tax_head_class(m.tax_head) IS NOT NULL AND erp.tax_head_class(NEW.tax_head) IS NOT NULL
       AND erp.tax_head_class(m.tax_head) <> erp.tax_head_class(NEW.tax_head)
     LIMIT 1;
    IF other IS NOT NULL THEN
      RAISE EXCEPTION 'Input, output and reverse-charge GST never share a ledger: this ledger is already picked for % (G12)', other USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF NEW.confirmed_at IS NULL AND OLD.confirmed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A confirmed head stays confirmed until another ledger is picked for it' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.confirmed_at IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.confirmed_at IS NULL OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by) THEN
    PERFORM erp.require_actor('tax.approve', 'confirm a GST ledger');
    IF erp.actor_id() IS NOT NULL AND NEW.confirmed_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person confirming must be the one recorded' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF (NEW.tax_head, NEW.gst_rate, NEW.company_id) IS DISTINCT FROM (OLD.tax_head, OLD.gst_rate, OLD.company_id) AND TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'A head and its rate never change: pick the ledger of the right head instead' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tax_ledger_map_guard BEFORE INSERT OR UPDATE ON tax_ledger_map FOR EACH ROW EXECUTE FUNCTION tax_ledger_map_guard();
CREATE TRIGGER tax_ledger_map_no_delete BEFORE DELETE ON tax_ledger_map FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- The GST rates the rate-wise heads need: every rate above 0 on a line of an
-- active code that is in force today or later.
CREATE FUNCTION gst_rates_in_use() RETURNS SETOF numeric LANGUAGE sql STABLE AS $$
  SELECT DISTINCT r.gst_rate FROM erp.hsn_rate r JOIN erp.hsn_code h ON h.id = r.hsn_id
   WHERE h.is_active AND r.gst_rate > 0 AND r.withdrawn_at IS NULL AND (upper_inf(r.effective) OR upper(r.effective) > current_date)
   ORDER BY 1
$$;

-- Every head (and rate, when the company keeps rate-wise GST ledgers) that is
-- not yet picked and confirmed, plus round-off when it is not set (G12, G13).
CREATE FUNCTION tax_heads_unconfirmed(p_company smallint) RETURNS TABLE (tax_head text, gst_rate numeric) LANGUAGE sql STABLE AS $$
  WITH heads AS (
    SELECT h AS tax_head, NULL::numeric AS gst_rate
      FROM unnest(ARRAY['RCM_CGST', 'RCM_SGST', 'RCM_IGST', 'TDS_PAYABLE', 'TCS_PAYABLE', 'FREIGHT_INWARD']) h
    UNION ALL
    SELECT h, CASE WHEN c.gst_ledgers_rate_wise THEN r END
      FROM unnest(ARRAY['CGST_INPUT', 'SGST_INPUT', 'IGST_INPUT', 'CGST_OUTPUT', 'SGST_OUTPUT', 'IGST_OUTPUT']) h
      CROSS JOIN erp.company c
      LEFT JOIN LATERAL (SELECT erp.gst_rates_in_use() AS r) rr ON c.gst_ledgers_rate_wise
     WHERE c.id = p_company
  )
  SELECT DISTINCT x.tax_head, x.gst_rate FROM heads x
   WHERE NOT EXISTS (SELECT 1 FROM erp.tax_ledger_map m
                      WHERE m.company_id = p_company AND m.tax_head = x.tax_head
                        AND m.gst_rate IS NOT DISTINCT FROM x.gst_rate AND m.confirmed_at IS NOT NULL)
  UNION ALL
  SELECT 'ROUND_OFF', NULL FROM erp.company c WHERE c.id = p_company AND c.round_off_ledger_id IS NULL
$$;

-- The Tally ledger a posting uses for a head (later phases): refused until it is confirmed (G12).
CREATE FUNCTION tax_ledger_for(p_company smallint, p_head text, p_rate numeric DEFAULT NULL) RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE rate_wise boolean; led bigint; ok boolean;
BEGIN
  IF p_head = 'ROUND_OFF' THEN
    SELECT round_off_ledger_id INTO led FROM erp.company WHERE id = p_company;
    IF led IS NULL THEN
      RAISE EXCEPTION 'The round-off ledger is not set in Company settings: posting is refused until it is (G13)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN led;
  END IF;
  SELECT gst_ledgers_rate_wise INTO rate_wise FROM erp.company WHERE id = p_company;
  SELECT m.ledger_id, m.confirmed_at IS NOT NULL INTO led, ok FROM erp.tax_ledger_map m
   WHERE m.company_id = p_company AND m.tax_head = p_head
     AND m.gst_rate IS NOT DISTINCT FROM (CASE WHEN rate_wise AND erp.tax_head_side(p_head) IS NOT NULL THEN p_rate END);
  IF led IS NULL OR NOT ok THEN
    RAISE EXCEPTION 'The Tally ledger for % is not confirmed yet: posting is refused until an Owner or the Accounts head confirms it (G12)',
      erp.tax_head_label(p_head) || CASE WHEN rate_wise AND p_rate IS NOT NULL THEN ' at ' || trim_scale(p_rate) || '%' ELSE '' END USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN led;
END $$;

-- -----------------------------------------------------------------------------
-- 8. Tally stock items (P14, TL06)
-- -----------------------------------------------------------------------------
ALTER TABLE tally_stock_item
  ADD COLUMN is_active       boolean NOT NULL DEFAULT true,
  ADD COLUMN status_reason   text,
  ADD COLUMN created_by      bigint REFERENCES app_user,
  ADD COLUMN created_at      timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN import_batch_id bigint REFERENCES import_batch,
  ADD CONSTRAINT tally_stock_item_name_given CHECK (btrim(name) <> '' AND length(name) <= 200),
  ADD CONSTRAINT tally_stock_item_inactive_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> '');

CREATE FUNCTION tally_stock_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('tax.edit', 'add a Tally stock item');
  ELSE
    IF (NEW.name, NEW.hsn_id, NEW.unit, NEW.is_active, NEW.status_reason) IS DISTINCT FROM (OLD.name, OLD.hsn_id, OLD.unit, OLD.is_active, OLD.status_reason) THEN
      PERFORM erp.require_actor('tax.edit', 'change a Tally stock item');
    END IF;
    IF NEW.company_id IS DISTINCT FROM OLD.company_id THEN
      RAISE EXCEPTION 'A stock item stays with its company' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.hsn_id, NEW.unit) IS DISTINCT FROM (OLD.hsn_id, OLD.unit)
       AND EXISTS (SELECT 1 FROM erp.product_tally_item WHERE stock_item_id = NEW.id) THEN
      RAISE EXCEPTION 'Products are linked to this stock item: its HSN and unit stay as they are (P14)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.hsn_id IS DISTINCT FROM OLD.hsn_id THEN
    IF NOT EXISTS (SELECT 1 FROM erp.hsn_code WHERE id = NEW.hsn_id AND kind = 'HSN' AND status = 'verified' AND is_active) THEN
      RAISE EXCEPTION 'A Tally stock item needs a verified, active HSN code (P14)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tally_stock_item_guard BEFORE INSERT OR UPDATE ON tally_stock_item FOR EACH ROW EXECUTE FUNCTION tally_stock_item_guard();

-- -----------------------------------------------------------------------------
-- 9. Import batches for the new masters (C16 pattern, TL05)
-- -----------------------------------------------------------------------------
ALTER TABLE import_batch DROP CONSTRAINT import_batch_kind_check;
ALTER TABLE import_batch ADD CONSTRAINT import_batch_kind_check
  CHECK (kind IN ('customer', 'vendor', 'hsn', 'charge', 'tally_ledger', 'tally_stock_item'));
CREATE INDEX hsn_code_batch_ix ON hsn_code (import_batch_id) WHERE import_batch_id IS NOT NULL;
CREATE INDEX charge_batch_ix ON charge (import_batch_id) WHERE import_batch_id IS NOT NULL;
CREATE INDEX stock_item_batch_ix ON tally_stock_item (import_batch_id) WHERE import_batch_id IS NOT NULL;
CREATE INDEX tally_ledger_batch_ix ON tally_ledger (import_batch_id) WHERE import_batch_id IS NOT NULL;

CREATE OR REPLACE FUNCTION row_in_import_batch(tbl text, r jsonb, b bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN tbl IN ('customer', 'customer_site', 'vendor', 'tally_ledger', 'address', 'contact',
                 'hsn_code', 'hsn_rate', 'charge', 'tally_stock_item') THEN (r->>'import_batch_id')::bigint IS NOT DISTINCT FROM b
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION import_batch_in_use(p_batch bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  customers bigint[]; sites bigint[]; vendors bigint[]; addresses bigint[]; contacts bigint[]; ledgers bigint[];
  codes bigint[]; rates bigint[]; charges bigint[]; items bigint[];
  ids bigint[]; found text; r record;
BEGIN
  SELECT coalesce(array_agg(id), '{}') INTO customers FROM erp.customer WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO sites     FROM erp.customer_site WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO vendors   FROM erp.vendor WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO ledgers   FROM erp.tally_ledger WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO addresses FROM erp.address WHERE customer_site_id = ANY (sites) OR vendor_id = ANY (vendors);
  SELECT coalesce(array_agg(id), '{}') INTO contacts  FROM erp.contact WHERE customer_site_id = ANY (sites) OR vendor_id = ANY (vendors);
  SELECT coalesce(array_agg(id), '{}') INTO codes     FROM erp.hsn_code WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO rates     FROM erp.hsn_rate WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO charges   FROM erp.charge WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO items     FROM erp.tally_stock_item WHERE import_batch_id = p_batch;

  SELECT c.legal_name INTO found FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id
   WHERE c.id = ANY (customers) AND s.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN format('%s has a plant that was added after the import', found); END IF;

  -- Something entered by hand afterwards would be lost with the batch: refuse instead.
  SELECT 'an address or contact was added to one of its records after the import' INTO found
    FROM (SELECT import_batch_id FROM erp.address WHERE id = ANY (addresses)
          UNION ALL SELECT import_batch_id FROM erp.contact WHERE id = ANY (contacts)) x
   WHERE x.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  SELECT 'a GST rate was added to ' || h.code || ' after the import' INTO found
    FROM erp.hsn_rate hr JOIN erp.hsn_code h ON h.id = hr.hsn_id
   WHERE hr.hsn_id = ANY (codes) AND hr.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  SELECT 'a change request is open or recorded for one of its records' INTO found FROM erp.change_request
   WHERE (entity = 'customer' AND entity_id = ANY (customers)) OR (entity = 'customer_site' AND entity_id = ANY (sites))
      OR (entity = 'vendor' AND entity_id = ANY (vendors)) LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  FOR r IN
    SELECT src.relname AS src_table, a.attname AS col, tgt.relname AS tgt_table, format('%I.%I', ns.nspname, src.relname) AS qualified
      FROM pg_constraint c
      JOIN pg_class src ON src.oid = c.conrelid
      JOIN pg_namespace ns ON ns.oid = src.relnamespace
      JOIN pg_class tgt ON tgt.oid = c.confrelid
      JOIN pg_namespace tns ON tns.oid = tgt.relnamespace AND tns.nspname = 'erp'
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f'
       AND tgt.relname IN ('customer', 'customer_site', 'vendor', 'address', 'contact', 'tally_ledger',
                           'hsn_code', 'hsn_rate', 'charge', 'tally_stock_item')
  LOOP
    -- The batch's own parts (plants, addresses, contacts, ledger links, rate lines) are removed with it.
    CONTINUE WHEN (r.src_table, r.col) IN (('customer_site', 'customer_id'), ('address', 'customer_site_id'), ('address', 'vendor_id'),
                                          ('contact', 'customer_site_id'), ('contact', 'vendor_id'),
                                          ('customer_ledger', 'customer_id'), ('customer_ledger', 'customer_site_id'), ('customer_ledger', 'ledger_id'),
                                          ('vendor_ledger', 'vendor_id'), ('vendor_ledger', 'ledger_id'), ('hsn_rate', 'hsn_id'));
    ids := CASE r.tgt_table WHEN 'customer' THEN customers WHEN 'customer_site' THEN sites WHEN 'vendor' THEN vendors
                            WHEN 'address' THEN addresses WHEN 'contact' THEN contacts WHEN 'hsn_code' THEN codes
                            WHEN 'hsn_rate' THEN rates WHEN 'charge' THEN charges WHEN 'tally_stock_item' THEN items ELSE ledgers END;
    CONTINUE WHEN cardinality(ids) = 0;
    EXECUTE format('SELECT 1 FROM %s WHERE %I = ANY ($1) LIMIT 1', r.qualified, r.col) INTO found USING ids;
    IF found IS NOT NULL THEN
      RETURN format('one of its records is already used (%s)', replace(r.src_table, '_', ' '));
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION undo_import_batch(p_batch bigint, p_user bigint, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE
  bt erp.import_batch; why text; n_customers int; n_sites int; n_vendors int; n_codes int; n_charges int; n_ledgers int; n_items int;
BEGIN
  SELECT * INTO bt FROM erp.import_batch WHERE id = p_batch FOR UPDATE;
  IF bt.id IS NULL THEN RAISE EXCEPTION 'No such import' USING ERRCODE = 'restrict_violation'; END IF;
  IF bt.undone_at IS NOT NULL THEN RAISE EXCEPTION 'This import was already undone' USING ERRCODE = 'restrict_violation'; END IF;
  IF NOT erp.user_is_owner(p_user) THEN RAISE EXCEPTION 'Only an Owner can undo an import' USING ERRCODE = 'restrict_violation'; END IF;
  IF erp.actor_id() IS NOT NULL AND erp.actor_id() <> p_user THEN
    RAISE EXCEPTION 'The person undoing must be the one recorded' USING ERRCODE = 'restrict_violation';
  END IF;
  IF btrim(coalesce(p_reason, '')) = '' THEN RAISE EXCEPTION 'Give a reason for undoing the import' USING ERRCODE = 'restrict_violation'; END IF;
  why := erp.import_batch_in_use(p_batch);
  IF why IS NOT NULL THEN
    RAISE EXCEPTION 'This import cannot be undone: %', why USING ERRCODE = 'restrict_violation';
  END IF;

  PERFORM set_config('erp.undo_batch', p_batch::text, true);
  DELETE FROM erp.contact WHERE import_batch_id = p_batch;
  DELETE FROM erp.address WHERE import_batch_id = p_batch;
  DELETE FROM erp.customer_ledger WHERE customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = p_batch)
                                     OR customer_id IN (SELECT id FROM erp.customer WHERE import_batch_id = p_batch);
  DELETE FROM erp.vendor_ledger WHERE vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch);
  DELETE FROM erp.customer_site WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_sites = ROW_COUNT;
  DELETE FROM erp.customer WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_customers = ROW_COUNT;
  DELETE FROM erp.vendor WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_vendors = ROW_COUNT;
  DELETE FROM erp.tally_stock_item WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_items = ROW_COUNT;
  DELETE FROM erp.charge WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_charges = ROW_COUNT;
  DELETE FROM erp.hsn_rate WHERE import_batch_id = p_batch;
  DELETE FROM erp.hsn_code WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_codes = ROW_COUNT;
  DELETE FROM erp.tally_ledger t WHERE t.import_batch_id = p_batch
     AND NOT EXISTS (SELECT 1 FROM erp.customer_ledger cl WHERE cl.ledger_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM erp.vendor_ledger vl WHERE vl.ledger_id = t.id);
  GET DIAGNOSTICS n_ledgers = ROW_COUNT;
  PERFORM set_config('erp.undo_batch', '', true);

  UPDATE erp.import_batch SET undone_by = p_user, undone_at = now(), undo_reason = btrim(p_reason) WHERE id = p_batch;
  RETURN jsonb_build_object('customers', n_customers, 'plants', n_sites, 'vendors', n_vendors, 'codes', n_codes,
                            'charges', n_charges, 'ledgers', n_ledgers, 'stockItems', n_items);
END $$;
REVOKE EXECUTE ON FUNCTION undo_import_batch(bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION undo_import_batch(bigint, bigint, text) TO erp_app;

-- -----------------------------------------------------------------------------
-- 10. The demo lock also looks at the new masters (owner, 13 Oct 2026)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION demo_rows() RETURNS TABLE (kind text, name text) LANGUAGE sql STABLE AS $$
  SELECT 'customer', legal_name FROM erp.customer WHERE upper(legal_name) LIKE 'DEMO %'
  UNION ALL SELECT 'plant', plant_name FROM erp.customer_site WHERE upper(plant_name) LIKE 'DEMO %'
  UNION ALL SELECT 'vendor', legal_name FROM erp.vendor WHERE upper(legal_name) LIKE 'DEMO %'
  UNION ALL SELECT 'product grade', code FROM erp.grade WHERE upper(code) LIKE 'DEMO %' OR upper(coalesce(description, '')) LIKE 'DEMO %'
  UNION ALL SELECT 'HSN/SAC code', code || ' ' || description FROM erp.hsn_code WHERE upper(description) LIKE 'DEMO %'
  UNION ALL SELECT 'charge', name FROM erp.charge WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'Tally ledger', name FROM erp.tally_ledger WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'Tally stock item', name FROM erp.tally_stock_item WHERE upper(name) LIKE 'DEMO %'
$$;
