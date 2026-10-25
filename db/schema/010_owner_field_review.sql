-- =============================================================================
-- SUMAN STEELS ERP — Phase 2a2: master fields after the owner's review of 25 Oct 2026
--
--   1. Editable lists (customer categories, contact designations, vendor
--      types), changed on the Lists screen by holders of the new permission
--      master.list.manage (Owners, Accounts head). Entries are never deleted:
--      they are renamed or deactivated, and every change is in the activity log.
--   2. Customers: an optional category and sales person; overseas (export)
--      customers with a country, GST state code 96 and no GSTIN or PAN.
--   3. Addresses abroad: a country and a free postal code instead of the PIN.
--   4. Contacts: a designation from the list and a WhatsApp number.
--   5. Vendors: types from the list (several per vendor); MSME is information
--      only (no agreed days, no 15/45-day rule); transporters lose the
--      insurance and permit dates (T03 removed) and gain a list of vehicles.
--   6. Vendor bank accounts: bank name and branch; an optional copy of the
--      cancelled cheque or bank letter, kept in the database (PDF, JPG or PNG,
--      at most 5 MB, type checked on the file's content).
--   7. The activity log can record that a cheque copy was opened ("view").
--
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 0. Permission master.list.manage (docs/security/role_permissions.md)
-- -----------------------------------------------------------------------------
UPDATE permission SET sort_order = sort_order + 1 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'master.approve');
INSERT INTO permission (key, description, "group", sort_order)
SELECT 'master.list.manage', 'Add, rename or deactivate entries of the editable lists: customer categories, contact designations, vendor types',
       'Masters', sort_order + 1
  FROM permission WHERE key = 'master.approve';
INSERT INTO role_permission (role_id, permission_key)
SELECT id, 'master.list.manage' FROM role WHERE key IN ('owner', 'accounts_head');

-- -----------------------------------------------------------------------------
-- 1. Countries, and GST state code 96 for a foreign country
-- -----------------------------------------------------------------------------
INSERT INTO gst_state (code, name) VALUES ('96', 'Foreign country');

