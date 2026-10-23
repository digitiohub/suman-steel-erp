-- =============================================================================
-- SUMAN STEELS ERP — Phase 2a: the owner's answers and changes of 24 Oct 2026
--
--   1. Vendor bank accounts are approved only by an Owner (the Accounts head
--      no longer holds vendor.bank.approve). An Owner who entered an account
--      needs another Owner: the table already refuses the same person.
--   2. New permission master.approve (Owners, Accounts head): make a blocked
--      or inactive vendor active again (V06, now like customers), and correct
--      a GSTIN typed wrongly before the party is used (2A-REPL).
--   3. The Accounts head may release a credit hold again (C08,
--      customer.credit.override, as in the permission table).
--   4. Unregistered parties: the same party only when name + state + city
--      (or PIN) match — checked by the server, so the name + state index of
--      005 goes. A similar name is a warning (C06/V04 style).
--   5. "Replaced by": a party whose GSTIN or name changed points to its new
--      record and becomes inactive. Inactive and blocked parties are never
--      offered for a new document; old documents keep working (2A-REPL).
--
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1–2. Permissions (docs/security/role_permissions.md, owner 24 Oct 2026)
-- -----------------------------------------------------------------------------
DELETE FROM role_permission
 WHERE permission_key = 'vendor.bank.approve' AND role_id = (SELECT id FROM role WHERE key = 'accounts_head');

UPDATE permission SET sort_order = sort_order + 1 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'master.import');
INSERT INTO permission (key, description, "group", sort_order)
SELECT 'master.approve', 'Approve making a blocked or inactive vendor active again; correct a GSTIN typed wrongly before the party is used',
       'Masters', sort_order + 1
  FROM permission WHERE key = 'master.import';
INSERT INTO role_permission (role_id, permission_key)
SELECT id, 'master.approve' FROM role WHERE key IN ('owner', 'accounts_head');

