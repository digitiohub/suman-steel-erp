-- =============================================================================
-- SUMAN STEELS ERP — Phase 2a: customers, vendors, transporters and import
--
-- The tables themselves are in 001_masters.sql. This file adds:
--   1. "Who is acting" helpers, so the database can repeat the server's
--      permission checks as a second line of defence.
--   2. Second-line checks for C07, C08, C09, C11, V08 and T06.
--   3. Import batches (C16, V12): every import is recorded, and an Owner may
--      undo an import while none of its records is used anywhere. Undo is
--      the only removal the system ever allows, and only for that batch.
--   4. Unregistered parties: one per name and state, so re-importing a file
--      never makes duplicates.            [PENDING Q-2a-1 in the pull request]
--   5. The demo-data lock: a list of rows whose name starts with "DEMO ".
--
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

CREATE EXTENSION IF NOT EXISTS pg_trgm;     -- "a similar name shows a warning" (V04)

-- -----------------------------------------------------------------------------
-- 0. Functions find their tables whatever the caller's search_path
-- -----------------------------------------------------------------------------
-- Several functions in 001_masters.sql name tables without "erp." and failed
-- when called by the server, whose connection does not set search_path. Each
-- of our own functions (not the extensions' ones) now carries its own.
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'erp' AND p.prokind = 'f' AND p.proconfig IS NULL
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = erp, public', f.sig);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 1. Who is acting
-- -----------------------------------------------------------------------------
-- The server runs every write inside withActor(), which sets erp.user_id for
-- that transaction. When it is set, the checks below make sure that person is
-- allowed to do what the row change means. A write made outside the server
-- (a migration, the developer in psql) has no actor and is not a person's
-- action; such access is limited by database privileges instead (erp_app).

CREATE FUNCTION actor_id() RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('erp.user_id', true), '')::bigint
$$;

CREATE FUNCTION user_is_owner(p_user bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM erp.user_role ur JOIN erp.role r ON r.id = ur.role_id
                  WHERE ur.user_id = p_user AND r.is_owner)
$$;

CREATE FUNCTION user_may(p_user bigint, p_permission text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM erp.user_role ur JOIN erp.role r ON r.id = ur.role_id
     WHERE ur.user_id = p_user
       AND (r.is_owner OR EXISTS (SELECT 1 FROM erp.role_permission rp
                                   WHERE rp.role_id = r.id AND rp.permission_key = p_permission)))
$$;

-- p_permission is a permission key, or 'owner'.
CREATE FUNCTION require_actor(p_permission text, p_what text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id();
BEGIN
  IF a IS NULL THEN RETURN; END IF;
  IF p_permission = 'owner' THEN
    IF NOT erp.user_is_owner(a) THEN
      RAISE EXCEPTION 'Only an Owner can %', p_what USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF NOT erp.user_may(a, p_permission) THEN
    RAISE EXCEPTION 'You do not have permission to %', p_what USING ERRCODE = 'restrict_violation';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Second-line checks
-- -----------------------------------------------------------------------------

-- C07: making a Blocked or Inactive customer Active again is approved by the
--      Owner or the Accounts head (customer.credit.override: Owners and Accounts
--      head, owner's table of 12 Oct 2026). C08: the Owner releases a credit hold.
CREATE FUNCTION customer_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'active' AND NEW.status = 'active' THEN
    PERFORM erp.require_actor('customer.credit.override', 'make a blocked or inactive customer active again');
  END IF;
  IF OLD.credit_hold AND NOT NEW.credit_hold THEN
    PERFORM erp.require_actor('owner', 'release a credit hold');
  END IF;
  IF NEW.gstin IS DISTINCT FROM OLD.gstin OR NEW.is_unregistered IS DISTINCT FROM OLD.is_unregistered THEN
    RAISE EXCEPTION 'A customer''s GSTIN is not changed: one customer is one GSTIN (C06)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_guard BEFORE UPDATE ON customer FOR EACH ROW EXECUTE FUNCTION customer_guard();

-- C09: only an Owner sets "No limit". C11: credit terms of an existing plant
--      change only when the Owner or the Accounts head applies them.
CREATE FUNCTION customer_site_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.no_limit AND (TG_OP = 'INSERT' OR NOT OLD.no_limit) THEN
    PERFORM erp.require_actor('owner', 'set "No limit"');
    IF erp.actor_id() IS NOT NULL AND NOT erp.user_is_owner(NEW.no_limit_approved_by) THEN
      RAISE EXCEPTION '"No limit" must be approved by an Owner' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.credit_basis, NEW.credit_days, NEW.credit_limit, NEW.no_limit)
                          IS DISTINCT FROM (OLD.credit_basis, OLD.credit_days, OLD.credit_limit, OLD.no_limit) THEN
    PERFORM erp.require_actor('customer.credit.override', 'change credit terms');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_site_guard BEFORE INSERT OR UPDATE ON customer_site FOR EACH ROW EXECUTE FUNCTION customer_site_guard();

-- C07, C11: a customer change request is decided by an approver, who is the
-- person recorded as deciding (the table already refuses the requester).
CREATE FUNCTION change_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') AND NEW.entity IN ('customer', 'customer_site') THEN
    PERFORM erp.require_actor('customer.credit.override', 'approve or reject this change');
    IF erp.actor_id() IS NOT NULL AND NEW.decided_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person deciding must be the one recorded as deciding' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF OLD.status <> 'pending' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'This change request was already decided' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER change_request_guard BEFORE UPDATE ON change_request FOR EACH ROW EXECUTE FUNCTION change_request_guard();

-- V08: an account's number, IFSC and name never change (a changed account is a
-- new account, pending again); it is approved by someone with
-- vendor.bank.approve. A retired account keeps who retired it and why.
ALTER TABLE vendor_bank_account
  ADD COLUMN retired_by     bigint REFERENCES app_user,
  ADD COLUMN retired_at     timestamptz,
  ADD COLUMN retire_reason  text,
  ADD CONSTRAINT bank_retired CHECK ((status = 'retired') = (retired_at IS NOT NULL)
                                     AND (retired_at IS NULL OR (retired_by IS NOT NULL AND btrim(coalesce(retire_reason, '')) <> '')));

