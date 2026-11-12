-- =============================================================================
-- SUMAN STEELS ERP — Step 2r1: owner review changes, batch 1 (12 Nov 2026)
--
-- 1. Contact purposes (customers, C13): each customer contact may be the one
--    for "Invoice & DC" and/or for "Outstanding & Ledger". Stored now; sending
--    documents to them is a later phase. A vendor's contacts have neither
--    (the owner is asked whether vendors should get similar ticks).
-- 2. Vendor bank accounts (V08) entered on the vendor form: one account is the
--    default; changing an approved account's number or IFSC adds a NEW account
--    that replaces it once an Owner approves it (never a silent edit). The
--    approval rule is unchanged: pending until an Owner (vendor.bank.approve,
--    another Owner if an Owner entered it) approves; only an approved account
--    can be used for a payment (erp.bank_account_usable_for_payment).
-- 3. The vendor import may bring bank accounts: always pending, part of the
--    import batch, removed by Undo while they still wait for approval.
--
-- The checks that already exist are kept: an account's number, IFSC, name,
-- bank and branch never change (vendor_bank_guard); a new account always
-- starts pending; the person who entered it never approves it.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Contact purposes (C13; owner's review, step 2r1)
-- -----------------------------------------------------------------------------
ALTER TABLE contact
  ADD COLUMN for_invoice_dc  boolean NOT NULL DEFAULT false,   -- invoices and delivery challans go to this person
  ADD COLUMN for_outstanding boolean NOT NULL DEFAULT false,   -- outstanding reminders and the ledger go to this person
  ADD CONSTRAINT contact_purposes_customer_only CHECK (vendor_id IS NULL OR NOT (for_invoice_dc OR for_outstanding));

-- -----------------------------------------------------------------------------
-- 2. Vendor bank accounts: the default, and a new account that replaces an approved one (V08)
-- -----------------------------------------------------------------------------
ALTER TABLE vendor_bank_account
  ADD COLUMN is_default      boolean NOT NULL DEFAULT false,
  ADD COLUMN replaces_id     bigint REFERENCES vendor_bank_account,
  ADD COLUMN import_batch_id bigint REFERENCES import_batch,
  ADD CONSTRAINT bank_replaces_other CHECK (replaces_id IS NULL OR replaces_id <> id);

-- Upgrade: each vendor's oldest approved account (else its oldest pending one) becomes its default, so a vendor
-- that already had accounts keeps paying to the one it had first. Rejected and retired accounts never are.
UPDATE vendor_bank_account b SET is_default = true
 WHERE b.id = (SELECT x.id FROM vendor_bank_account x WHERE x.vendor_id = b.vendor_id AND x.status IN ('approved', 'pending')
                ORDER BY x.status = 'approved' DESC, x.id LIMIT 1);

-- One default per vendor among the accounts in use (pending or approved).
CREATE UNIQUE INDEX vendor_bank_default_uq ON vendor_bank_account (vendor_id) WHERE is_default AND status IN ('pending', 'approved');
-- An approved account is replaced by one new account at a time.
CREATE UNIQUE INDEX vendor_bank_replacement_uq ON vendor_bank_account (replaces_id) WHERE replaces_id IS NOT NULL AND status = 'pending';
CREATE INDEX vendor_bank_batch_ix ON vendor_bank_account (import_batch_id) WHERE import_batch_id IS NOT NULL;

-- V08, as in 010, plus: what an account replaces never changes; it replaces only an approved account of the same
-- vendor, and the new account is never the default until it is approved; a rejected or retired account is not the
-- default; an imported account is pending.
CREATE OR REPLACE FUNCTION vendor_bank_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE r erp.vendor_bank_account;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' AND erp.actor_id() IS NOT NULL THEN
      RAISE EXCEPTION 'A new bank account always starts as pending approval' USING ERRCODE = 'restrict_violation';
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
    IF NEW.status NOT IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'A rejected or retired account cannot be the default' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- An account that is rejected or retired stops being the default.
  IF NEW.status IN ('rejected', 'retired') THEN NEW.is_default := false; END IF;
  RETURN NEW;
END $$;

-- When a replacement is approved, the account it replaces is retired (with who and why) and, if it was the
-- default, the replacement becomes the default. One step, in the approval's own transaction.
CREATE FUNCTION bank_replacement_approved() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE was_default boolean;
BEGIN
  IF NEW.replaces_id IS NULL OR NOT (OLD.status = 'pending' AND NEW.status = 'approved') THEN RETURN NULL; END IF;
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
CREATE TRIGGER bank_replacement_approved AFTER UPDATE OF status ON vendor_bank_account
  FOR EACH ROW EXECUTE FUNCTION bank_replacement_approved();

-- V08: only an approved account can be used for a payment (the payments of Phase 4 ask this, and the database
-- will refuse a payment to any other account then).
CREATE FUNCTION bank_account_usable_for_payment(p_account bigint) RETURNS boolean LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT EXISTS (SELECT 1 FROM erp.vendor_bank_account WHERE id = p_account AND status = 'approved')
$$;

-- -----------------------------------------------------------------------------
-- 3. Import batches: bank accounts come with the vendor and go with Undo (C16)
-- -----------------------------------------------------------------------------
-- The import functions of 014, each with the bank accounts added (marked "step 2r1").
CREATE OR REPLACE FUNCTION row_in_import_batch(tbl text, r jsonb, b bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE
    WHEN tbl IN ('customer', 'customer_site', 'vendor', 'tally_ledger', 'address', 'contact',
                 'hsn_code', 'hsn_rate', 'charge', 'tally_stock_item', 'grade', 'product', 'vendor_bank_account') THEN (r->>'import_batch_id')::bigint IS NOT DISTINCT FROM b
    ELSE false
  END
$$;

CREATE OR REPLACE FUNCTION import_batch_in_use(p_batch bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  customers bigint[]; sites bigint[]; vendors bigint[]; addresses bigint[]; contacts bigint[]; ledgers bigint[];
  codes bigint[]; rates bigint[]; charges bigint[]; items bigint[]; grades bigint[]; products bigint[];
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
  SELECT coalesce(array_agg(id), '{}') INTO grades    FROM erp.grade WHERE import_batch_id = p_batch;
  SELECT coalesce(array_agg(id), '{}') INTO products  FROM erp.product WHERE import_batch_id = p_batch;

  SELECT c.legal_name INTO found FROM erp.customer c JOIN erp.customer_site s ON s.customer_id = c.id
   WHERE c.id = ANY (customers) AND s.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN format('%s has a plant that was added after the import', found); END IF;

  SELECT 'an address or contact was added to one of its records after the import' INTO found
    FROM (SELECT import_batch_id FROM erp.address WHERE id = ANY (addresses)
          UNION ALL SELECT import_batch_id FROM erp.contact WHERE id = ANY (contacts)) x
   WHERE x.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  SELECT 'a GST rate was added to ' || h.code || ' after the import' INTO found
    FROM erp.hsn_rate hr JOIN erp.hsn_code h ON h.id = hr.hsn_id
   WHERE hr.hsn_id = ANY (codes) AND hr.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  SELECT 'a spelling was added to ' || g.code || ' after the import' INTO found
    FROM erp.grade_alias ga JOIN erp.grade g ON g.id = ga.grade_id
   WHERE ga.grade_id = ANY (grades) AND ga.import_batch_id IS DISTINCT FROM p_batch LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  -- Step 2r1: bank accounts imported with a vendor are removed with it while they wait for approval. One added
  -- after the import, decided (approved or rejected) or given a cheque copy makes the import used.
  SELECT CASE WHEN b.import_batch_id IS DISTINCT FROM p_batch THEN 'a bank account was added to ' || v.legal_name || ' after the import'
              WHEN b.status <> 'pending' THEN 'a bank account of ' || v.legal_name || ' was already ' || b.status
              ELSE 'a cheque copy was attached to a bank account of ' || v.legal_name END INTO found
    FROM erp.vendor_bank_account b JOIN erp.vendor v ON v.id = b.vendor_id
   WHERE b.vendor_id = ANY (vendors)
     AND (b.import_batch_id IS DISTINCT FROM p_batch OR b.status <> 'pending'
          OR EXISTS (SELECT 1 FROM erp.vendor_bank_document d WHERE d.bank_account_id = b.id)) LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;

  SELECT 'a change request is open or recorded for one of its records' INTO found FROM erp.change_request
   WHERE (entity = 'customer' AND entity_id = ANY (customers)) OR (entity = 'customer_site' AND entity_id = ANY (sites))
      OR (entity = 'vendor' AND entity_id = ANY (vendors)) OR (entity = 'product' AND entity_id = ANY (products)) LIMIT 1;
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
                           'hsn_code', 'hsn_rate', 'charge', 'tally_stock_item', 'grade', 'product')
  LOOP
    -- The batch's own parts (plants, addresses, contacts, ledger links, rate lines, spellings, mill lengths,
    -- Tally links) are removed with it.
    CONTINUE WHEN (r.src_table, r.col) IN (('customer_site', 'customer_id'), ('address', 'customer_site_id'), ('address', 'vendor_id'),
                                          ('contact', 'customer_site_id'), ('contact', 'vendor_id'),
                                          ('customer_ledger', 'customer_id'), ('customer_ledger', 'customer_site_id'), ('customer_ledger', 'ledger_id'),
                                          ('vendor_ledger', 'vendor_id'), ('vendor_ledger', 'ledger_id'), ('vendor_bank_account', 'vendor_id'), ('hsn_rate', 'hsn_id'),
                                          ('grade_alias', 'grade_id'), ('product_mill_length', 'product_id'), ('product_tally_item', 'product_id'));
    ids := CASE r.tgt_table WHEN 'customer' THEN customers WHEN 'customer_site' THEN sites WHEN 'vendor' THEN vendors
                            WHEN 'address' THEN addresses WHEN 'contact' THEN contacts WHEN 'hsn_code' THEN codes
                            WHEN 'hsn_rate' THEN rates WHEN 'charge' THEN charges WHEN 'tally_stock_item' THEN items
                            WHEN 'grade' THEN grades WHEN 'product' THEN products ELSE ledgers END;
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
  n_grades int; n_products int;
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
  DELETE FROM erp.vendor_bank_account WHERE import_batch_id = p_batch;   -- step 2r1: still pending (import_batch_in_use)
  DELETE FROM erp.vendor WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_vendors = ROW_COUNT;
  DELETE FROM erp.product_tally_item WHERE product_id IN (SELECT id FROM erp.product WHERE import_batch_id = p_batch);
  DELETE FROM erp.product_mill_length WHERE product_id IN (SELECT id FROM erp.product WHERE import_batch_id = p_batch);
  DELETE FROM erp.product WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_products = ROW_COUNT;
  DELETE FROM erp.grade_alias WHERE grade_id IN (SELECT id FROM erp.grade WHERE import_batch_id = p_batch);
  DELETE FROM erp.grade WHERE import_batch_id = p_batch;
  GET DIAGNOSTICS n_grades = ROW_COUNT;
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
                            'charges', n_charges, 'ledgers', n_ledgers, 'stockItems', n_items, 'grades', n_grades, 'products', n_products);