CREATE TABLE country (
  code  char(2) PRIMARY KEY CHECK (code ~ '^[A-Z]{2}$'),
  name  text NOT NULL UNIQUE
);
-- ISO 3166 countries and territories, English names.
INSERT INTO country (code, name) VALUES
  ('AD','Andorra'), ('AE','United Arab Emirates'), ('AF','Afghanistan'), ('AG','Antigua and Barbuda'), ('AI','Anguilla'), ('AL','Albania'),
  ('AM','Armenia'), ('AO','Angola'), ('AQ','Antarctica'), ('AR','Argentina'), ('AS','American Samoa'), ('AT','Austria'),
  ('AU','Australia'), ('AW','Aruba'), ('AX','Åland Islands'), ('AZ','Azerbaijan'), ('BA','Bosnia and Herzegovina'), ('BB','Barbados'),
  ('BD','Bangladesh'), ('BE','Belgium'), ('BF','Burkina Faso'), ('BG','Bulgaria'), ('BH','Bahrain'), ('BI','Burundi'),
  ('BJ','Benin'), ('BL','Saint Barthélemy'), ('BM','Bermuda'), ('BN','Brunei'), ('BO','Bolivia'), ('BQ','Caribbean Netherlands'),
  ('BR','Brazil'), ('BS','Bahamas'), ('BT','Bhutan'), ('BV','Bouvet Island'), ('BW','Botswana'), ('BY','Belarus'),
  ('BZ','Belize'), ('CA','Canada'), ('CC','Cocos (Keeling) Islands'), ('CD','Congo - Kinshasa'), ('CF','Central African Republic'), ('CG','Congo - Brazzaville'),
  ('CH','Switzerland'), ('CI','Côte d''Ivoire'), ('CK','Cook Islands'), ('CL','Chile'), ('CM','Cameroon'), ('CN','China'),
  ('CO','Colombia'), ('CR','Costa Rica'), ('CU','Cuba'), ('CV','Cape Verde'), ('CW','Curaçao'), ('CX','Christmas Island'),
  ('CY','Cyprus'), ('CZ','Czechia'), ('DE','Germany'), ('DJ','Djibouti'), ('DK','Denmark'), ('DM','Dominica'),
  ('DO','Dominican Republic'), ('DZ','Algeria'), ('EC','Ecuador'), ('EE','Estonia'), ('EG','Egypt'), ('EH','Western Sahara'),
  ('ER','Eritrea'), ('ES','Spain'), ('ET','Ethiopia'), ('FI','Finland'), ('FJ','Fiji'), ('FK','Falkland Islands'),
  ('FM','Micronesia'), ('FO','Faroe Islands'), ('FR','France'), ('GA','Gabon'), ('GB','United Kingdom'), ('GD','Grenada'),
  ('GE','Georgia'), ('GF','French Guiana'), ('GG','Guernsey'), ('GH','Ghana'), ('GI','Gibraltar'), ('GL','Greenland'),
  ('GM','Gambia'), ('GN','Guinea'), ('GP','Guadeloupe'), ('GQ','Equatorial Guinea'), ('GR','Greece'), ('GS','South Georgia and South Sandwich Islands'),
  ('GT','Guatemala'), ('GU','Guam'), ('GW','Guinea-Bissau'), ('GY','Guyana'), ('HK','Hong Kong'), ('HM','Heard and McDonald Islands'),
  ('HN','Honduras'), ('HR','Croatia'), ('HT','Haiti'), ('HU','Hungary'), ('ID','Indonesia'), ('IE','Ireland'),
  ('IL','Israel'), ('IM','Isle of Man'), ('IN','India'), ('IO','British Indian Ocean Territory'), ('IQ','Iraq'), ('IR','Iran'),
  ('IS','Iceland'), ('IT','Italy'), ('JE','Jersey'), ('JM','Jamaica'), ('JO','Jordan'), ('JP','Japan'),
  ('KE','Kenya'), ('KG','Kyrgyzstan'), ('KH','Cambodia'), ('KI','Kiribati'), ('KM','Comoros'), ('KN','Saint Kitts and Nevis'),
  ('KP','North Korea'), ('KR','South Korea'), ('KW','Kuwait'), ('KY','Cayman Islands'), ('KZ','Kazakhstan'), ('LA','Laos'),
  ('LB','Lebanon'), ('LC','Saint Lucia'), ('LI','Liechtenstein'), ('LK','Sri Lanka'), ('LR','Liberia'), ('LS','Lesotho'),
  ('LT','Lithuania'), ('LU','Luxembourg'), ('LV','Latvia'), ('LY','Libya'), ('MA','Morocco'), ('MC','Monaco'),
  ('MD','Moldova'), ('ME','Montenegro'), ('MF','Saint Martin'), ('MG','Madagascar'), ('MH','Marshall Islands'), ('MK','North Macedonia'),
  ('ML','Mali'), ('MM','Myanmar (Burma)'), ('MN','Mongolia'), ('MO','Macao'), ('MP','Northern Mariana Islands'), ('MQ','Martinique'),
  ('MR','Mauritania'), ('MS','Montserrat'), ('MT','Malta'), ('MU','Mauritius'), ('MV','Maldives'), ('MW','Malawi'),
  ('MX','Mexico'), ('MY','Malaysia'), ('MZ','Mozambique'), ('NA','Namibia'), ('NC','New Caledonia'), ('NE','Niger'),
  ('NF','Norfolk Island'), ('NG','Nigeria'), ('NI','Nicaragua'), ('NL','Netherlands'), ('NO','Norway'), ('NP','Nepal'),
  ('NR','Nauru'), ('NU','Niue'), ('NZ','New Zealand'), ('OM','Oman'), ('PA','Panama'), ('PE','Peru'),
  ('PF','French Polynesia'), ('PG','Papua New Guinea'), ('PH','Philippines'), ('PK','Pakistan'), ('PL','Poland'), ('PM','Saint Pierre and Miquelon'),
  ('PN','Pitcairn Islands'), ('PR','Puerto Rico'), ('PS','Palestinian Territories'), ('PT','Portugal'), ('PW','Palau'), ('PY','Paraguay'),
  ('QA','Qatar'), ('RE','Réunion'), ('RO','Romania'), ('RS','Serbia'), ('RU','Russia'), ('RW','Rwanda'),
  ('SA','Saudi Arabia'), ('SB','Solomon Islands'), ('SC','Seychelles'), ('SD','Sudan'), ('SE','Sweden'), ('SG','Singapore'),
  ('SH','Saint Helena'), ('SI','Slovenia'), ('SJ','Svalbard and Jan Mayen'), ('SK','Slovakia'), ('SL','Sierra Leone'), ('SM','San Marino'),
  ('SN','Senegal'), ('SO','Somalia'), ('SR','Suriname'), ('SS','South Sudan'), ('ST','São Tomé and Príncipe'), ('SV','El Salvador'),
  ('SX','Sint Maarten'), ('SY','Syria'), ('SZ','Eswatini'), ('TC','Turks and Caicos Islands'), ('TD','Chad'), ('TF','French Southern Territories'),
  ('TG','Togo'), ('TH','Thailand'), ('TJ','Tajikistan'), ('TK','Tokelau'), ('TL','Timor-Leste'), ('TM','Turkmenistan'),
  ('TN','Tunisia'), ('TO','Tonga'), ('TR','Türkiye'), ('TT','Trinidad and Tobago'), ('TV','Tuvalu'), ('TW','Taiwan'),
  ('TZ','Tanzania'), ('UA','Ukraine'), ('UG','Uganda'), ('UM','U.S. Outlying Islands'), ('US','United States'), ('UY','Uruguay'),
  ('UZ','Uzbekistan'), ('VA','Vatican City'), ('VC','Saint Vincent and Grenadines'), ('VE','Venezuela'), ('VG','British Virgin Islands'), ('VI','U.S. Virgin Islands'),
  ('VN','Vietnam'), ('VU','Vanuatu'), ('WF','Wallis and Futuna'), ('WS','Samoa'), ('YE','Yemen'), ('YT','Mayotte'),
  ('ZA','South Africa'), ('ZM','Zambia'), ('ZW','Zimbabwe');