CREATE FUNCTION vendor_bank_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' AND erp.actor_id() IS NOT NULL THEN
      RAISE EXCEPTION 'A new bank account always starts as pending approval' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.vendor_id, NEW.account_number, NEW.ifsc, NEW.account_name) IS DISTINCT FROM (OLD.vendor_id, OLD.account_number, OLD.ifsc, OLD.account_name) THEN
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
  RETURN NEW;
END $$;
CREATE TRIGGER vendor_bank_guard BEFORE INSERT OR UPDATE ON vendor_bank_account FOR EACH ROW EXECUTE FUNCTION vendor_bank_guard();

-- T06: only an Owner finalizes a freight contract or reopens it.
CREATE FUNCTION freight_contract_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.status = 'finalized') OR (TG_OP = 'UPDATE' AND NEW.status IS DISTINCT FROM OLD.status) THEN
    PERFORM erp.require_actor('owner', 'finalize or reopen a freight contract');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freight_contract_guard BEFORE INSERT OR UPDATE ON freight_contract FOR EACH ROW EXECUTE FUNCTION freight_contract_guard();

ALTER TABLE freight_contract ADD COLUMN created_by bigint REFERENCES app_user;

-- -----------------------------------------------------------------------------
-- 3. Unregistered parties: one per name and state     [PENDING Q-2a-1]
-- -----------------------------------------------------------------------------
-- Without a GSTIN there is nothing else to tell two records apart, and a
-- re-uploaded import file must report "already exists", not add it again.
CREATE UNIQUE INDEX customer_unregistered_name_uq ON customer (lower(btrim(legal_name)), state_code) WHERE gstin IS NULL;
CREATE UNIQUE INDEX vendor_unregistered_name_uq   ON vendor   (lower(btrim(legal_name)), state_code) WHERE gstin IS NULL;

-- Search and lookups on the list screens.
CREATE INDEX address_site_ix    ON address (customer_site_id) WHERE customer_site_id IS NOT NULL;
CREATE INDEX address_vendor_ix  ON address (vendor_id) WHERE vendor_id IS NOT NULL;
CREATE INDEX contact_site_ix    ON contact (customer_site_id) WHERE customer_site_id IS NOT NULL;
CREATE INDEX contact_vendor_ix  ON contact (vendor_id) WHERE vendor_id IS NOT NULL;
CREATE INDEX vendor_name_trgm_ix ON vendor USING gin (lower(legal_name) gin_trgm_ops);
CREATE INDEX bank_vendor_ix     ON vendor_bank_account (vendor_id);