END $$;

REVOKE EXECUTE ON FUNCTION undo_import_batch(bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION undo_import_batch(bigint, bigint, text) TO erp_app;

CREATE OR REPLACE FUNCTION lock_import_batch(p_batch bigint) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM erp.import_batch WHERE id = p_batch FOR UPDATE;
  PERFORM 1 FROM erp.customer WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.customer_site WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.vendor WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.address a
   WHERE a.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = p_batch)
      OR a.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch) ORDER BY a.id FOR UPDATE;
  PERFORM 1 FROM erp.contact k
   WHERE k.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = p_batch)
      OR k.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch) ORDER BY k.id FOR UPDATE;
  PERFORM 1 FROM erp.customer_ledger WHERE customer_id IN (SELECT id FROM erp.customer WHERE import_batch_id = p_batch) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.vendor_ledger WHERE vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch) ORDER BY vendor_id, ledger_id FOR UPDATE;
  PERFORM 1 FROM erp.vendor_bank_account WHERE vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = p_batch) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.tally_ledger WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.hsn_code WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.hsn_rate r
   WHERE r.import_batch_id = p_batch OR r.hsn_id IN (SELECT id FROM erp.hsn_code WHERE import_batch_id = p_batch) ORDER BY r.id FOR UPDATE;
  PERFORM 1 FROM erp.charge WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.tally_stock_item WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.grade WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.grade_alias WHERE grade_id IN (SELECT id FROM erp.grade WHERE import_batch_id = p_batch) ORDER BY alias_key FOR UPDATE;
  PERFORM 1 FROM erp.product WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.product_mill_length WHERE product_id IN (SELECT id FROM erp.product WHERE import_batch_id = p_batch) ORDER BY product_id, seq FOR UPDATE;
  PERFORM 1 FROM erp.product_tally_item WHERE product_id IN (SELECT id FROM erp.product WHERE import_batch_id = p_batch) ORDER BY company_id, product_id FOR UPDATE;
END $$;