-- -----------------------------------------------------------------------------
-- 4. Names compared without case, spaces, punctuation, Pvt / Ltd / LLP / M/s
-- -----------------------------------------------------------------------------
CREATE FUNCTION name_key(n text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = erp, public AS $$
  SELECT regexp_replace(
           regexp_replace(replace(lower(coalesce(n, '')), 'm/s', ' '), '\m(pvt|private|ltd|limited|llp)\M', ' ', 'g'),
           '[^a-z0-9]', '', 'g')
$$;
CREATE INDEX customer_name_key_ix ON customer (name_key(legal_name));
CREATE INDEX vendor_name_key_ix   ON vendor (name_key(legal_name));
CREATE INDEX customer_name_trgm_ix ON customer USING gin (name_key(legal_name) gin_trgm_ops);

DROP INDEX customer_unregistered_name_uq;
DROP INDEX vendor_unregistered_name_uq;

-- -----------------------------------------------------------------------------
-- 5. Replaced by (2A-REPL)
-- -----------------------------------------------------------------------------
ALTER TABLE customer ADD COLUMN replaced_by_id bigint REFERENCES customer,
  ADD CONSTRAINT customer_replaced_inactive CHECK (replaced_by_id IS NULL OR (replaced_by_id <> id AND status <> 'active'));
ALTER TABLE vendor ADD COLUMN replaced_by_id bigint REFERENCES vendor,
  ADD CONSTRAINT vendor_replaced_inactive CHECK (replaced_by_id IS NULL OR (replaced_by_id <> id AND status <> 'active'));
CREATE INDEX customer_replaced_ix ON customer (replaced_by_id) WHERE replaced_by_id IS NOT NULL;
CREATE INDEX vendor_replaced_ix   ON vendor (replaced_by_id) WHERE replaced_by_id IS NOT NULL;

-- Is a party used on any document? Any foreign key into the party (or its
-- plants, addresses, contacts, bank accounts) from a table that is not part
-- of the masters counts — found from the catalogue, so every document table of
-- Phases 3–5 is covered without changing this function. NULL = not used.
CREATE FUNCTION party_in_use(p_kind text, p_id bigint) RETURNS text LANGUAGE plpgsql STABLE SET search_path = erp, public AS $$
DECLARE
  parties bigint[] := ARRAY[p_id]; sites bigint[]; addresses bigint[]; contacts bigint[]; banks bigint[];
  ids bigint[]; found int; r record;
BEGIN
  IF p_kind = 'customer' THEN
    SELECT coalesce(array_agg(id), '{}') INTO sites FROM erp.customer_site WHERE customer_id = p_id;
    SELECT coalesce(array_agg(id), '{}') INTO addresses FROM erp.address WHERE customer_site_id = ANY (sites);
    SELECT coalesce(array_agg(id), '{}') INTO contacts FROM erp.contact WHERE customer_site_id = ANY (sites);
    banks := '{}';
  ELSE
    sites := '{}';
    SELECT coalesce(array_agg(id), '{}') INTO addresses FROM erp.address WHERE vendor_id = p_id;
    SELECT coalesce(array_agg(id), '{}') INTO contacts FROM erp.contact WHERE vendor_id = p_id;
    SELECT coalesce(array_agg(id), '{}') INTO banks FROM erp.vendor_bank_account WHERE vendor_id = p_id;
  END IF;
  FOR r IN
    SELECT src.relname AS src_table, a.attname AS col, tgt.relname AS tgt_table, format('%I.%I', ns.nspname, src.relname) AS qualified
      FROM pg_constraint c
      JOIN pg_class src ON src.oid = c.conrelid
      JOIN pg_namespace ns ON ns.oid = src.relnamespace
      JOIN pg_class tgt ON tgt.oid = c.confrelid
      JOIN pg_namespace tns ON tns.oid = tgt.relnamespace AND tns.nspname = 'erp'
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f'
       AND tgt.relname = ANY (CASE WHEN p_kind = 'customer' THEN ARRAY['customer', 'customer_site', 'address', 'contact']
                                   ELSE ARRAY['vendor', 'address', 'contact', 'vendor_bank_account'] END)
       AND src.relname NOT IN ('customer', 'customer_site', 'address', 'contact', 'customer_ledger', 'vendor', 'vendor_ledger',
                               'vendor_bank_account', 'freight_contract', 'tally_ledger')
  LOOP
    ids := CASE r.tgt_table WHEN 'customer' THEN parties WHEN 'vendor' THEN parties WHEN 'customer_site' THEN sites
                            WHEN 'address' THEN addresses WHEN 'contact' THEN contacts ELSE banks END;
    CONTINUE WHEN cardinality(ids) = 0;
    EXECUTE format('SELECT 1 FROM %s WHERE %I = ANY ($1) LIMIT 1', r.qualified, r.col) INTO found USING ids;
    IF found IS NOT NULL THEN
      RETURN format('it is already used on a document (%s)', replace(r.src_table, '_', ' '));
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- The one test every new document (quotation, order, challan, invoice, PO, GRN,
-- bill …) makes in Phases 3–5: only an active party, never one replaced.
-- Receipts, payments and notes against OLD documents do not ask this.
CREATE FUNCTION party_usable_for_new_document(p_kind text, p_id bigint) RETURNS boolean LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT CASE p_kind
    WHEN 'customer' THEN EXISTS (SELECT 1 FROM erp.customer WHERE id = p_id AND status = 'active' AND replaced_by_id IS NULL)
    WHEN 'vendor'   THEN EXISTS (SELECT 1 FROM erp.vendor   WHERE id = p_id AND status = 'active' AND replaced_by_id IS NULL)
    ELSE false END
$$;

-- -----------------------------------------------------------------------------
-- Guards (replacing those of 005; the triggers stay)
-- -----------------------------------------------------------------------------

-- A GSTIN never changes (C06, V04) — except to correct a typing mistake, by
-- someone with master.approve, before the party is used on any document. The
-- server marks that one update with erp.gstin_correction = '<kind>:<id>'.
CREATE FUNCTION gstin_change_allowed(p_kind text, p_old_id bigint, old_unreg boolean, new_unreg boolean) RETURNS void LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE why text;
BEGIN
  IF old_unreg IS DISTINCT FROM new_unreg OR current_setting('erp.gstin_correction', true) IS DISTINCT FROM p_kind || ':' || p_old_id THEN
    RAISE EXCEPTION 'A GSTIN is not changed: one party is one GSTIN. A typing mistake is corrected with "Correct GSTIN" before first use; otherwise add the new party and mark the old one "Replaced by"'
      USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.require_actor('master.approve', 'correct a GSTIN');
  why := erp.party_in_use(p_kind, p_old_id);
  IF why IS NOT NULL THEN
    RAISE EXCEPTION 'The GSTIN cannot be corrected: %. Add the new party and mark this one "Replaced by"', why USING ERRCODE = 'restrict_violation';
  END IF;
END $$;

CREATE FUNCTION replaced_by_check(p_kind text, old_ref bigint, new_ref bigint, self bigint) RETURNS void LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF old_ref IS NOT NULL AND new_ref IS DISTINCT FROM old_ref THEN
    RAISE EXCEPTION 'The "Replaced by" link is set once and never changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF old_ref IS NULL AND new_ref IS NOT NULL THEN
    IF NOT erp.party_usable_for_new_document(p_kind, new_ref) THEN
      RAISE EXCEPTION 'The replacement must be an active % that is not itself replaced', p_kind USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION customer_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF OLD.status <> 'active' AND NEW.status = 'active' THEN
    IF NEW.replaced_by_id IS NOT NULL THEN
      RAISE EXCEPTION 'This customer was replaced by another one and stays inactive' USING ERRCODE = 'restrict_violation';
    END IF;
    PERFORM erp.require_actor('customer.credit.override', 'make a blocked or inactive customer active again');
  END IF;
  IF OLD.credit_hold AND NOT NEW.credit_hold THEN
    PERFORM erp.require_actor('customer.credit.override', 'release a credit hold');   -- C08, owner 24 Oct 2026
  END IF;
  IF NEW.gstin IS DISTINCT FROM OLD.gstin OR NEW.is_unregistered IS DISTINCT FROM OLD.is_unregistered THEN
    PERFORM erp.gstin_change_allowed('customer', OLD.id, OLD.is_unregistered, NEW.is_unregistered);
  END IF;
  PERFORM erp.replaced_by_check('customer', OLD.replaced_by_id, NEW.replaced_by_id, OLD.id);
  RETURN NEW;
END $$;

-- V06 (owner 24 Oct 2026): like customers, making a vendor active again is
-- approved by an Owner or the Accounts head.
CREATE FUNCTION vendor_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF OLD.status <> 'active' AND NEW.status = 'active' THEN
    IF NEW.replaced_by_id IS NOT NULL THEN
      RAISE EXCEPTION 'This vendor was replaced by another one and stays inactive' USING ERRCODE = 'restrict_violation';
    END IF;
    PERFORM erp.require_actor('master.approve', 'make a blocked or inactive vendor active again');
  END IF;
  IF NEW.gstin IS DISTINCT FROM OLD.gstin OR NEW.is_unregistered IS DISTINCT FROM OLD.is_unregistered THEN
    PERFORM erp.gstin_change_allowed('vendor', OLD.id, OLD.is_unregistered, NEW.is_unregistered);
  END IF;
  PERFORM erp.replaced_by_check('vendor', OLD.replaced_by_id, NEW.replaced_by_id, OLD.id);
  RETURN NEW;
END $$;
CREATE TRIGGER vendor_guard BEFORE UPDATE ON vendor FOR EACH ROW EXECUTE FUNCTION vendor_guard();

CREATE OR REPLACE FUNCTION change_request_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') THEN
    IF NEW.entity IN ('customer', 'customer_site') THEN
      PERFORM erp.require_actor('customer.credit.override', 'approve or reject this change');
    ELSIF NEW.entity = 'vendor' THEN
      PERFORM erp.require_actor('master.approve', 'approve or reject this change');
    END IF;
    IF erp.actor_id() IS NOT NULL AND NEW.decided_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The person deciding must be the one recorded as deciding' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF OLD.status <> 'pending' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'This change request was already decided' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
