-- =============================================================================
-- SUMAN STEELS ERP — Phase 1.3b: activity log, financial years, numbering
-- 12 Oct 2026 · PostgreSQL 16
--
-- 1. Activity log (blueprint RP11). One trigger function, attached to a table
--    with erp.enable_audit('table'). Every insert, update and delete records
--    who (set per transaction by the server), when, device, table and record,
--    the action, the old and new value of each changed field only, and the
--    reason when one is given. Nobody can change, delete or truncate the log.
-- 2. Financial years: 1 April – 31 March, open or closed. A document's year
--    comes from its date. Only an Owner closes a year (checked here too).
-- 3. Numbering: series are data (prefix pattern, restart or continue,
--    padding, which document types share it). A number is taken only at
--    posting, inside the posting transaction, under a row lock, so numbers
--    are never duplicated or skipped. Numbers are never reused; a cancelled
--    document keeps its number. Challan and invoice share ONE continuing
--    number (L05, I05); the go-live start is set once and then locks.
-- 4. Session limits: idle 15–240 minutes, absolute 4–24 hours.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- Owner's wording fix (role_permissions.md, 12 Oct 2026).
UPDATE permission SET description = 'Change what each role may do' WHERE key = 'role.manage';

-- -----------------------------------------------------------------------------
-- 1. Activity log (RP11)
-- -----------------------------------------------------------------------------

CREATE TABLE activity_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),          -- shown in Asia/Kolkata
  user_id     bigint REFERENCES app_user,                  -- from erp.user_id, set by the server per transaction
  ip          inet,
  user_agent  text,
  table_name  text  NOT NULL,
  record_id   text  NOT NULL,                              -- the primary key, as text
  action      text  NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  changes     jsonb NOT NULL,                              -- {"field": {"old": …, "new": …}} — changed fields only
  reason      text
);
CREATE INDEX activity_log_at_ix     ON activity_log (at DESC);
CREATE INDEX activity_log_user_ix   ON activity_log (user_id, at DESC);
CREATE INDEX activity_log_record_ix ON activity_log (table_name, record_id, at DESC);

-- Nobody edits, deletes or truncates the log — not even an Owner.
CREATE TRIGGER activity_log_append_only BEFORE UPDATE OR DELETE ON activity_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER activity_log_no_truncate BEFORE TRUNCATE ON activity_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
GRANT SELECT, INSERT ON activity_log TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE activity_log_id_seq TO erp_app;
REVOKE UPDATE, DELETE, TRUNCATE ON activity_log FROM erp_app;

-- The primary key of a row, as text ("12" or "3:customer.view").
CREATE FUNCTION primary_key_text(relid oid, row_json jsonb) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT string_agg(row_json ->> a.attname, ':' ORDER BY k.ord)
  FROM pg_index i
  CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
  WHERE i.indrelid = relid AND i.indisprimary
$$;

-- The one trigger function. Argument 0: comma-separated columns never logged
-- (password hashes, 2-step secrets).
CREATE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  excluded  text[] := CASE WHEN TG_NARGS > 0 AND TG_ARGV[0] <> '' THEN string_to_array(TG_ARGV[0], ',') ELSE '{}'::text[] END;
  old_row   jsonb  := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  new_row   jsonb  := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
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

-- Later phases add their documents with one line: SELECT erp.enable_audit('sales_invoice');
CREATE FUNCTION enable_audit(tbl text, excluded text[] DEFAULT '{}') RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format(
    'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.audit_row(%L)',
    tbl || '_audit', tbl, array_to_string(excluded, ','));
END $$;

-- -----------------------------------------------------------------------------
-- 2. Financial years (1 April – 31 March)
-- -----------------------------------------------------------------------------

CREATE TABLE financial_year (
  label      text PRIMARY KEY CHECK (label ~ '^[0-9]{2}-[0-9]{2}$'),   -- '26-27'
  starts_on  date NOT NULL UNIQUE,
  ends_on    date NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by  bigint REFERENCES app_user,
  closed_at  timestamptz,
  reopened_by    bigint REFERENCES app_user,                -- owner decision 12 Oct 2026: reopening needs a reason
  reopened_at    timestamptz,
  reopen_reason  text,
  CONSTRAINT financial_year_april CHECK (extract(month FROM starts_on) = 4 AND extract(day FROM starts_on) = 1),
  CONSTRAINT financial_year_span  CHECK (ends_on = (starts_on + interval '1 year' - interval '1 day')::date),
  CONSTRAINT financial_year_closed CHECK (status = 'open' OR (closed_by IS NOT NULL AND closed_at IS NOT NULL))
);