-- -----------------------------------------------------------------------------
-- 2. Editable lists
-- -----------------------------------------------------------------------------
-- "uses" says where a vendor type may be used once those documents exist:
--   material_purchase (PO, GRN, purchase bill), job_work, freight, broker, expense (expense bills).
-- The Transporter type carries system_key 'transporter': the Transporters list,
-- freight contracts and vehicles work off it, so it can be renamed but never
-- deactivated, and it is always used for freight.
CREATE TABLE list_entry (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  list           text NOT NULL CHECK (list IN ('customer_category', 'contact_designation', 'vendor_type')),
  name           text NOT NULL CHECK (btrim(name) <> '' AND name = btrim(name) AND length(name) <= 80),
  uses           text[] NOT NULL DEFAULT '{}',
  system_key     text UNIQUE,
  sort_order     integer NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  status_reason  text,
  created_by     bigint REFERENCES app_user,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT list_entry_uses CHECK (uses <@ ARRAY['material_purchase', 'job_work', 'freight', 'broker', 'expense']::text[]
                                    AND (list = 'vendor_type') = (cardinality(uses) > 0)),
  CONSTRAINT list_entry_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> '')
);
-- The same name twice in one list is refused, whatever the case.
CREATE UNIQUE INDEX list_entry_name_uq ON list_entry (list, lower(name));
CREATE TRIGGER list_entry_no_delete BEFORE DELETE ON list_entry FOR EACH ROW EXECUTE FUNCTION forbid_delete();

INSERT INTO list_entry (list, name, uses, system_key, sort_order) VALUES
  ('customer_category', 'Die & Mould maker', '{}', NULL, 1),
  ('customer_category', 'OEM', '{}', NULL, 2),
  ('customer_category', 'Forging', '{}', NULL, 3),
  ('customer_category', 'Trader', '{}', NULL, 4),
  ('customer_category', 'Machine manufacturer', '{}', NULL, 5),
  ('customer_category', 'Defence', '{}', NULL, 6),
  ('customer_category', 'Government company', '{}', NULL, 7),
  ('contact_designation', 'Owner', '{}', NULL, 1),
  ('contact_designation', 'Purchase', '{}', NULL, 2),
  ('contact_designation', 'Accounts', '{}', NULL, 3),
  ('contact_designation', 'Stores', '{}', NULL, 4),
  ('contact_designation', 'Sales', '{}', NULL, 5),
  ('contact_designation', 'Quality', '{}', NULL, 6),
  ('contact_designation', 'Other', '{}', NULL, 7),
  ('vendor_type', 'Supplier', '{material_purchase}', NULL, 1),
  ('vendor_type', 'Machining & Grinding', '{job_work}', NULL, 2),
  ('vendor_type', 'Transporter', '{freight}', 'transporter', 3),
  ('vendor_type', 'Broker', '{broker}', NULL, 4),
  ('vendor_type', 'Office supplies', '{expense}', NULL, 5),
  ('vendor_type', 'Maintenance', '{expense}', NULL, 6);

