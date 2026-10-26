-- =============================================================================
-- SUMAN STEELS ERP — Every approval confirms exactly what the approver saw
-- (review, Codex P1; owner, 26 Oct 2026)
--
-- An approval or confirmation is a decision about what was on the screen. If
-- the record changed after the screen was opened (someone picked another
-- ledger, edited the request, renamed the charge …), approving it would
-- approve something nobody looked at. So:
--
--   1. Each record that can be approved, and each record an approval looks
--      at, has a row_version that goes up by one on every change. It is
--      internal: the History never shows it.
--   2. review_version(kind, id) is the version of what the approver sees:
--      the record itself, plus what is shown with it (the customer or vendor
--      a request is about; an HSN code's rate lines; every record of an
--      import). The screens get it with the record and send it back.
--   3. require_reviewed(kind, id, version) refuses with "This was changed
--      after you opened it — please review again." when the version sent is
--      not the current one, and notes in the transaction that this record was
--      reviewed.
--   4. A guard on each approval refuses it unless require_reviewed was called
--      for that record in the same transaction (second line of defence: no
--      server path can approve without saying what was reviewed). As with
--      require_actor, it applies whenever someone is acting (erp.user_id).
--
-- The approvals: GST ledger confirmation (G12); vendor bank account approve /
-- reject (V08); change requests — credit terms and making a customer or vendor
-- active again — approve / reject (C07, C11, V06); "Confirmed by the CA" on a
-- charge and its reopening (G08); HSN verification, rate-line approval and
-- withdrawal (G04, G05); freight contract finalize and reopen (T05, T06); import undo (C16).
--
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. row_version on every record an approval looks at
-- -----------------------------------------------------------------------------
CREATE FUNCTION bump_row_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tax_ledger_map', 'vendor_bank_account', 'change_request', 'customer', 'customer_site', 'vendor',
                           'address', 'contact', 'tally_ledger', 'charge', 'hsn_code', 'hsn_rate', 'tally_stock_item',
                           'freight_contract', 'import_batch', 'customer_ledger'] LOOP
    EXECUTE format('ALTER TABLE erp.%I ADD COLUMN row_version bigint NOT NULL DEFAULT 1', t);
    -- "zz_<table>_row_version": after every other BEFORE trigger of the table (they run in name order), so their checks see the row as sent.
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.bump_row_version()', 'zz_' || t || '_row_version', t);
  END LOOP;
END $$;

-- The History shows what people changed; the version number is internal.
CREATE OR REPLACE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  excluded  text[] := CASE WHEN TG_NARGS > 0 AND TG_ARGV[0] <> '' THEN string_to_array(TG_ARGV[0], ',') ELSE '{}'::text[] END;
  old_row   jsonb  := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) - 'row_version' END;
  new_row   jsonb  := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) - 'row_version' END;
  key_row   jsonb  := coalesce(to_jsonb(NEW), to_jsonb(OLD));
  diff      jsonb;
  col       text;
BEGIN
  FOREACH col IN ARRAY excluded LOOP
    old_row := old_row - col;
    new_row := new_row - col;
  END LOOP;

  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(d.key, jsonb_build_object('old', d.o, 'new', d.n)) INTO diff
    FROM (
      SELECT coalesce(a.key, b.key) AS key, a.value AS o, b.value AS n
      FROM jsonb_each(old_row) a FULL JOIN jsonb_each(new_row) b ON a.key = b.key
      WHERE a.value IS DISTINCT FROM b.value
    ) d;
    IF diff IS NULL THEN RETURN NULL; END IF;   -- nothing actually changed
  ELSIF TG_OP = 'INSERT' THEN
    SELECT jsonb_object_agg(key, jsonb_build_object('new', value)) INTO diff
    FROM jsonb_each(new_row) WHERE value <> 'null'::jsonb;
  ELSE
    SELECT jsonb_object_agg(key, jsonb_build_object('old', value)) INTO diff
    FROM jsonb_each(old_row) WHERE value <> 'null'::jsonb;
  END IF;

  INSERT INTO erp.activity_log (user_id, ip, user_agent, table_name, record_id, action, changes, reason)
  VALUES (
    nullif(current_setting('erp.user_id', true), '')::bigint,
    nullif(current_setting('erp.ip', true), '')::inet,
    nullif(current_setting('erp.user_agent', true), ''),
    TG_TABLE_NAME,
    coalesce(erp.primary_key_text(TG_RELID, key_row), '?'),
    lower(TG_OP),
    coalesce(diff, '{}'::jsonb),
    nullif(current_setting('erp.reason', true), '')
  );
  RETURN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 2. The version of what the approver sees
