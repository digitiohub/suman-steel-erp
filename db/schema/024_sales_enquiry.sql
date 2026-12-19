-- =============================================================================
-- 024 — Sales settings, customer selling terms, prospects, enquiries and follow-ups (Phase 4a1, first part)
--
-- Rules: docs/blueprint/Sales.md E01, E02, E05, E11, E15 and S03 (light cut); the owner's answers of 13 and
-- 24 Nov 2026 (rough-size allowance per customer, M&G rate bases, face rule per process, terms order).
-- Reuses: list_entry (010) for enquiry sources and lost reasons; next_working_day (017) for follow-up dates.
-- The quotation itself is 026.
--   * settings and M&G processes are changed by Owners only (sales.settings.edit)
--   * an enquiry belongs to one customer or one prospect, and always has its source (CRM)
--   * Lost needs a reason; a won or lost enquiry never changes
--   * an activity is never edited or deleted: only its follow-up is closed
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 0. Two new permissions (docs/security/role_permissions.md)
-- -----------------------------------------------------------------------------
UPDATE permission SET sort_order = sort_order + 2 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'sales.quotation.create');
INSERT INTO permission (key, description, "group", sort_order)
SELECT x.k, x.d, p."group", p.sort_order + x.n
  FROM permission p, (VALUES
    (1, 'sales.enquiry.create', 'Record enquiries, calls and follow-ups'),
    (2, 'sales.settings.edit', 'Change the sales settings: terms, rough-size allowance, M&G processes, margin limit')) AS x(n, k, d)
 WHERE p.key = 'sales.quotation.create';
INSERT INTO role_permission (role_id, permission_key)
SELECT r.id, x.k FROM role r JOIN (VALUES ('owner', 'sales.enquiry.create'), ('accounts', 'sales.enquiry.create'), ('sales', 'sales.enquiry.create'),
                                          ('owner', 'sales.settings.edit')) x(role, k) ON x.role = r.key;

-- -----------------------------------------------------------------------------
-- 1. Two more editable lists: where an enquiry came from, and why one was lost
-- -----------------------------------------------------------------------------
ALTER TABLE list_entry DROP CONSTRAINT list_entry_list_check;
ALTER TABLE list_entry ADD CONSTRAINT list_entry_list_check
  CHECK (list IN ('customer_category', 'contact_designation', 'vendor_type', 'vehicle_type', 'enquiry_source', 'lost_reason'));
INSERT INTO list_entry (list, name, system_key, sort_order) VALUES
  ('enquiry_source', 'WhatsApp', NULL, 1), ('enquiry_source', 'Phone', NULL, 2), ('enquiry_source', 'Email', NULL, 3),
  ('enquiry_source', 'Website', NULL, 4), ('enquiry_source', 'Google Ads', 'google_ads', 5), ('enquiry_source', 'Reference', NULL, 6),
  ('enquiry_source', 'Walk-in', NULL, 7), ('enquiry_source', 'Other', NULL, 8),
  ('lost_reason', 'Price', NULL, 1), ('lost_reason', 'Delivery', NULL, 2), ('lost_reason', 'Make / brand', NULL, 3),
  ('lost_reason', 'No reply', NULL, 4), ('lost_reason', 'Other', NULL, 5);