-- An entry's id by list and name (case-insensitive), for fixtures and tests.
CREATE FUNCTION list_entry_id(p_list text, p_name text) RETURNS bigint LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT id FROM erp.list_entry WHERE list = p_list AND lower(name) = lower(btrim(p_name))
$$;

CREATE FUNCTION transporter_type_id() RETURNS bigint LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT id FROM erp.list_entry WHERE system_key = 'transporter'
$$;

-- Who may change a list (second line of defence), and the Transporter type stays.
CREATE FUNCTION list_entry_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  PERFORM erp.require_actor('master.list.manage', 'change the editable lists');
  IF TG_OP = 'UPDATE' THEN
    IF NEW.list IS DISTINCT FROM OLD.list OR NEW.system_key IS DISTINCT FROM OLD.system_key THEN
      RAISE EXCEPTION 'An entry stays in its own list' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.system_key = 'transporter' AND (NOT NEW.is_active OR NOT ('freight' = ANY (NEW.uses))) THEN
      RAISE EXCEPTION 'The Transporter type runs the Transporters list, freight contracts and vehicles: it can be renamed, but it stays active and used for freight'
        USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER list_entry_guard BEFORE INSERT OR UPDATE ON list_entry FOR EACH ROW EXECUTE FUNCTION list_entry_guard();

-- A chosen entry belongs to the right list and, when newly chosen, is active.
-- An entry deactivated later stays on the records that already carry it.
CREATE FUNCTION list_entry_choice(p_id bigint, p_old bigint, p_list text, p_what text) RETURNS void LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF p_id IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.list_entry WHERE id = p_id AND list = p_list) THEN
    RAISE EXCEPTION 'Choose a % from its list', p_what USING ERRCODE = 'check_violation';
  END IF;
  IF p_id IS DISTINCT FROM p_old AND NOT EXISTS (SELECT 1 FROM erp.list_entry WHERE id = p_id AND is_active) THEN
    RAISE EXCEPTION 'This % is no longer in use: choose an active one', p_what USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Customers: category, sales person, overseas (export)
-- -----------------------------------------------------------------------------
ALTER TABLE customer
  ADD COLUMN category_id     bigint REFERENCES list_entry,
  ADD COLUMN sales_person_id bigint REFERENCES app_user,
  ADD COLUMN is_overseas     boolean NOT NULL DEFAULT false,
  ADD COLUMN country_code    char(2) REFERENCES country,
  DROP CONSTRAINT customer_gstin_or_unregistered,
  -- Exactly one of: a GSTIN, Unregistered, Overseas.
  ADD CONSTRAINT customer_registration CHECK (num_nonnulls(gstin) + is_unregistered::int + is_overseas::int = 1),
  -- Overseas: no PAN, GST state code 96, a foreign country. Others: an Indian state, no country.
  ADD CONSTRAINT customer_overseas CHECK (CASE WHEN is_overseas THEN pan IS NULL AND state_code = '96' AND country_code IS NOT NULL AND country_code <> 'IN'
                                               ELSE country_code IS NULL AND state_code <> '96' END);

CREATE FUNCTION customer_choice_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE old_cat bigint; old_sp bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN old_cat := OLD.category_id; old_sp := OLD.sales_person_id; END IF;
  PERFORM erp.list_entry_choice(NEW.category_id, old_cat, 'customer_category', 'customer category');
  IF NEW.sales_person_id IS NOT NULL AND NEW.sales_person_id IS DISTINCT FROM old_sp
     AND NOT EXISTS (SELECT 1 FROM erp.app_user WHERE id = NEW.sales_person_id AND is_active) THEN
    RAISE EXCEPTION 'The sales person must be an active ERP user' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.is_overseas IS DISTINCT FROM OLD.is_overseas OR NEW.country_code IS DISTINCT FROM OLD.country_code) THEN
    RAISE EXCEPTION 'An overseas customer''s country is not changed: add the customer again and mark this one "Replaced by"'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_choice_guard BEFORE INSERT OR UPDATE ON customer FOR EACH ROW EXECUTE FUNCTION customer_choice_guard();