-- -----------------------------------------------------------------------------
-- 4. Import batches (C16, V12)
-- -----------------------------------------------------------------------------

CREATE TABLE import_batch (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind             text NOT NULL CHECK (kind IN ('customer', 'vendor')),
  source           text NOT NULL CHECK (source IN ('excel', 'tally_excel', 'tally_xml')),
  file_name        text NOT NULL CHECK (btrim(file_name) <> '' AND length(file_name) <= 255),
  rows_in_file     integer NOT NULL CHECK (rows_in_file >= 0),
  imported         integer NOT NULL CHECK (imported >= 0),
  already_existed  integer NOT NULL CHECK (already_existed >= 0),
  problems         integer NOT NULL CHECK (problems >= 0),
  created_by       bigint NOT NULL REFERENCES app_user,
  created_at       timestamptz NOT NULL DEFAULT now(),
  undone_by        bigint REFERENCES app_user,
  undone_at        timestamptz,
  undo_reason      text,
  CONSTRAINT import_batch_undone CHECK ((undone_by IS NULL) = (undone_at IS NULL)
                                        AND (undone_at IS NULL OR btrim(coalesce(undo_reason, '')) <> ''))
);
CREATE TRIGGER import_batch_no_delete BEFORE DELETE ON import_batch FOR EACH ROW EXECUTE FUNCTION forbid_delete();

ALTER TABLE customer      ADD COLUMN import_batch_id bigint REFERENCES import_batch;
ALTER TABLE customer_site ADD COLUMN import_batch_id bigint REFERENCES import_batch;
ALTER TABLE vendor        ADD COLUMN import_batch_id bigint REFERENCES import_batch;
ALTER TABLE tally_ledger  ADD COLUMN import_batch_id bigint REFERENCES import_batch;
ALTER TABLE address       ADD COLUMN import_batch_id bigint REFERENCES import_batch;
ALTER TABLE contact       ADD COLUMN import_batch_id bigint REFERENCES import_batch;
CREATE INDEX customer_batch_ix ON customer (import_batch_id) WHERE import_batch_id IS NOT NULL;
CREATE INDEX site_batch_ix     ON customer_site (import_batch_id) WHERE import_batch_id IS NOT NULL;
CREATE INDEX vendor_batch_ix   ON vendor (import_batch_id) WHERE import_batch_id IS NOT NULL;