-- -----------------------------------------------------------------------------
-- 2. Company sales settings and M&G processes (E05, E11, E12, E15)
-- -----------------------------------------------------------------------------
CREATE TABLE sales_settings (
  company_id        smallint PRIMARY KEY REFERENCES company,
  validity_days     smallint NOT NULL DEFAULT 7 CONSTRAINT sales_settings_validity_check CHECK (validity_days BETWEEN 1 AND 365),        -- E05
  margin_limit_pct  numeric(5,2) NOT NULL DEFAULT 10.00 CONSTRAINT sales_settings_margin_check CHECK (margin_limit_pct BETWEEN 0 AND 100),  -- E12
  allow_width_mm    numeric(6,2) NOT NULL DEFAULT 0 CONSTRAINT sales_settings_allow_w_check CHECK (allow_width_mm BETWEEN 0 AND 100),
  allow_length_mm   numeric(6,2) NOT NULL DEFAULT 0 CONSTRAINT sales_settings_allow_l_check CHECK (allow_length_mm BETWEEN 0 AND 100),
  allow_thick_mm    numeric(6,2) NOT NULL DEFAULT 0 CONSTRAINT sales_settings_allow_t_check CHECK (allow_thick_mm BETWEEN 0 AND 100),
  payment_terms     text CONSTRAINT sales_settings_payment_check CHECK (length(payment_terms) <= 300),
  delivery_terms    text CONSTRAINT sales_settings_delivery_check CHECK (length(delivery_terms) <= 300),
  freight_terms     text CONSTRAINT sales_settings_freight_check CHECK (length(freight_terms) <= 300),
  other_terms       text CONSTRAINT sales_settings_other_check CHECK (length(other_terms) <= 1000),
  -- E09: the GST rate of a quoted size that is not in Products yet (steel: 18 %); a product uses its own HSN's rate.
  gst_rate          numeric(5,2) NOT NULL DEFAULT 18.00 CONSTRAINT sales_settings_gst_check CHECK (gst_rate BETWEEN 0 AND 40),
  -- Shapes that may be machined or ground. Rounds, hexes, pipes, rings and sections never can (owner, 13 Nov 2026).
  mg_shapes         text[] NOT NULL DEFAULT '{FLAT,SQUARE,PLATE,BLOCK}' CONSTRAINT sales_settings_mg_check CHECK (mg_shapes <@ ARRAY['FLAT', 'SQUARE', 'PLATE', 'BLOCK']),
  -- E13: words that never go to a customer, whole words in any case.
  confidential_words text[] NOT NULL DEFAULT '{landed cost,our cost,purchase rate,vendor rate,margin,profit,brokerage}',
  over_send_pct        numeric(5,2) NOT NULL DEFAULT 20.00 CONSTRAINT sales_settings_over_check CHECK (over_send_pct BETWEEN 0 AND 100),             -- L04
  weight_tolerance_pct numeric(5,2) NOT NULL DEFAULT 1.00  CONSTRAINT sales_settings_weight_check CHECK (weight_tolerance_pct BETWEEN 0 AND 100),    -- L13 [PENDING L13-limit]
  discount_limit_pct   numeric(5,2) NOT NULL DEFAULT 2.00  CONSTRAINT sales_settings_discount_check CHECK (discount_limit_pct BETWEEN 0 AND 100),    -- I10 [PENDING I10-limit]
  invoice_back_days    smallint NOT NULL DEFAULT 3 CONSTRAINT sales_settings_back_check CHECK (invoice_back_days BETWEEN 0 AND 30),                  -- I06 [PENDING I06-days]
  eway_inter_limit     numeric(14,2) NOT NULL DEFAULT 50000.00  CONSTRAINT sales_settings_eway_inter_check CHECK (eway_inter_limit >= 0),            -- L19
  eway_intra_limit     numeric(14,2) NOT NULL DEFAULT 100000.00 CONSTRAINT sales_settings_eway_intra_check CHECK (eway_intra_limit >= 0),            -- L19
  cut_charge_id        bigint REFERENCES charge,          -- the charge (with its SAC) a line's cutting is invoiced under (I09)
  updated_by        bigint REFERENCES app_user,
  updated_at        timestamptz,
  row_version       bigint NOT NULL DEFAULT 1
);
INSERT INTO sales_settings (company_id) SELECT id FROM company;

-- The faces a per-square-inch rate counts are set per process; until then such a rate cannot be sent (owner, 24 Nov 2026).
CREATE TABLE mg_process (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL CONSTRAINT mg_process_name_check CHECK (btrim(name) <> '' AND name = btrim(name) AND length(name) <= 80),
  rate_basis    text NOT NULL CONSTRAINT mg_process_basis_check CHECK (rate_basis IN ('per_sq_inch', 'per_piece', 'per_kg')),
  sell_rate     numeric(12,2) CONSTRAINT mg_process_sell_check CHECK (sell_rate > 0),
  cost_rate     numeric(12,2) CONSTRAINT mg_process_cost_check CHECK (cost_rate > 0),
  face_rule     text CONSTRAINT mg_process_face_check CHECK (face_rule IN ('top', 'top_bottom', 'all_six')),
  charge_id     bigint REFERENCES charge,                  -- the charge (with its SAC) it is invoiced under (JW11, I09)
  is_active     boolean NOT NULL DEFAULT true,
  status_reason text,
  created_by    bigint REFERENCES app_user,
  created_at    timestamptz NOT NULL DEFAULT now(),
  row_version   bigint NOT NULL DEFAULT 1,
  CONSTRAINT mg_process_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> '')
);
CREATE UNIQUE INDEX mg_process_name_uq ON mg_process (lower(name));

