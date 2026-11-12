-- =============================================================================
-- SUMAN STEELS ERP — step 2r1, owner's instruction of 13 Nov 2026 on the Codex review (V08)
-- An account waiting for an Owner's approval — new or a replacement — is never the "Default account for payments".
--   * The guard refuses a pending default on INSERT and on UPDATE (016 refused it only for a replacement on INSERT).
--   * The default moves only through an Owner's approval: an approved replacement takes the default of the account
--     it replaces (as in 016); an approved new account becomes the default when the vendor has none in use.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- The only pending accounts marked default are the ones 016's own backfill (or the step 2r1 form) marked because the
-- vendor had no approved account. They lose the mark here and get it back the moment an Owner approves them (the
-- trigger below), so a payment never goes elsewhere than before: no payment could use a pending account anyway.
-- Each one is listed, never changed silently.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT b.id, v.code, right(b.account_number, 4) AS ending FROM vendor_bank_account b JOIN vendor v ON v.id = b.vendor_id
            WHERE b.is_default AND b.status = 'pending' ORDER BY b.id LOOP
    RAISE NOTICE 'Bank account id % of vendor % (ending %) waits for approval: it becomes the default when an Owner approves it', r.id, r.code, r.ending;
  END LOOP;
END $$;
UPDATE vendor_bank_account SET is_default = false WHERE is_default AND status = 'pending';

CREATE OR REPLACE FUNCTION vendor_bank_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE r erp.vendor_bank_account;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' AND erp.actor_id() IS NOT NULL THEN
      RAISE EXCEPTION 'A new bank account always starts as pending approval' USING ERRCODE = 'restrict_violation';
    END IF;
    -- Owner, 13 Nov 2026: an account waiting for approval is never the default (new or replacement).
    IF NEW.is_default AND NEW.status = 'pending' THEN
      RAISE EXCEPTION 'An account waiting for an Owner''s approval cannot be the default for payments; it can become the default after approval (V08)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.replaces_id IS NOT NULL THEN
      SELECT * INTO r FROM erp.vendor_bank_account WHERE id = NEW.replaces_id;
      IF r.vendor_id IS DISTINCT FROM NEW.vendor_id OR r.status <> 'approved' THEN
        RAISE EXCEPTION 'A new account replaces only an approved account of the same vendor (V08)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.is_default THEN
        RAISE EXCEPTION 'A replacement account becomes the default when it is approved (V08)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.vendor_id, NEW.account_number, NEW.ifsc, NEW.account_name, NEW.bank_name, NEW.branch, NEW.replaces_id, NEW.import_batch_id)
     IS DISTINCT FROM (OLD.vendor_id, OLD.account_number, OLD.ifsc, OLD.account_name, OLD.bank_name, OLD.branch, OLD.replaces_id, OLD.import_batch_id) THEN
    RAISE EXCEPTION 'A bank account is never edited: add the new account, which waits for approval' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') THEN
    PERFORM erp.require_actor('vendor.bank.approve', 'approve or reject a bank account');
  END IF;
  IF OLD.status IN ('rejected', 'retired') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'A rejected or retired bank account cannot be used again: add it as a new account' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'retired' AND OLD.status <> 'approved' AND OLD.status <> 'retired' THEN
    RAISE EXCEPTION 'Only an approved account is retired; a pending one is rejected' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.is_default AND NOT OLD.is_default THEN
    PERFORM erp.require_actor('vendor.edit', 'choose the default bank account');
    -- Owner, 13 Nov 2026 (Codex review): never on UPDATE either; the default moves to an account only once it is approved.
    IF NEW.status = 'pending' THEN
      RAISE EXCEPTION 'An account waiting for an Owner''s approval cannot be the default for payments; it can become the default after approval (V08)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status NOT IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'A rejected or retired account cannot be the default' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- An account that is rejected or retired stops being the default.
  IF NEW.status IN ('rejected', 'retired') THEN NEW.is_default := false; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION bank_replacement_approved() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE was_default boolean;
BEGIN
  IF NOT (OLD.status = 'pending' AND NEW.status = 'approved') THEN RETURN NULL; END IF;
  -- Owner, 13 Nov 2026: a newly approved account becomes the default when the vendor has none in use.
  IF NEW.replaces_id IS NULL THEN
    IF NOT EXISTS (SELECT 1 FROM erp.vendor_bank_account WHERE vendor_id = NEW.vendor_id AND is_default AND status IN ('pending', 'approved') AND id <> NEW.id) THEN
      UPDATE erp.vendor_bank_account SET is_default = true WHERE id = NEW.id;
    END IF;
    RETURN NULL;
  END IF;
  SELECT is_default INTO was_default FROM erp.vendor_bank_account WHERE id = NEW.replaces_id;
  UPDATE erp.vendor_bank_account
     SET status = 'retired', is_default = false, retired_by = NEW.decided_by, retired_at = NEW.decided_at,
         retire_reason = 'Replaced by the account ending ' || right(NEW.account_number, 4) || ', approved'
   WHERE id = NEW.replaces_id AND status = 'approved';
  IF was_default THEN
    UPDATE erp.vendor_bank_account SET is_default = true WHERE id = NEW.id;
  END IF;
  RETURN NULL;
END $$;