-- -----------------------------------------------------------------------------
-- 4. Addresses abroad: a country and a free postal code instead of the PIN
-- -----------------------------------------------------------------------------
ALTER TABLE address
  ADD COLUMN country_code char(2) REFERENCES country,
  ADD COLUMN postal_code  text,
  ALTER COLUMN pincode DROP NOT NULL,
  ADD CONSTRAINT address_india_or_abroad CHECK (
    (country_code IS NULL AND pincode IS NOT NULL AND postal_code IS NULL AND state_code <> '96')
    OR (country_code IS NOT NULL AND country_code <> 'IN' AND pincode IS NULL AND state_code = '96'
        AND (postal_code IS NULL OR (btrim(postal_code) <> '' AND length(postal_code) <= 20))));

-- An overseas customer's addresses are abroad; every other address is in India.
CREATE FUNCTION address_country_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE abroad boolean;
BEGIN
  IF NEW.customer_site_id IS NOT NULL THEN
    SELECT c.is_overseas INTO abroad FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE s.id = NEW.customer_site_id;
  ELSE
    abroad := false;
  END IF;
  IF coalesce(abroad, false) <> (NEW.country_code IS NOT NULL) THEN
    RAISE EXCEPTION '%', CASE WHEN abroad THEN 'An overseas customer''s address is abroad: choose its country'
                              ELSE 'This address is in India: give its state and PIN code' END
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER address_country_guard BEFORE INSERT OR UPDATE OF country_code, customer_site_id, vendor_id ON address
  FOR EACH ROW EXECUTE FUNCTION address_country_guard();

-- -----------------------------------------------------------------------------
-- 5. Contacts: designation from the list (the free-text column goes)
-- -----------------------------------------------------------------------------
ALTER TABLE contact ADD COLUMN designation_id bigint REFERENCES list_entry;
UPDATE contact c SET designation_id = coalesce(list_entry_id('contact_designation', c.designation), list_entry_id('contact_designation', 'Other'))
 WHERE btrim(coalesce(c.designation, '')) <> '';
ALTER TABLE contact DROP COLUMN designation;

CREATE FUNCTION contact_choice_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  PERFORM erp.list_entry_choice(NEW.designation_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.designation_id END, 'contact_designation', 'designation');
  RETURN NEW;
END $$;
CREATE TRIGGER contact_choice_guard BEFORE INSERT OR UPDATE OF designation_id ON contact FOR EACH ROW EXECUTE FUNCTION contact_choice_guard();

-- -----------------------------------------------------------------------------
-- 6. Vendor types from the list (owner's mapping of 25 Oct 2026)
-- -----------------------------------------------------------------------------
ALTER TABLE vendor ADD COLUMN type_ids bigint[];
UPDATE vendor v SET type_ids = (
  SELECT array_agg(DISTINCT list_entry_id('vendor_type', CASE r WHEN 'supplier' THEN 'Supplier' WHEN 'transporter' THEN 'Transporter' WHEN 'broker' THEN 'Broker'
                                                              ELSE 'Machining & Grinding' END))   -- machining, grinding, heat_treatment
    FROM unnest(v.roles) AS r);
ALTER TABLE vendor
  ALTER COLUMN type_ids SET NOT NULL,
  ADD CONSTRAINT vendor_types_given CHECK (cardinality(type_ids) > 0 AND array_position(type_ids, NULL) IS NULL),
  -- A vendor is in India (export customers only, for now).
  ADD CONSTRAINT vendor_in_india CHECK (state_code <> '96');
CREATE INDEX vendor_type_ids_ix ON vendor USING gin (type_ids);

CREATE FUNCTION vendor_types_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(NEW.type_ids) AS t
              WHERE NOT EXISTS (SELECT 1 FROM erp.list_entry e WHERE e.id = t AND e.list = 'vendor_type')) THEN
    RAISE EXCEPTION 'Choose the vendor types from the list' USING ERRCODE = 'check_violation';
  END IF;
  IF cardinality(NEW.type_ids) <> (SELECT count(DISTINCT t) FROM unnest(NEW.type_ids) AS t) THEN
    RAISE EXCEPTION 'A vendor type is given twice' USING ERRCODE = 'check_violation';
  END IF;
  -- A type newly given to the vendor must be active; one it already had may stay after it is deactivated.
  IF EXISTS (SELECT 1 FROM unnest(NEW.type_ids) AS t JOIN erp.list_entry e ON e.id = t
              WHERE NOT e.is_active AND (TG_OP = 'INSERT' OR NOT (t = ANY (OLD.type_ids)))) THEN
    RAISE EXCEPTION 'This vendor type is no longer in use: choose an active one' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vendor_types_guard BEFORE INSERT OR UPDATE OF type_ids ON vendor FOR EACH ROW EXECUTE FUNCTION vendor_types_guard();