-- -----------------------------------------------------------------------------
-- NULL when there is no such record. The text is opaque to the screens: they
-- send back exactly what they were given.
CREATE FUNCTION review_version(p_kind text, p_id bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v text;
BEGIN
  CASE p_kind
  WHEN 'gst_ledger' THEN
    -- The ledger picked and the mapping's version (owner, 26 Oct 2026).
    SELECT m.ledger_id || '.' || m.row_version INTO v FROM erp.tax_ledger_map m WHERE m.id = p_id;
  WHEN 'bank_account' THEN
    -- The account and its copies of the cancelled cheque or bank letter (a copy attached later changes it).
    SELECT b.row_version || '.' || coalesce((SELECT string_agg(d.id::text, ',' ORDER BY d.id) FROM erp.vendor_bank_document d WHERE d.bank_account_id = b.id), '')
      INTO v FROM erp.vendor_bank_account b WHERE b.id = p_id;
  WHEN 'change_request' THEN
    -- The request and the customer, plant or vendor it changes.
    SELECT cr.row_version || '.' || coalesce(CASE cr.entity
             WHEN 'customer' THEN (SELECT c.row_version FROM erp.customer c WHERE c.id = cr.entity_id)
             WHEN 'customer_site' THEN (SELECT s.row_version FROM erp.customer_site s WHERE s.id = cr.entity_id)
             WHEN 'vendor' THEN (SELECT x.row_version FROM erp.vendor x WHERE x.id = cr.entity_id)
             WHEN 'freight_contract' THEN (SELECT f.row_version FROM erp.freight_contract f WHERE f.id = cr.entity_id)
           END::text, '-')
      INTO v FROM erp.change_request cr WHERE cr.id = p_id;
  WHEN 'charge' THEN
    SELECT c.row_version::text INTO v FROM erp.charge c WHERE c.id = p_id;
  WHEN 'hsn_code' THEN
    -- The code and all its rate lines, as the code's screen shows them.
    SELECT md5(h.row_version || ':' || coalesce(
             (SELECT string_agg(r.id || '.' || r.row_version, ',' ORDER BY r.id) FROM erp.hsn_rate r WHERE r.hsn_id = h.id), ''))
      INTO v FROM erp.hsn_code h WHERE h.id = p_id;
  WHEN 'freight_contract' THEN
    SELECT f.row_version::text INTO v FROM erp.freight_contract f WHERE f.id = p_id;
  WHEN 'import_batch' THEN
    -- The batch and every record "Undo" would remove: one of them changed, added or removed changes the version.
    SELECT md5(b.row_version || ':' || coalesce((
             SELECT string_agg(x.t || '.' || x.id || '.' || x.v, ',' ORDER BY x.t, x.id) FROM (
               SELECT 'customer' AS t, c.id, c.row_version AS v FROM erp.customer c WHERE c.import_batch_id = b.id
               UNION ALL SELECT 'site', s.id, s.row_version FROM erp.customer_site s WHERE s.import_batch_id = b.id
               UNION ALL SELECT 'vendor', x.id, x.row_version FROM erp.vendor x WHERE x.import_batch_id = b.id
               UNION ALL SELECT 'address', a.id, a.row_version FROM erp.address a
                          WHERE a.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = b.id)
                             OR a.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'contact', k.id, k.row_version FROM erp.contact k
                          WHERE k.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = b.id)
                             OR k.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'customer_ledger', cl.id, cl.row_version FROM erp.customer_ledger cl
                          WHERE cl.customer_id IN (SELECT id FROM erp.customer WHERE import_batch_id = b.id)
               UNION ALL SELECT 'vendor_ledger', vl.ledger_id, vl.vendor_id FROM erp.vendor_ledger vl
                          WHERE vl.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'ledger', l.id, l.row_version FROM erp.tally_ledger l WHERE l.import_batch_id = b.id
               UNION ALL SELECT 'hsn', h.id, h.row_version FROM erp.hsn_code h WHERE h.import_batch_id = b.id
               UNION ALL SELECT 'rate', r.id, r.row_version FROM erp.hsn_rate r
                          WHERE r.import_batch_id = b.id OR r.hsn_id IN (SELECT id FROM erp.hsn_code WHERE import_batch_id = b.id)
               UNION ALL SELECT 'charge', ch.id, ch.row_version FROM erp.charge ch WHERE ch.import_batch_id = b.id
               UNION ALL SELECT 'item', i.id, i.row_version FROM erp.tally_stock_item i WHERE i.import_batch_id = b.id
             ) x), ''))
      INTO v FROM erp.import_batch b WHERE b.id = p_id;
  ELSE
    RAISE EXCEPTION 'review_version: unknown kind %', p_kind;
  END CASE;
  RETURN v;