-- One customer's own allowance, terms and M&G rates; an empty box means the company's own (owner answers 1 and 5).
CREATE TABLE customer_sales_terms (
  customer_id       bigint PRIMARY KEY REFERENCES customer,
  allow_width_mm    numeric(6,2) CONSTRAINT customer_sales_terms_w_check CHECK (allow_width_mm BETWEEN 0 AND 100),
  allow_length_mm   numeric(6,2) CONSTRAINT customer_sales_terms_l_check CHECK (allow_length_mm BETWEEN 0 AND 100),
  allow_thick_mm    numeric(6,2) CONSTRAINT customer_sales_terms_t_check CHECK (allow_thick_mm BETWEEN 0 AND 100),
  payment_terms     text CONSTRAINT customer_sales_terms_payment_check CHECK (length(payment_terms) <= 300),
  delivery_terms    text CONSTRAINT customer_sales_terms_delivery_check CHECK (length(delivery_terms) <= 300),
  freight_terms     text CONSTRAINT customer_sales_terms_freight_check CHECK (length(freight_terms) <= 300),
  other_terms       text CONSTRAINT customer_sales_terms_other_check CHECK (length(other_terms) <= 1000),
  row_version       bigint NOT NULL DEFAULT 1
);
CREATE TABLE customer_mg_rate (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id  bigint NOT NULL REFERENCES customer,
  process_id   bigint NOT NULL REFERENCES mg_process,
  rate         numeric(12,2) NOT NULL CONSTRAINT customer_mg_rate_check CHECK (rate > 0),
  row_version  bigint NOT NULL DEFAULT 1,
  CONSTRAINT customer_mg_rate_uq UNIQUE (customer_id, process_id)
);

CREATE FUNCTION sales_settings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('sales.settings.edit', 'change the sales settings');
  RETURN NEW;
END $$;
CREATE TRIGGER sales_settings_guard BEFORE INSERT OR UPDATE ON sales_settings FOR EACH ROW EXECUTE FUNCTION sales_settings_guard();
CREATE TRIGGER sales_settings_no_delete BEFORE DELETE ON sales_settings FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_sales_settings_row_version BEFORE UPDATE ON sales_settings FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER mg_process_guard BEFORE INSERT OR UPDATE ON mg_process FOR EACH ROW EXECUTE FUNCTION sales_settings_guard();
CREATE TRIGGER mg_process_no_delete BEFORE DELETE ON mg_process FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_mg_process_row_version BEFORE UPDATE ON mg_process FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- The customer's own selling terms are part of the customer: changed by whoever may edit customers.
CREATE FUNCTION customer_sales_terms_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('customer.edit', 'change a customer''s selling terms');
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_sales_terms_guard BEFORE INSERT OR UPDATE ON customer_sales_terms FOR EACH ROW EXECUTE FUNCTION customer_sales_terms_guard();
CREATE TRIGGER customer_sales_terms_no_delete BEFORE DELETE ON customer_sales_terms FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_customer_sales_terms_row_version BEFORE UPDATE ON customer_sales_terms FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER customer_mg_rate_guard BEFORE INSERT OR UPDATE OR DELETE ON customer_mg_rate FOR EACH ROW EXECUTE FUNCTION customer_sales_terms_guard();
CREATE TRIGGER zz_customer_mg_rate_row_version BEFORE UPDATE ON customer_mg_rate FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 3. Prospects (E02): a name with whatever is known; no Masters checks until the first order (C04, Phase 4b)
-- -----------------------------------------------------------------------------
CREATE TABLE prospect (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name         text NOT NULL CONSTRAINT prospect_name_check CHECK (btrim(name) <> '' AND length(name) <= 200),
  contact_name text CONSTRAINT prospect_contact_check CHECK (length(contact_name) <= 120),
  phone        text CONSTRAINT prospect_phone_check CHECK (length(phone) <= 30),
  email        text CONSTRAINT prospect_email_check CHECK (length(email) <= 200),
  city         text CONSTRAINT prospect_city_check CHECK (length(city) <= 100),
  state_code   char(2) REFERENCES gst_state,
  customer_id  bigint REFERENCES customer,          -- linked once it is a customer; never changed after that
  created_by   bigint NOT NULL REFERENCES app_user,
  created_at   timestamptz NOT NULL DEFAULT now(),
  row_version  bigint NOT NULL DEFAULT 1
);
CREATE INDEX prospect_name_ix ON prospect (lower(name));