CREATE FUNCTION vendor_is_transporter(p_vendor bigint) RETURNS boolean LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT EXISTS (SELECT 1 FROM erp.vendor WHERE id = p_vendor AND erp.transporter_type_id() = ANY (type_ids))
$$;

-- V05: freight contracts, a preferred transporter and vehicles need the Transporter type.
CREATE OR REPLACE FUNCTION check_transporter_role() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF NOT erp.vendor_is_transporter(NEW.transporter_id) THEN
    RAISE EXCEPTION 'Vendor % is not a transporter', NEW.transporter_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_preferred_transporter() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF NEW.preferred_transporter_id IS NOT NULL AND NOT erp.vendor_is_transporter(NEW.preferred_transporter_id) THEN
    RAISE EXCEPTION 'Preferred transporter must be a vendor with the transporter type'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE vendor DROP COLUMN roles;   -- its check and index go with it

-- -----------------------------------------------------------------------------
-- 7. MSME is information only (owner, 25 Oct 2026); transporter papers removed (T03)
-- -----------------------------------------------------------------------------
ALTER TABLE vendor
  DROP COLUMN msme_protected,
  DROP COLUMN msme_agreed_days,     -- its two checks go with it
  DROP COLUMN insurance_valid_to,
  DROP COLUMN permit_valid_to;

-- -----------------------------------------------------------------------------
-- 8. Vehicles of a transporter (picked on GRN and challan in later phases)
-- -----------------------------------------------------------------------------
CREATE TABLE vendor_vehicle (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vendor_id          bigint NOT NULL REFERENCES vendor,
  -- Indian format, without spaces: MH04AB1234, DL1CAB1234, or the Bharat series 22BH1234AB.
  vehicle_no         text NOT NULL CHECK (vehicle_no ~ '^([A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{4}|[0-9]{2}BH[0-9]{4}[A-Z]{1,2})$'),
  vehicle_type       text NOT NULL CHECK (btrim(vehicle_type) <> '' AND length(vehicle_type) <= 60),
  is_active          boolean NOT NULL DEFAULT true,
  deactivated_reason text,
  created_by         bigint REFERENCES app_user,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicle_deactivated_reason CHECK (is_active OR btrim(coalesce(deactivated_reason, '')) <> '')
);
-- One active record per vehicle number.
CREATE UNIQUE INDEX vendor_vehicle_active_uq ON vendor_vehicle (vehicle_no) WHERE is_active;
CREATE INDEX vendor_vehicle_vendor_ix ON vendor_vehicle (vendor_id);
CREATE TRIGGER vendor_vehicle_no_delete BEFORE DELETE ON vendor_vehicle FOR EACH ROW EXECUTE FUNCTION forbid_delete();

CREATE FUNCTION vendor_vehicle_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.vendor_id, NEW.vehicle_no, NEW.vehicle_type) IS DISTINCT FROM (OLD.vendor_id, OLD.vehicle_no, OLD.vehicle_type) THEN
    RAISE EXCEPTION 'A vehicle is not edited: deactivate it and add it again' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NOT OLD.is_active AND NEW.is_active THEN
    RAISE EXCEPTION 'A deactivated vehicle is added again as a new vehicle' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NOT erp.vendor_is_transporter(NEW.vendor_id) THEN
    RAISE EXCEPTION 'Vehicles are only for a vendor with the Transporter type' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vendor_vehicle_guard BEFORE INSERT OR UPDATE ON vendor_vehicle FOR EACH ROW EXECUTE FUNCTION vendor_vehicle_guard();