END $$;

-- -----------------------------------------------------------------------------
-- 3. "This is the version I reviewed"
-- -----------------------------------------------------------------------------
CREATE FUNCTION require_reviewed(p_kind text, p_id bigint, p_version text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE cur text := erp.review_version(p_kind, p_id);
BEGIN
  IF cur IS NULL OR p_version IS NULL OR p_version <> cur THEN
    RAISE EXCEPTION 'This was changed after you opened it — please review again.' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM set_config('erp.reviewed', coalesce(current_setting('erp.reviewed', true), '') || '|' || p_kind || ':' || p_id || '|', true);
END $$;

CREATE FUNCTION was_reviewed(p_kind text, p_id bigint) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT position('|' || p_kind || ':' || p_id || '|' IN coalesce(current_setting('erp.reviewed', true), '')) > 0
$$;

-- -----------------------------------------------------------------------------
-- 4. Every approval says which version was reviewed (second line of defence)
-- -----------------------------------------------------------------------------
CREATE FUNCTION review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  k text;
  rid bigint := (n->>'id')::bigint;
BEGIN
  IF erp.actor_id() IS NULL THEN RETURN NEW; END IF;
  CASE TG_TABLE_NAME
  WHEN 'tax_ledger_map' THEN
    IF o->>'confirmed_at' IS NULL AND n->>'confirmed_at' IS NOT NULL THEN k := 'gst_ledger'; END IF;
  WHEN 'vendor_bank_account' THEN
    IF o->>'status' = 'pending' AND n->>'status' IN ('approved', 'rejected') THEN k := 'bank_account'; END IF;
  WHEN 'change_request' THEN
    IF o->>'status' = 'pending' AND n->>'status' IN ('approved', 'rejected') THEN k := 'change_request'; END IF;
  WHEN 'charge' THEN
    IF (o->>'confirmed_at' IS NULL) <> (n->>'confirmed_at' IS NULL) THEN k := 'charge'; END IF;   -- confirmed or reopened
  WHEN 'hsn_code' THEN
    IF o->>'status' = 'provisional' AND n->>'status' = 'verified' THEN k := 'hsn_code'; END IF;
  WHEN 'hsn_rate' THEN
    IF (o->>'approved_at' IS NULL AND n->>'approved_at' IS NOT NULL) OR (o->>'withdrawn_at' IS NULL AND n->>'withdrawn_at' IS NOT NULL) THEN
      k := 'hsn_code'; rid := (n->>'hsn_id')::bigint;
    END IF;
  WHEN 'freight_contract' THEN
    IF o->>'status' IS DISTINCT FROM n->>'status' THEN k := 'freight_contract'; END IF;   -- finalized or reopened
  WHEN 'import_batch' THEN
    IF o->>'undone_at' IS NULL AND n->>'undone_at' IS NOT NULL THEN k := 'import_batch'; END IF;
  END CASE;
  IF k IS NOT NULL AND NOT erp.was_reviewed(k, rid) THEN
    RAISE EXCEPTION 'An approval must say which version was reviewed: open it again, review it, then approve.' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tax_ledger_map', 'vendor_bank_account', 'change_request', 'charge', 'hsn_code', 'hsn_rate',
                           'freight_contract', 'import_batch'] LOOP
    -- "zz_<table>_review_guard" sorts after the tables' own guards: their plain-word refusals come first.
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.review_guard()', 'zz_' || t || '_review_guard', t);
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Undo locks every record of the import before its version is compared
--    (review, Codex P1): an edit of one of them waits for the Undo, or the Undo
--    waits for the edit and then sees the new version and is refused. An edit
--    and an Undo never both succeed. Always the same order (the batch, then
--    table by table as below, each by id), so two of these never deadlock.
-- -----------------------------------------------------------------------------
CREATE FUNCTION lock_import_batch(p_batch bigint) RETURNS void LANGUAGE plpgsql AS $$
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
  PERFORM 1 FROM erp.tally_ledger WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.hsn_code WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.hsn_rate r
   WHERE r.import_batch_id = p_batch OR r.hsn_id IN (SELECT id FROM erp.hsn_code WHERE import_batch_id = p_batch) ORDER BY r.id FOR UPDATE;
  PERFORM 1 FROM erp.charge WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
  PERFORM 1 FROM erp.tally_stock_item WHERE import_batch_id = p_batch ORDER BY id FOR UPDATE;
END $$;