CREATE FUNCTION prospect_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF erp.actor_id() IS NOT NULL AND NOT (erp.user_may(erp.actor_id(), 'sales.enquiry.create') OR erp.user_may(erp.actor_id(), 'sales.quotation.create')) THEN
    RAISE EXCEPTION 'You do not have permission to record a prospect' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.customer_id IS NOT NULL AND NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    RAISE EXCEPTION 'This prospect is already linked to its customer (E02)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prospect_guard BEFORE INSERT OR UPDATE ON prospect FOR EACH ROW EXECUTE FUNCTION prospect_guard();
CREATE TRIGGER prospect_no_delete BEFORE DELETE ON prospect FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_prospect_row_version BEFORE UPDATE ON prospect FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 4. The enquiry register (E01; CRM)
-- -----------------------------------------------------------------------------
CREATE TABLE enquiry (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id       smallint NOT NULL REFERENCES company,
  customer_id      bigint REFERENCES customer,
  prospect_id      bigint REFERENCES prospect,
  source_id        bigint NOT NULL REFERENCES list_entry,
  received_at      timestamptz NOT NULL DEFAULT now(),
  salesperson_id   bigint NOT NULL REFERENCES app_user,
  items            text NOT NULL CONSTRAINT enquiry_items_check CHECK (btrim(items) <> '' AND length(items) <= 10000),
  status           text NOT NULL DEFAULT 'new' CONSTRAINT enquiry_status_check CHECK (status IN ('new', 'quoted', 'negotiation', 'won', 'lost')),
  lost_reason_id   bigint REFERENCES list_entry,
  lost_note        text CONSTRAINT enquiry_lost_note_check CHECK (length(lost_note) <= 500),
  competitor_rate  numeric(14,2) CONSTRAINT enquiry_competitor_check CHECK (competitor_rate > 0),
  closed_at        timestamptz,
  created_by       bigint NOT NULL REFERENCES app_user,
  created_at       timestamptz NOT NULL DEFAULT now(),
  row_version      bigint NOT NULL DEFAULT 1,
  CONSTRAINT enquiry_one_party CHECK (num_nonnulls(customer_id, prospect_id) = 1),
  CONSTRAINT enquiry_lost_reason CHECK ((status = 'lost') = (lost_reason_id IS NOT NULL)),
  CONSTRAINT enquiry_lost_only CHECK (status = 'lost' OR num_nonnulls(lost_note, competitor_rate) = 0),
  CONSTRAINT enquiry_closed CHECK ((status IN ('won', 'lost')) = (closed_at IS NOT NULL))
);
CREATE INDEX enquiry_status_ix ON enquiry (status, id DESC);
CREATE INDEX enquiry_customer_ix ON enquiry (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX enquiry_prospect_ix ON enquiry (prospect_id) WHERE prospect_id IS NOT NULL;

CREATE FUNCTION enquiry_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id();
BEGIN
  -- A quotation moves its enquiry along too (026), so either permission will do.
  IF a IS NOT NULL AND NOT (erp.user_may(a, 'sales.enquiry.create') OR (TG_OP = 'UPDATE' AND erp.user_may(a, 'sales.quotation.create'))) THEN
    RAISE EXCEPTION 'You do not have permission to record an enquiry' USING ERRCODE = 'restrict_violation';
  END IF;
  PERFORM erp.list_entry_choice(NEW.source_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.source_id END, 'enquiry_source', 'enquiry source');
  IF NEW.lost_reason_id IS NOT NULL THEN
    PERFORM erp.list_entry_choice(NEW.lost_reason_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.lost_reason_id END, 'lost_reason', 'lost reason');
  END IF;
  IF NEW.received_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'The enquiry cannot be received in the future' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'new' THEN RAISE EXCEPTION 'An enquiry starts as New' USING ERRCODE = 'restrict_violation'; END IF;
    IF a IS NOT NULL AND NEW.created_by <> a THEN RAISE EXCEPTION 'An enquiry is recorded under your own name' USING ERRCODE = 'restrict_violation'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('won', 'lost') THEN
    RAISE EXCEPTION 'A % enquiry never changes: record a new one', OLD.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.company_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Who recorded an enquiry, and when, never changes' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'new' AND OLD.status <> 'new' THEN
    RAISE EXCEPTION 'A quoted enquiry does not go back to New' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enquiry_guard BEFORE INSERT OR UPDATE ON enquiry FOR EACH ROW EXECUTE FUNCTION enquiry_guard();
CREATE TRIGGER enquiry_no_delete BEFORE DELETE ON enquiry FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_enquiry_row_version BEFORE UPDATE ON enquiry FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- The customer's own file. Added and kept; never changed or removed.
CREATE TABLE enquiry_document (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enquiry_id   bigint NOT NULL REFERENCES enquiry,
  file_name    text NOT NULL CONSTRAINT enquiry_document_name CHECK (btrim(file_name) <> '' AND length(file_name) <= 200),
  content_type text NOT NULL CONSTRAINT enquiry_document_type CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')),
  content      bytea NOT NULL CONSTRAINT enquiry_document_size CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  uploaded_by  bigint NOT NULL REFERENCES app_user,
  uploaded_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT enquiry_document_content CHECK (
       (content_type = 'application/pdf' AND substr(content, 1, 4) = '\x25504446'::bytea)
    OR (content_type = 'image/jpeg' AND substr(content, 1, 3) = '\xffd8ff'::bytea)
    OR (content_type = 'image/png' AND substr(content, 1, 4) = '\x89504e47'::bytea)
    OR (content_type LIKE '%spreadsheetml.sheet' AND substr(content, 1, 4) = '\x504b0304'::bytea))
);
CREATE INDEX enquiry_document_ix ON enquiry_document (enquiry_id);
CREATE FUNCTION enquiry_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'A file of an enquiry is never changed or removed' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('sales.enquiry.create', 'attach a file to an enquiry');
  RETURN NEW;
END $$;
CREATE TRIGGER enquiry_document_guard BEFORE INSERT OR UPDATE OR DELETE ON enquiry_document FOR EACH ROW EXECUTE FUNCTION enquiry_document_guard();

-- -----------------------------------------------------------------------------
-- 5. Calls, visits, notes and follow-ups
-- -----------------------------------------------------------------------------
CREATE FUNCTION add_working_days(p_from date, p_days integer) RETURNS date LANGUAGE plpgsql STABLE AS $$
DECLARE d date := p_from;
BEGIN
  FOR i IN 1..p_days LOOP d := erp.next_working_day(d); END LOOP;
  RETURN d;
END $$;

CREATE TABLE crm_activity (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id        bigint REFERENCES customer,
  prospect_id        bigint REFERENCES prospect,
  enquiry_id         bigint REFERENCES enquiry,
  kind               text NOT NULL CONSTRAINT crm_activity_kind_check CHECK (kind IN ('call', 'whatsapp', 'visit', 'note', 'system')),
  note               text NOT NULL CONSTRAINT crm_activity_note_check CHECK (btrim(note) <> '' AND length(note) <= 2000),
  happened_at        timestamptz NOT NULL DEFAULT now(),
  follow_up_on       date,
  follow_up_by       bigint REFERENCES app_user,           -- the salesperson who must follow up
  follow_up_done_at  timestamptz,
  follow_up_done_by  bigint REFERENCES app_user,
  overdue_alerted_at timestamptz,
  created_by         bigint NOT NULL REFERENCES app_user,
  created_at         timestamptz NOT NULL DEFAULT now(),
  row_version        bigint NOT NULL DEFAULT 1,
  CONSTRAINT crm_activity_one_party CHECK (num_nonnulls(customer_id, prospect_id) = 1),
  CONSTRAINT crm_activity_follow_up CHECK ((follow_up_on IS NULL) = (follow_up_by IS NULL)),
  CONSTRAINT crm_activity_done CHECK ((follow_up_done_at IS NULL) = (follow_up_done_by IS NULL) AND (follow_up_done_at IS NULL OR follow_up_on IS NOT NULL))
);
CREATE INDEX crm_activity_open_ix ON crm_activity (follow_up_by, follow_up_on) WHERE follow_up_on IS NOT NULL AND follow_up_done_at IS NULL;
CREATE INDEX crm_activity_customer_ix ON crm_activity (customer_id, id DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX crm_activity_prospect_ix ON crm_activity (prospect_id, id DESC) WHERE prospect_id IS NOT NULL;
CREATE INDEX crm_activity_enquiry_ix ON crm_activity (enquiry_id) WHERE enquiry_id IS NOT NULL;

CREATE FUNCTION crm_activity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id(); e erp.enquiry;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF a IS NOT NULL AND NOT (erp.user_may(a, 'sales.enquiry.create') OR erp.user_may(a, 'sales.quotation.create')) THEN
      RAISE EXCEPTION 'You do not have permission to log a call or follow-up' USING ERRCODE = 'restrict_violation';
    END IF;
    IF a IS NOT NULL AND NEW.created_by <> a THEN RAISE EXCEPTION 'A call or note is logged under your own name' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.enquiry_id IS NOT NULL THEN
      SELECT * INTO e FROM erp.enquiry WHERE id = NEW.enquiry_id;
      IF (e.customer_id, e.prospect_id) IS DISTINCT FROM (NEW.customer_id, NEW.prospect_id) THEN
        RAISE EXCEPTION 'The enquiry belongs to another customer' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'follow_up_done_at' - 'follow_up_done_by' - 'overdue_alerted_at' - 'row_version')
     IS DISTINCT FROM (to_jsonb(OLD) - 'follow_up_done_at' - 'follow_up_done_by' - 'overdue_alerted_at' - 'row_version') THEN
    RAISE EXCEPTION 'What was logged never changes: log a new note' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.follow_up_done_at IS DISTINCT FROM OLD.follow_up_done_at THEN
    -- A quotation that is won, lost or revised closes its own follow-ups (026), so either permission will do.
    IF a IS NOT NULL AND NOT (erp.user_may(a, 'sales.enquiry.create') OR erp.user_may(a, 'sales.quotation.create')) THEN
      RAISE EXCEPTION 'You do not have permission to close a follow-up' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.follow_up_done_at IS NOT NULL THEN RAISE EXCEPTION 'This follow-up is already closed' USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER crm_activity_guard BEFORE INSERT OR UPDATE ON crm_activity FOR EACH ROW EXECUTE FUNCTION crm_activity_guard();
CREATE TRIGGER crm_activity_no_delete BEFORE DELETE ON crm_activity FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_crm_activity_row_version BEFORE UPDATE ON crm_activity FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- One Owner alert per follow-up that is two days overdue. Safe to call as often as a list is opened.
CREATE FUNCTION raise_overdue_follow_ups(p_today date) RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  WITH late AS (
    UPDATE erp.crm_activity SET overdue_alerted_at = now()
     WHERE follow_up_on <= p_today - 2 AND follow_up_done_at IS NULL AND overdue_alerted_at IS NULL
     RETURNING id, customer_id, prospect_id, follow_up_on, follow_up_by)
  INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
  SELECT 'follow_up_overdue', 'crm_activity', l.id,
         format('%s has not followed up with %s: it was due on %s.', u.full_name, coalesce(c.legal_name, p.name), to_char(l.follow_up_on, 'DD Mon YYYY'))
    FROM late l JOIN erp.app_user u ON u.id = l.follow_up_by
    LEFT JOIN erp.customer c ON c.id = l.customer_id LEFT JOIN erp.prospect p ON p.id = l.prospect_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- -----------------------------------------------------------------------------
-- 6. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('sales_settings');
SELECT erp.enable_audit('mg_process');
SELECT erp.enable_audit('customer_sales_terms');
SELECT erp.enable_audit('customer_mg_rate');
SELECT erp.enable_audit('prospect');
SELECT erp.enable_audit('enquiry');
SELECT erp.enable_audit('enquiry_document', ARRAY['content']);
SELECT erp.enable_audit('crm_activity');

GRANT SELECT, INSERT, UPDATE ON sales_settings, mg_process, customer_sales_terms, prospect, enquiry, crm_activity TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON customer_mg_rate TO erp_app;
GRANT SELECT, INSERT ON enquiry_document TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE mg_process_id_seq, customer_mg_rate_id_seq, prospect_id_seq, enquiry_id_seq, enquiry_document_id_seq, crm_activity_id_seq TO erp_app;