-- -----------------------------------------------------------------------------
-- 9. Bank accounts: bank name and branch; a copy of the cancelled cheque
-- -----------------------------------------------------------------------------
ALTER TABLE vendor_bank_account ADD COLUMN bank_name text, ADD COLUMN branch text;
UPDATE vendor_bank_account SET bank_name = 'Not recorded (entered before 25 Oct 2026)', branch = 'Not recorded';
ALTER TABLE vendor_bank_account
  ALTER COLUMN bank_name SET NOT NULL,
  ALTER COLUMN branch SET NOT NULL,
  ADD CONSTRAINT bank_name_given CHECK (btrim(bank_name) <> '' AND length(bank_name) <= 100),
  ADD CONSTRAINT bank_branch_given CHECK (btrim(branch) <> '' AND length(branch) <= 100);

-- V08: as in 005, plus the bank name and branch never change.
CREATE OR REPLACE FUNCTION vendor_bank_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending' AND erp.actor_id() IS NOT NULL THEN
      RAISE EXCEPTION 'A new bank account always starts as pending approval' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.vendor_id, NEW.account_number, NEW.ifsc, NEW.account_name, NEW.bank_name, NEW.branch)
     IS DISTINCT FROM (OLD.vendor_id, OLD.account_number, OLD.ifsc, OLD.account_name, OLD.bank_name, OLD.branch) THEN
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

-- The copy is optional (owner, 25 Oct 2026). Kept in the database, so it is in
-- every backup. Never changed, never deleted; a better copy is attached again.
CREATE TABLE vendor_bank_document (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bank_account_id  bigint NOT NULL REFERENCES vendor_bank_account,
  file_name        text NOT NULL CHECK (btrim(file_name) <> '' AND length(file_name) <= 255),
  content_type     text NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  content          bytea NOT NULL,
  size_bytes       integer GENERATED ALWAYS AS (octet_length(content)) STORED,
  uploaded_by      bigint NOT NULL REFERENCES app_user,
  uploaded_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_document_size CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  -- The type is read from the file's first bytes, never from its name.
  CONSTRAINT bank_document_content CHECK (
       (content_type = 'application/pdf' AND substring(content FROM 1 FOR 5) = '\x255044462d'::bytea)
    OR (content_type = 'image/png'       AND substring(content FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea)
    OR (content_type = 'image/jpeg'      AND substring(content FROM 1 FOR 3) = '\xffd8ff'::bytea))
);
CREATE INDEX vendor_bank_document_account_ix ON vendor_bank_document (bank_account_id);
CREATE TRIGGER vendor_bank_document_no_delete BEFORE DELETE ON vendor_bank_document FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER vendor_bank_document_no_change BEFORE UPDATE ON vendor_bank_document FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- -----------------------------------------------------------------------------
-- 10. "Used on a document" ignores the masters' own new parts
-- -----------------------------------------------------------------------------
-- As in 006, with vehicles and cheque copies counted as part of the vendor,
-- not as documents (a vehicle never stops a GSTIN correction).
CREATE OR REPLACE FUNCTION party_in_use(p_kind text, p_id bigint) RETURNS text LANGUAGE plpgsql STABLE SET search_path = erp, public AS $$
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
                               'vendor_bank_account', 'freight_contract', 'tally_ledger', 'vendor_vehicle', 'vendor_bank_document')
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

-- -----------------------------------------------------------------------------
-- 11. The activity log records who opened a cheque copy
-- -----------------------------------------------------------------------------
ALTER TABLE activity_log DROP CONSTRAINT activity_log_action_check,
  ADD CONSTRAINT activity_log_action_check CHECK (action IN ('insert', 'update', 'delete', 'view'));

-- -----------------------------------------------------------------------------
-- 12. Privileges and the activity log (a file's bytes are never logged)
-- -----------------------------------------------------------------------------
GRANT SELECT ON country TO erp_app;
GRANT SELECT, INSERT, UPDATE ON list_entry, vendor_vehicle, vendor_bank_document TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE list_entry_id_seq, vendor_vehicle_id_seq, vendor_bank_document_id_seq TO erp_app;
SELECT enable_audit('list_entry');
SELECT enable_audit('vendor_vehicle');
SELECT enable_audit('vendor_bank_document', ARRAY['content']);