CREATE FUNCTION financial_year_start(d date) RETURNS date LANGUAGE sql IMMUTABLE AS $$
  SELECT make_date(CASE WHEN extract(month FROM d) >= 4 THEN extract(year FROM d)::int ELSE extract(year FROM d)::int - 1 END, 4, 1)
$$;

CREATE FUNCTION financial_year_label(d date) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT to_char(erp.financial_year_start(d), 'YY') || '-' || to_char(erp.financial_year_start(d) + interval '1 year', 'YY')
$$;

-- The year a date falls in, created open if it is the first document of that year.
CREATE FUNCTION ensure_financial_year(d date) RETURNS erp.financial_year LANGUAGE plpgsql AS $$
DECLARE fy erp.financial_year;
BEGIN
  INSERT INTO erp.financial_year (label, starts_on, ends_on)
  VALUES (erp.financial_year_label(d), erp.financial_year_start(d), (erp.financial_year_start(d) + interval '1 year' - interval '1 day')::date)
  ON CONFLICT (label) DO NOTHING;
  SELECT * INTO fy FROM erp.financial_year WHERE label = erp.financial_year_label(d);
  RETURN fy;
END $$;

-- Only an Owner closes (or reopens) a year. The server checks first; this is the second line.
-- Reopening needs a reason and raises an alert that every Owner sees (owner decision, 12 Oct 2026).
CREATE FUNCTION financial_year_owner_only() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE who bigint; who_name text;
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    who := CASE WHEN NEW.status = 'closed' THEN NEW.closed_by ELSE NEW.reopened_by END;
    IF who IS NULL OR NOT EXISTS (
        SELECT 1 FROM erp.user_role ur JOIN erp.role r ON r.id = ur.role_id WHERE ur.user_id = who AND r.is_owner) THEN
      RAISE EXCEPTION 'Only an Owner can close or reopen a financial year' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'closed' THEN
      NEW.closed_at := coalesce(NEW.closed_at, now());
      NEW.reopened_by := NULL; NEW.reopened_at := NULL; NEW.reopen_reason := NULL;
    ELSE
      IF nullif(btrim(NEW.reopen_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Reopening a financial year needs a reason' USING ERRCODE = 'restrict_violation';
      END IF;
      NEW.reopened_at := now();
      NEW.closed_by := NULL; NEW.closed_at := NULL;
      SELECT full_name INTO who_name FROM erp.app_user WHERE id = who;
      INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
      VALUES ('financial_year_reopened', 'app_user', who,
              format('Financial year %s was reopened by %s. Reason: %s', NEW.label, who_name, btrim(NEW.reopen_reason)));
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER financial_year_owner_only BEFORE UPDATE ON financial_year
  FOR EACH ROW EXECUTE FUNCTION financial_year_owner_only();
CREATE TRIGGER financial_year_no_delete BEFORE DELETE ON financial_year
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();

SELECT ensure_financial_year(current_date);

-- -----------------------------------------------------------------------------
-- 3. Document numbering
-- -----------------------------------------------------------------------------

-- A series is data. {fy} in the prefix pattern becomes the year label (26-27).
CREATE TABLE number_series (
  key             text PRIMARY KEY CHECK (key ~ '^[a-z_]+$'),
  name            text NOT NULL,
  prefix_pattern  text NOT NULL CHECK (prefix_pattern ~ '^[A-Za-z0-9/\-]*(\{fy\}[A-Za-z0-9/\-]*)?$'),  -- GST allows letters, digits, / and -
  restarts_yearly boolean NOT NULL,                       -- restart every 1 April, or continue
  padding         smallint NOT NULL CHECK (padding BETWEEN 1 AND 10),
  max_length      smallint CHECK (max_length BETWEEN 1 AND 50),   -- 16 for GST documents
  document_types  text[] NOT NULL CHECK (cardinality(document_types) > 0),
  start_number    bigint CHECK (start_number >= 0),       -- go-live: the last number used before the ERP
  start_locked    boolean NOT NULL DEFAULT false,
  sort_order      smallint NOT NULL DEFAULT 0
);

-- The last number given out, per series and (for yearly series) per year.
CREATE TABLE number_counter (
  series_key   text   NOT NULL REFERENCES number_series,
  fy_label     text   NOT NULL DEFAULT '',                -- '' for a continuing series
  last_number  bigint NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  PRIMARY KEY (series_key, fy_label)
);

-- Every number ever issued. Never deleted; a cancelled document keeps its row.
CREATE TABLE document_number (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  series_key     text   NOT NULL REFERENCES number_series,
  fy_label       text   NOT NULL,                         -- the year of the document's date, always
  number         bigint NOT NULL,
  formatted      text   NOT NULL,
  document_type  text   NOT NULL,
  status         text   NOT NULL DEFAULT 'posted' CHECK (status IN ('draft', 'posted', 'cancelled')),
  issued_at      timestamptz NOT NULL DEFAULT now(),
  issued_by      bigint REFERENCES app_user,
  document_date  date   NOT NULL,
  CONSTRAINT document_number_once UNIQUE (series_key, fy_label, number, document_type), -- a number is never reused (a yearly series restarts, so per year)
  CONSTRAINT document_number_gst_unique UNIQUE (document_type, fy_label, formatted)     -- unique per financial year
);
CREATE TRIGGER document_number_no_delete BEFORE DELETE ON document_number
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE FUNCTION document_number_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.number <> OLD.number OR NEW.formatted <> OLD.formatted OR NEW.series_key <> OLD.series_key OR NEW.document_type <> OLD.document_type THEN
    RAISE EXCEPTION 'Document number % cannot be changed', OLD.formatted USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_number_fixed BEFORE UPDATE ON document_number
  FOR EACH ROW EXECUTE FUNCTION document_number_fixed();

-- Padding adds leading zeros up to the padding width; a longer number is never cut.
CREATE FUNCTION format_document_number(s erp.number_series, fy text, n bigint) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT replace(s.prefix_pattern, '{fy}', fy) || CASE WHEN length(n::text) >= s.padding THEN n::text ELSE lpad(n::text, s.padding, '0') END
$$;

-- At set-up: the longest number the series can produce must fit (GST: 16 characters).
CREATE FUNCTION number_series_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE longest text;
BEGIN
  longest := erp.format_document_number(NEW, '99-00', (10 ^ NEW.padding)::bigint - 1);
  IF NEW.max_length IS NOT NULL AND length(longest) > NEW.max_length THEN
    RAISE EXCEPTION 'Series % would make numbers like %, which is longer than % characters', NEW.key, longest, NEW.max_length
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.restarts_yearly AND position('{fy}' IN NEW.prefix_pattern) = 0 THEN
    RAISE EXCEPTION 'A series that restarts every year must carry the year ({fy}) in its prefix' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.start_locked AND (NEW.start_number IS DISTINCT FROM OLD.start_number OR NOT NEW.start_locked) THEN
    RAISE EXCEPTION 'The go-live starting number of % is locked', OLD.key USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER number_series_check BEFORE INSERT OR UPDATE ON number_series
  FOR EACH ROW EXECUTE FUNCTION number_series_check();
CREATE TRIGGER number_series_no_delete BEFORE DELETE ON number_series
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- The go-live starting number of a continuing series: set once by an Owner, then locked.
CREATE FUNCTION set_series_start(p_series text, p_last_used bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s erp.number_series;
BEGIN
  SELECT * INTO s FROM erp.number_series WHERE key = p_series FOR UPDATE;
  IF s.key IS NULL THEN RAISE EXCEPTION 'No such number series: %', p_series; END IF;
  IF s.restarts_yearly THEN RAISE EXCEPTION 'Series % restarts every year and has no go-live starting number', p_series; END IF;
  IF s.start_locked THEN RAISE EXCEPTION 'The go-live starting number of % is locked', p_series USING ERRCODE = 'restrict_violation'; END IF;
  IF EXISTS (SELECT 1 FROM erp.document_number WHERE series_key = p_series) THEN
    RAISE EXCEPTION 'Numbers have already been issued from %; the start can no longer be set', p_series USING ERRCODE = 'restrict_violation';
  END IF;
  UPDATE erp.number_series SET start_number = p_last_used, start_locked = true WHERE key = p_series;
  INSERT INTO erp.number_counter (series_key, fy_label, last_number) VALUES (p_series, '', p_last_used)
  ON CONFLICT (series_key, fy_label) DO UPDATE SET last_number = EXCLUDED.last_number;
END $$;

-- Takes the next number. Call inside the posting transaction: the series row
-- is locked until the transaction ends, so two postings never get the same
-- number, and a rolled-back posting leaves no gap.
CREATE FUNCTION next_document_number(p_series text, p_doc_type text, p_date date, p_user bigint DEFAULT NULL, p_status text DEFAULT 'posted')
RETURNS erp.document_number LANGUAGE plpgsql AS $$
DECLARE
  s   erp.number_series;
  fy  erp.financial_year;
  ckey text;
  n   bigint;
  dn  erp.document_number;
BEGIN
  SELECT * INTO s FROM erp.number_series WHERE key = p_series FOR UPDATE;
  IF s.key IS NULL THEN RAISE EXCEPTION 'No such number series: %', p_series; END IF;
  IF NOT (p_doc_type = ANY (s.document_types)) THEN
    RAISE EXCEPTION 'Series % is not for % documents', p_series, p_doc_type;
  END IF;
  fy := erp.ensure_financial_year(p_date);
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'Financial year % is closed; no document can be posted in it', fy.label USING ERRCODE = 'restrict_violation';
  END IF;
  ckey := CASE WHEN s.restarts_yearly THEN fy.label ELSE '' END;
  INSERT INTO erp.number_counter (series_key, fy_label, last_number) VALUES (p_series, ckey, 1)
  ON CONFLICT (series_key, fy_label) DO UPDATE SET last_number = erp.number_counter.last_number + 1
  RETURNING last_number INTO n;

  INSERT INTO erp.document_number (series_key, fy_label, number, formatted, document_type, status, issued_by, document_date)
  VALUES (p_series, fy.label, n, erp.format_document_number(s, fy.label, n), p_doc_type, p_status, p_user, p_date)
  RETURNING * INTO dn;
  IF s.max_length IS NOT NULL AND length(dn.formatted) > s.max_length THEN
    RAISE EXCEPTION 'Number % is longer than % characters', dn.formatted, s.max_length USING ERRCODE = 'check_violation';
  END IF;
  RETURN dn;
END $$;

-- The same number for a second document type that shares the series: the
-- sales invoice takes its delivery challan's number (L05, I05).
CREATE FUNCTION claim_shared_number(p_series text, p_doc_type text, p_number bigint, p_date date, p_user bigint DEFAULT NULL, p_status text DEFAULT 'draft')
RETURNS erp.document_number LANGUAGE plpgsql AS $$
DECLARE s erp.number_series; fy erp.financial_year; dn erp.document_number;
BEGIN
  SELECT * INTO s FROM erp.number_series WHERE key = p_series FOR UPDATE;
  IF s.key IS NULL OR NOT (p_doc_type = ANY (s.document_types)) THEN
    RAISE EXCEPTION 'Series % is not for % documents', p_series, p_doc_type;
  END IF;
  fy := erp.ensure_financial_year(p_date);
  INSERT INTO erp.document_number (series_key, fy_label, number, formatted, document_type, status, issued_by, document_date)
  VALUES (p_series, fy.label, p_number, erp.format_document_number(s, fy.label, p_number), p_doc_type, p_status, p_user, p_date)
  RETURNING * INTO dn;
  RETURN dn;
END $$;

-- Seed. Prefixes not given in the blueprint (BT, JW, JWO, PO, PV, CN, SDN, DN) were approved by the owner on 12 Oct 2026.
INSERT INTO number_series (key, name, prefix_pattern, restarts_yearly, padding, max_length, document_types, sort_order) VALUES
  ('challan_invoice',       'Delivery challan and sales invoice', '',          false, 1, 16, ARRAY['delivery_challan', 'sales_invoice'], 1),   -- L05, I05: one number, continues
  ('branch_transfer',       'Branch transfer',                    'BT/',       false, 4, 16, ARRAY['branch_transfer'], 2),                     -- BT07: own continuing series
  ('job_work_challan',      'Job-work challan',                   'JW/',       false, 4, 16, ARRAY['job_work_challan'], 3),                    -- JW05: own series
  ('job_work_order',        'Job-work order',                     'JWO/{fy}/', true,  4, 16, ARRAY['job_work_order'], 4),                      -- JW02: own series
  ('quotation',             'Quotation',                          'QT/{fy}/',  true,  4, 16, ARRAY['quotation'], 10),                          -- E04
  ('sales_order',           'Sales order',                        'SO/{fy}/',  true,  4, 16, ARRAY['sales_order'], 11),                        -- S04
  ('purchase_requisition',  'Purchase requisition',               'PR/{fy}/',  true,  4, 16, ARRAY['purchase_requisition'], 20),               -- R07
  ('purchase_order',        'Purchase order',                     'PO/{fy}/',  true,  4, 16, ARRAY['purchase_order'], 21),
  ('grn',                   'Goods receipt (GRN)',                'GRN/{fy}/', true,  4, 16, ARRAY['grn'], 22),                                -- N01
  ('purchase_bill',         'Purchase bill (our voucher number)', 'PV/{fy}/',  true,  4, 16, ARRAY['purchase_bill'], 23),                      -- B09: the vendor's invoice number is a separate field
  ('receipt',               'Customer receipt',                   'RCT/{fy}/', true,  4, 16, ARRAY['receipt'], 30),                            -- M05
  ('vendor_payment',        'Vendor payment',                     'VP/{fy}/',  true,  4, 16, ARRAY['vendor_payment'], 31),                     -- W02
  ('credit_note',           'Sales credit note',                  'CN/{fy}/',  true,  4, 16, ARRAY['credit_note'], 40),                        -- K04
  ('sales_debit_note',      'Sales debit note',                   'SDN/{fy}/', true,  4, 16, ARRAY['sales_debit_note'], 41),                   -- K04
  ('purchase_debit_note',   'Purchase debit note',                'DN/{fy}/',  true,  4, 16, ARRAY['purchase_debit_note'], 42);                -- K04, D01

GRANT SELECT, INSERT, UPDATE ON financial_year, number_series, number_counter, document_number TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE document_number_id_seq TO erp_app;

-- -----------------------------------------------------------------------------
-- 4. Session limits: idle 15–240 minutes, absolute 4–24 hours
-- -----------------------------------------------------------------------------

ALTER TABLE app_setting
  ADD CONSTRAINT session_idle_range CHECK (key <> 'session_idle_minutes' OR (value #>> '{}')::int BETWEEN 15 AND 240),
  ADD CONSTRAINT session_absolute_range CHECK (key <> 'session_absolute_hours' OR (value #>> '{}')::int BETWEEN 4 AND 24);

-- -----------------------------------------------------------------------------
-- 5. Switch the activity log on for every business table that exists today.
--    Later phases add their documents with one line each.
-- -----------------------------------------------------------------------------

SELECT enable_audit(t) FROM unnest(ARRAY[
  'company', 'tally_ledger', 'hsn_code', 'hsn_rate', 'tally_stock_item', 'tax_ledger_map', 'charge',
  'customer', 'customer_site', 'vendor', 'vendor_bank_account', 'address', 'contact',
  'customer_ledger', 'vendor_ledger', 'freight_contract',
  'material', 'grade', 'grade_alias', 'grade_equivalent', 'shape', 'product', 'product_mill_length', 'product_tally_item',
  'change_request',
  'role', 'role_permission', 'user_role', 'app_setting',
  'financial_year', 'number_series', 'number_counter', 'document_number'
]) AS t;
-- Users: secrets and login counters are never written to the activity log (logins live in security_log).
SELECT enable_audit('app_user', ARRAY['password_hash', 'password_set_at', 'totp_secret_enc', 'totp_confirmed_at', 'failed_logins', 'locked_until']);