-- Does a row belong to the import batch being undone?
CREATE FUNCTION row_in_import_batch(tbl text, r jsonb, b bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN tbl IN ('customer', 'customer_site', 'vendor', 'tally_ledger', 'address', 'contact') THEN (r->>'import_batch_id')::bigint IS NOT DISTINCT FROM b
    ELSE false
  END
$$;

-- Masters are never deleted, only deactivated (C15) — with one exception:
-- the rows of an import batch an Owner is undoing (erp.undo_import_batch).
CREATE OR REPLACE FUNCTION forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b bigint := nullif(current_setting('erp.undo_batch', true), '')::bigint;
BEGIN
  IF b IS NOT NULL AND erp.row_in_import_batch(TG_TABLE_NAME, to_jsonb(OLD), b) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% records are never deleted — deactivate with a reason instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

-- Why a batch cannot be undone, or NULL when it can. Any foreign key from any
-- other table (every future document: quotation, order, challan, invoice …)
-- to one of the batch's records counts as "used" — found from the catalogue,
-- so a new document table is covered without changing this function.
CREATE FUNCTION import_batch_in_use(p_batch bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  customers bigint[]; sites bigint[]; vendors bigint[]; addresses bigint[]; contacts bigint[]; ledgers bigint[];
  ids bigint[]; found text; r record;
BEGIN
  SELECT coalesce(array_agg(id), '{}') INTO customers FROM erp.customer WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO sites     FROM erp.customer_site WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO vendors   FROM erp.vendor WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO ledgers   FROM erp.tally_ledger WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO addresses FROM erp.address WHERE customer_site_id = ANY (sites) OR vendor_id = ANY (vendors);
  SELECT coalesce(array_agg(id), '{}') INTO contacts  FROM erp.contact WHERE customer_site_id = ANY (sites) OR vendor_id = ANY (vendors);

  SELECT c.legal_name INTO found FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id
   WHERE c.id = ANY (customers) AND s.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN format('%s has a plant that was added after the import', found); END IF;

  -- Something entered by hand afterwards would be lost with the batch: refuse instead.
  SELECT 'an address or contact was added to one of its records after the import' INTO found
    FROM (SELECT import_batch_id FROM erp.address WHERE id = ANY (addresses)
          UNION ALL SELECT import_batch_id FROM erp.contact WHERE id = ANY (contacts)) x
   WHERE x.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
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
       AND tgt.relname IN ('customer', 'customer_site', 'vendor', 'address', 'contact', 'tally_ledger')
  LOOP
    -- The batch's own parts (plants, addresses, contacts, ledger links) are removed with it.
    CONTINUE WHEN (r.src_table, r.col) IN (('customer_site', 'customer_id'), ('address', 'customer_site_id'), ('address', 'vendor_id'),
                                          ('contact', 'customer_site_id'), ('contact', 'vendor_id'),
                                          ('customer_ledger', 'customer_id'), ('customer_ledger', 'customer_site_id'), ('customer_ledger', 'ledger_id'),
                                          ('vendor_ledger', 'vendor_id'), ('vendor_ledger', 'ledger_id'));
    ids := CASE r.tgt_table WHEN 'customer' THEN customers WHEN 'customer_site' THEN sites WHEN 'vendor' THEN vendors
                            WHEN 'address' THEN addresses WHEN 'contact' THEN contacts ELSE ledgers END;
    CONTINUE WHEN cardinality(ids) = 0;
    EXECUTE format('SELECT 1 FROM %s WHERE %I = ANY ($1) LIMIT 1', r.qualified, r.col) INTO found USING ids;
    IF found IS NOT NULL THEN
      RETURN format('one of its records is already used (%s)', replace(r.src_table, '_', ' '));
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- Undo an import: Owner only, with a reason, only while nothing is used.
-- Removes exactly the batch's rows (and their addresses, contacts and ledger
-- links); every removal is in the activity log, and so is the undo itself.
CREATE FUNCTION undo_import_batch(p_batch bigint, p_user bigint, p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = erp, public AS $$
DECLARE
  bt erp.import_batch; why text; n_customers int; n_sites int; n_vendors int;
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
  DELETE FROM erp.tally_ledger t WHERE t.import_batch_id = p_batch
     AND NOT EXISTS (SELECT 1 FROM erp.customer_ledger cl WHERE cl.ledger_id = t.id)
     AND NOT EXISTS (SELECT 1 FROM erp.vendor_ledger vl WHERE vl.ledger_id = t.id);
  PERFORM set_config('erp.undo_batch', '', true);

  UPDATE erp.import_batch SET undone_by = p_user, undone_at = now(), undo_reason = btrim(p_reason) WHERE id = p_batch;
  RETURN jsonb_build_object('customers', n_customers, 'plants', n_sites, 'vendors', n_vendors);
END $$;
REVOKE EXECUTE ON FUNCTION undo_import_batch(bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION undo_import_batch(bigint, bigint, text) TO erp_app;

-- -----------------------------------------------------------------------------
-- 5. Demo data lock (owner, 13 Oct 2026)
-- -----------------------------------------------------------------------------
-- Real servers never hold demo rows. With ERP_ENV=test or live the server
-- refuses to start while this returns anything, and alerts the Owners.
-- Products have no name of their own (grade + shape + size), so the grade's
-- code and description are checked.
CREATE FUNCTION demo_rows() RETURNS TABLE (kind text, name text) LANGUAGE sql STABLE AS $$
  SELECT 'customer', legal_name FROM erp.customer WHERE upper(legal_name) LIKE 'DEMO %'
  UNION ALL SELECT 'plant', plant_name FROM erp.customer_site WHERE upper(plant_name) LIKE 'DEMO %'
  UNION ALL SELECT 'vendor', legal_name FROM erp.vendor WHERE upper(legal_name) LIKE 'DEMO %'
  UNION ALL SELECT 'product grade', code FROM erp.grade WHERE upper(code) LIKE 'DEMO %' OR upper(coalesce(description, '')) LIKE 'DEMO %'
$$;

-- -----------------------------------------------------------------------------
-- 6. Privileges and the activity log
-- -----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON import_batch TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE import_batch_id_seq TO erp_app;
SELECT enable_audit('import_batch');
