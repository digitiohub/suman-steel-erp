-- =============================================================================
-- SUMAN STEELS ERP — Masters schema
-- DRAFT 1 · 3 Oct 2026 · PostgreSQL 16 · for review (not yet applied anywhere)
--
-- Every table and rule below traces to a numbered rule in
-- docs/blueprint/Masters.md (C = customers, V = vendors, T = transporters,
-- P = products, G = tax). Rules still "awaiting re-confirmation" by the owner
-- were marked [PENDING …] until the owner re-confirmed them; all are now confirmed (6 Oct 2026).
--
-- What the database itself guarantees (defence in depth — the server checks
-- the same things first and gives friendly messages):
--   * codes are automatic, unique, never reused and never changed   (C01 V01 T02 P01)
--   * masters are never deleted, only deactivated                     (C15)
--   * GSTIN format + check digit; state and PAN must agree with it    (C05 V03)
--   * duplicates refused (GSTIN, plant name, product size)            (C06 V04 T02 P02)
--   * a customer cannot exist without a plant and a billing address   (C04)
--   * GST rate periods and freight contract periods cannot overlap    (G04 T06)
--   * a vendor bank account is approved by a different person         (V08)
--   * charges are locked once the CA confirms them                     (G08)
--
-- What the SERVER enforces (needs the logged-in user's role, so it cannot
-- live in a table check): who may approve, Owner-only actions, alerts by
-- WhatsApp/email. Users, roles, audit trail, financial years and document
-- numbering belong to Phase 1 (Foundation); app_user below is a stub.
-- =============================================================================

-- No BEGIN/COMMIT in this file: the migration runner (db/src/migrate.ts) wraps
-- each schema file in one transaction together with its record in
-- erp.schema_migration, so a file is either applied and recorded, or neither.

CREATE EXTENSION IF NOT EXISTS btree_gist;   -- for "no overlapping periods"
CREATE EXTENSION IF NOT EXISTS citext;       -- case-insensitive email

CREATE SCHEMA IF NOT EXISTS erp;
SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 0. Stubs and reference lists
-- -----------------------------------------------------------------------------

-- Phase 1 replaces this with real logins, two-step verification and roles.
CREATE TABLE app_user (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  full_name  text    NOT NULL,
  role       text    NOT NULL CHECK (role IN
               ('owner','accounts_head','purchase_head','manager','purchase',
                'stores','sales','accounts','qc','viewer')),
  is_active  boolean NOT NULL DEFAULT true
);

-- GST state codes (first two digits of every GSTIN).
CREATE TABLE gst_state (
  code  char(2) PRIMARY KEY CHECK (code ~ '^[0-9]{2}$'),
  name  text    NOT NULL UNIQUE
);

INSERT INTO gst_state (code, name) VALUES
 ('01','Jammu and Kashmir'),('02','Himachal Pradesh'),('03','Punjab'),('04','Chandigarh'),
 ('05','Uttarakhand'),('06','Haryana'),('07','Delhi'),('08','Rajasthan'),('09','Uttar Pradesh'),
 ('10','Bihar'),('11','Sikkim'),('12','Arunachal Pradesh'),('13','Nagaland'),('14','Manipur'),
 ('15','Mizoram'),('16','Tripura'),('17','Meghalaya'),('18','Assam'),('19','West Bengal'),
 ('20','Jharkhand'),('21','Odisha'),('22','Chhattisgarh'),('23','Madhya Pradesh'),('24','Gujarat'),
 ('25','Daman and Diu (old code)'),('26','Dadra and Nagar Haveli and Daman and Diu'),
 ('27','Maharashtra'),('28','Andhra Pradesh (old code)'),('29','Karnataka'),('30','Goa'),
 ('31','Lakshadweep'),('32','Kerala'),('33','Tamil Nadu'),('34','Puducherry'),
 ('35','Andaman and Nicobar Islands'),('36','Telangana'),('37','Andhra Pradesh'),('38','Ladakh'),
 ('97','Other Territory'),('99','Centre Jurisdiction');

-- GSTIN: 15 characters, state + PAN + entity + 'Z'(usually) + check digit.  (C05 V03 T02)
CREATE FUNCTION gstin_is_valid(g text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
  cs constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  s int := 0; p int;
BEGIN
  IF g !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z][0-9A-Z][0-9A-Z]$' THEN
    RETURN false;
  END IF;
  FOR i IN 1..14 LOOP
    p := (strpos(cs, substr(g, i, 1)) - 1) * (CASE WHEN i % 2 = 1 THEN 1 ELSE 2 END);
    s := s + (p / 36) + (p % 36);
  END LOOP;
  RETURN substr(cs, ((36 - (s % 36)) % 36) + 1, 1) = substr(g, 15, 1);
END $$;

CREATE FUNCTION pan_is_valid(p text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT p ~ '^[A-Z]{5}[0-9]{4}[A-Z]$' $$;

-- Round-off: nearest rupee, 50 paise and above rounds up.            (G13)
CREATE FUNCTION round_off(amount numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT round(amount, 0) - amount $$;

-- -----------------------------------------------------------------------------
-- 1. Our company, Tally ledgers, HSN/SAC, GST, charges                (G01–G14)
-- -----------------------------------------------------------------------------

-- Masters (customers, vendors, products) are shared across companies;
-- each company has its own Tally ledgers.  [OPEN QUESTION Q1 in the doc]
CREATE TABLE company (
  id          smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  gstin       text NOT NULL UNIQUE CHECK (gstin_is_valid(gstin)),
  state_code  char(2) GENERATED ALWAYS AS (left(gstin, 2)) STORED REFERENCES gst_state,   -- G01
  round_off_ledger_id bigint                                                            -- G13, FK below
);

CREATE TABLE tally_ledger (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id   smallint NOT NULL REFERENCES company,
  name         text NOT NULL CHECK (btrim(name) <> ''),
  tally_group  text NOT NULL                     -- e.g. Sundry Debtors, Duties & Taxes
);
CREATE UNIQUE INDEX tally_ledger_name_uq ON tally_ledger (company_id, lower(name));

ALTER TABLE company ADD CONSTRAINT company_round_off_ledger_fk
  FOREIGN KEY (round_off_ledger_id) REFERENCES tally_ledger;

CREATE TABLE hsn_code (                                                -- G04
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code         text NOT NULL UNIQUE,
  kind         text NOT NULL CHECK (kind IN ('HSN','SAC')),
  description  text NOT NULL,
  status       text NOT NULL DEFAULT 'provisional' CHECK (status IN ('provisional','verified')),
  verified_by  bigint REFERENCES app_user,
  verified_at  timestamptz,
  CHECK ((kind = 'HSN' AND code ~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$')
      OR (kind = 'SAC' AND code ~ '^[0-9]{6}$')),
  CHECK (status = 'provisional' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL))
);

-- A rate change is a new dated row; periods for one code never overlap.   (G04 G05)
CREATE TABLE hsn_rate (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hsn_id     bigint NOT NULL REFERENCES hsn_code,
  gst_rate   numeric(5,2) NOT NULL
             CHECK (gst_rate IN (0, 0.10, 0.25, 1.50, 3, 5, 12, 18, 28, 40)),
  effective  daterange NOT NULL CHECK (NOT isempty(effective) AND lower(effective) IS NOT NULL),
  EXCLUDE USING gist (hsn_id WITH =, effective WITH &&)
);

-- GST rate on a date (G05, G06): NULL means "unresolved" → posting refused.
CREATE FUNCTION gst_rate_on(p_hsn bigint, p_date date) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT r.gst_rate FROM hsn_rate r JOIN hsn_code h ON h.id = r.hsn_id
   WHERE r.hsn_id = p_hsn AND r.effective @> p_date AND h.status = 'verified'
$$;

CREATE TABLE tally_stock_item (                                        -- P14
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  smallint NOT NULL REFERENCES company,
  name        text NOT NULL,
  hsn_id      bigint NOT NULL REFERENCES hsn_code,
  unit        text NOT NULL CHECK (unit IN ('kg','pcs','nos','mtr','set'))
);
CREATE UNIQUE INDEX tally_stock_item_name_uq ON tally_stock_item (company_id, lower(name));

-- Each GST/TDS/round-off head mapped to its Tally ledger once and confirmed.  (G09 G12)
CREATE TABLE tax_ledger_map (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id    smallint NOT NULL REFERENCES company,
  tax_head      text NOT NULL CHECK (tax_head IN
                  ('CGST_INPUT','SGST_INPUT','IGST_INPUT','CGST_OUTPUT','SGST_OUTPUT','IGST_OUTPUT',
                   'RCM_CGST','RCM_SGST','RCM_IGST','TDS_PAYABLE','TCS_PAYABLE',
                   'FREIGHT_INWARD','ROUND_OFF')),
  gst_rate      numeric(5,2),                       -- NULL when the head is not rate-wise
  ledger_id     bigint NOT NULL REFERENCES tally_ledger,
  confirmed_by  bigint REFERENCES app_user,
  confirmed_at  timestamptz,
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL))
);
CREATE UNIQUE INDEX tax_ledger_map_uq ON tax_ledger_map (company_id, tax_head, coalesce(gst_rate, -1));

CREATE TABLE charge (                                                  -- G07 G08 G10 G11
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                text NOT NULL UNIQUE,
  name                text NOT NULL,
  sac_id              bigint NOT NULL REFERENCES hsn_code,
  applies_to          text NOT NULL CHECK (applies_to IN ('purchase','sales','both')),
  add_to_landed_cost  boolean NOT NULL DEFAULT true,   -- Purchase F01
  itc_blocked         boolean NOT NULL DEFAULT false,  -- G11/F02: such bills are expense bills; CA decides which
  reverse_charge      boolean NOT NULL DEFAULT false,  -- G10: CA decides
  is_active           boolean NOT NULL DEFAULT true,
  confirmed_by        bigint REFERENCES app_user,      -- G08: once confirmed, locked
  confirmed_at        timestamptz,
  CHECK ((confirmed_by IS NULL) = (confirmed_at IS NULL))
);

-- -----------------------------------------------------------------------------
-- 2. Customers and their plants                                       (C01–C17)
-- -----------------------------------------------------------------------------

CREATE SEQUENCE customer_code_seq;

CREATE TABLE customer (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code               text NOT NULL UNIQUE
                     DEFAULT 'C-' || lpad(nextval('erp.customer_code_seq')::text, 5, '0'),  -- C01
  legal_name         text NOT NULL CHECK (btrim(legal_name) <> ''),                          -- C04
  is_unregistered    boolean NOT NULL DEFAULT false,
  gstin              text,
  pan                text,
  state_code         char(2) NOT NULL REFERENCES gst_state,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','blocked')),  -- C07
  status_reason      text,
  credit_hold        boolean NOT NULL DEFAULT false,                                          -- C08
  credit_hold_reason text,
  credit_hold_by     bigint REFERENCES app_user,
  credit_hold_at     timestamptz,
  preferred_transporter_id bigint,                                                            -- C17, FK below
  created_by         bigint REFERENCES app_user,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customer_gstin_or_unregistered CHECK (is_unregistered = (gstin IS NULL)),       -- C04
  CONSTRAINT customer_gstin_valid  CHECK (gstin IS NULL OR gstin_is_valid(gstin)),            -- C05
  CONSTRAINT customer_state_from_gstin CHECK (gstin IS NULL OR state_code = left(gstin, 2)),
  CONSTRAINT customer_pan_from_gstin   CHECK (gstin IS NULL OR pan = substr(gstin, 3, 10)),
  CONSTRAINT customer_pan_valid    CHECK (pan IS NULL OR pan_is_valid(pan)),
  CONSTRAINT customer_status_reason CHECK (status = 'active' OR btrim(coalesce(status_reason,'')) <> ''),
  CONSTRAINT customer_hold_reason  CHECK (NOT credit_hold OR btrim(coalesce(credit_hold_reason,'')) <> '')
);
-- One customer = one GSTIN.
CREATE UNIQUE INDEX customer_gstin_uq ON customer (gstin) WHERE gstin IS NOT NULL;
-- Same PAN in other states links the company's GSTINs for group outstanding.
CREATE INDEX customer_pan_ix ON customer (pan) WHERE pan IS NOT NULL;
CREATE INDEX customer_name_ix ON customer (lower(legal_name));

-- A plant (site) under one customer. Every customer has at least one ("Main").
-- Documents point at the plant, so each plant has its own addresses, contact,
-- credit terms and (optionally) its own Tally ledger.
CREATE TABLE customer_site (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id   bigint   NOT NULL REFERENCES customer,
  site_no       smallint NOT NULL CHECK (site_no BETWEEN 1 AND 99),      -- shown as C-00045/01
  plant_name    text     NOT NULL CHECK (btrim(plant_name) <> ''),
  is_active     boolean  NOT NULL DEFAULT true,
  credit_basis  text     NOT NULL CHECK (credit_basis IN ('credit','advance')),   -- C04 C10
  credit_days   smallint CHECK (credit_days BETWEEN 1 AND 365),
  credit_limit  numeric(14,2) CHECK (credit_limit > 0),                          -- C09
  no_limit      boolean  NOT NULL DEFAULT false,
  no_limit_approved_by bigint REFERENCES app_user,                                -- Owner only (server)
  UNIQUE (customer_id, site_no),
  CONSTRAINT site_credit_days CHECK ((credit_basis = 'advance' AND credit_days IS NULL)
                                  OR (credit_basis = 'credit'  AND credit_days IS NOT NULL)),
  CONSTRAINT site_no_limit    CHECK (NOT (no_limit AND credit_limit IS NOT NULL)),
  CONSTRAINT site_no_limit_by CHECK (NOT no_limit OR no_limit_approved_by IS NOT NULL)
);
-- Same GSTIN + same plant name is refused.
CREATE UNIQUE INDEX customer_site_name_uq ON customer_site (customer_id, lower(btrim(plant_name)));

-- -----------------------------------------------------------------------------
-- 3. Vendors (suppliers, job-work vendors, transporters, brokers)     (V01–V12, T01–T04)
-- -----------------------------------------------------------------------------
-- Transporters are vendors with the 'transporter' role, because their bills
-- become payables in Vendor Payments (T04).  [OPEN QUESTION Q2 in the doc]

CREATE SEQUENCE vendor_code_seq;

CREATE TABLE vendor (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                text NOT NULL UNIQUE
                      DEFAULT 'V-' || lpad(nextval('erp.vendor_code_seq')::text, 5, '0'),  -- V01 T02
  legal_name          text NOT NULL CHECK (btrim(legal_name) <> ''),
  roles               text[] NOT NULL,                                                      -- V03 V05
  is_unregistered     boolean NOT NULL DEFAULT false,
  gstin               text,
  pan                 text,
  state_code          char(2) NOT NULL REFERENCES gst_state,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','blocked')),  -- V06
  status_reason       text,
  credit_days         smallint NOT NULL DEFAULT 0 CHECK (credit_days BETWEEN 0 AND 365),   -- V07
  purchase_hold       boolean NOT NULL DEFAULT false,                                       -- V09
  purchase_hold_reason text,
  payment_hold        boolean NOT NULL DEFAULT false,
  payment_hold_reason text,
  -- MSME (V11)
  msme_udyam          text CHECK (msme_udyam ~ '^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$'),
  msme_size           text CHECK (msme_size IN ('micro','small','medium')),
  msme_activity       text CHECK (msme_activity IN ('manufacturing','services','trading')),
  msme_agreed_days    smallint CHECK (msme_agreed_days BETWEEN 1 AND 45),   -- written agreement
  msme_protected      boolean GENERATED ALWAYS AS (
                        coalesce(msme_size IN ('micro','small')
                             AND msme_activity IN ('manufacturing','services'), false)) STORED,
  -- Transporter papers (T03): a gentle warning only, never a block.
  insurance_valid_to  date,
  permit_valid_to     date,
  created_by          bigint REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_roles_valid CHECK (cardinality(roles) > 0 AND roles <@ ARRAY
              ['supplier','machining','grinding','heat_treatment','transporter','broker']::text[]),
  CONSTRAINT vendor_gstin_or_unregistered CHECK (is_unregistered = (gstin IS NULL)),
  CONSTRAINT vendor_gstin_valid  CHECK (gstin IS NULL OR gstin_is_valid(gstin)),
  CONSTRAINT vendor_state_from_gstin CHECK (gstin IS NULL OR state_code = left(gstin, 2)),
  CONSTRAINT vendor_pan_from_gstin   CHECK (gstin IS NULL OR pan = substr(gstin, 3, 10)),
  CONSTRAINT vendor_pan_valid    CHECK (pan IS NULL OR pan_is_valid(pan)),
  CONSTRAINT vendor_status_reason CHECK (status = 'active' OR btrim(coalesce(status_reason,'')) <> ''),
  CONSTRAINT vendor_purchase_hold_reason CHECK (NOT purchase_hold OR btrim(coalesce(purchase_hold_reason,'')) <> ''),
  CONSTRAINT vendor_payment_hold_reason  CHECK (NOT payment_hold  OR btrim(coalesce(payment_hold_reason,''))  <> ''),
  CONSTRAINT vendor_msme_complete CHECK (num_nulls(msme_udyam, msme_size, msme_activity) IN (0, 3)),
  CONSTRAINT vendor_msme_days     CHECK (msme_agreed_days IS NULL OR msme_size IS NOT NULL)
);
-- Same GSTIN refused everywhere. Same PAN with another GSTIN is allowed
-- (one company's branches in other states) and links them.  (V04, owner chose A on 3 Oct 2026)
CREATE UNIQUE INDEX vendor_gstin_uq ON vendor (gstin) WHERE gstin IS NOT NULL;
CREATE INDEX vendor_pan_ix ON vendor (pan) WHERE pan IS NOT NULL;
-- An unregistered vendor's PAN is still unique: without a GSTIN there is no branch to tell apart.
CREATE UNIQUE INDEX vendor_pan_unregistered_uq ON vendor (pan) WHERE pan IS NOT NULL AND gstin IS NULL;
CREATE INDEX vendor_name_ix ON vendor (lower(legal_name));
CREATE INDEX vendor_roles_ix ON vendor USING gin (roles);

ALTER TABLE customer ADD CONSTRAINT customer_preferred_transporter_fk
  FOREIGN KEY (preferred_transporter_id) REFERENCES vendor;

-- New or changed bank account: approved by someone other than the requester,
-- and no payment can go to an account that is not approved.             (V08)
CREATE TABLE vendor_bank_account (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  vendor_id       bigint NOT NULL REFERENCES vendor,
  account_name    text   NOT NULL,
  account_number  text   NOT NULL CHECK (account_number ~ '^[0-9]{9,18}$'),
  ifsc            char(11) NOT NULL CHECK (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  status          text   NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected','retired')),
  requested_by    bigint NOT NULL REFERENCES app_user,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      bigint REFERENCES app_user,
  decided_at      timestamptz,
  decision_note   text,
  UNIQUE (vendor_id, account_number, ifsc),
  CONSTRAINT bank_decided CHECK (status = 'pending' OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT bank_maker_checker CHECK (decided_by IS NULL OR decided_by <> requested_by)
);

-- -----------------------------------------------------------------------------
-- 4. Addresses and contacts (belong to a customer plant OR a vendor)   (C04 C12 C13)
-- -----------------------------------------------------------------------------

CREATE TABLE address (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_site_id  bigint REFERENCES customer_site,
  vendor_id         bigint REFERENCES vendor,
  kind              text NOT NULL CHECK (kind IN ('billing','delivery')),
  is_default        boolean NOT NULL DEFAULT false,
  line1             text NOT NULL CHECK (btrim(line1) <> ''),
  line2             text,
  city              text NOT NULL,
  state_code        char(2) NOT NULL REFERENCES gst_state,
  pincode           char(6) NOT NULL CHECK (pincode ~ '^[1-9][0-9]{5}$'),
  is_active         boolean NOT NULL DEFAULT true,
  CONSTRAINT address_one_owner CHECK (num_nonnulls(customer_site_id, vendor_id) = 1)
);
-- One default billing and one default delivery address per owner.       (C12)
CREATE UNIQUE INDEX address_default_site_uq   ON address (customer_site_id, kind) WHERE is_default AND customer_site_id IS NOT NULL;
CREATE UNIQUE INDEX address_default_vendor_uq ON address (vendor_id, kind)        WHERE is_default AND vendor_id IS NOT NULL;

-- Personal data under the DPDP Act: keep only what is used.            (C13)
CREATE TABLE contact (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_site_id  bigint REFERENCES customer_site,
  vendor_id         bigint REFERENCES vendor,
  name              text NOT NULL CHECK (btrim(name) <> ''),
  designation       text,
  mobile            text CHECK (mobile ~ '^[6-9][0-9]{9}$'),          -- stored without +91
  whatsapp          text CHECK (whatsapp ~ '^[6-9][0-9]{9}$'),
  email             citext CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  is_primary        boolean NOT NULL DEFAULT false,                     -- fills "Purchaser" on the SO
  is_active         boolean NOT NULL DEFAULT true,
  CONSTRAINT contact_one_owner CHECK (num_nonnulls(customer_site_id, vendor_id) = 1),
  CONSTRAINT contact_reachable CHECK (num_nonnulls(mobile, whatsapp, email) > 0)
);
CREATE UNIQUE INDEX contact_primary_site_uq   ON contact (customer_site_id) WHERE is_primary AND customer_site_id IS NOT NULL;
CREATE UNIQUE INDEX contact_primary_vendor_uq ON contact (vendor_id)        WHERE is_primary AND vendor_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Links to Tally ledgers (once per company; every voucher uses it)   (C14 C06 V02)
-- -----------------------------------------------------------------------------

CREATE TABLE customer_ledger (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id        smallint NOT NULL REFERENCES company,
  customer_id       bigint   NOT NULL REFERENCES customer,
  customer_site_id  bigint   REFERENCES customer_site,      -- set only for plant-wise ledgers
  ledger_id         bigint   NOT NULL REFERENCES tally_ledger
);
CREATE UNIQUE INDEX customer_ledger_uq ON customer_ledger (company_id, customer_id, coalesce(customer_site_id, 0));
CREATE UNIQUE INDEX customer_ledger_one_party ON customer_ledger (ledger_id);   -- a ledger belongs to one party

CREATE TABLE vendor_ledger (
  company_id  smallint NOT NULL REFERENCES company,
  vendor_id   bigint   NOT NULL REFERENCES vendor,
  ledger_id   bigint   NOT NULL UNIQUE REFERENCES tally_ledger,
  PRIMARY KEY (company_id, vendor_id)
);

-- -----------------------------------------------------------------------------
-- 6. Freight rate contracts                                            (T05 T06)
-- -----------------------------------------------------------------------------

CREATE TABLE freight_contract (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transporter_id  bigint NOT NULL REFERENCES vendor,
  from_city       text   NOT NULL,
  to_city         text   NOT NULL,
  vehicle_type    text   NOT NULL DEFAULT 'any',
  rate_basis      text   NOT NULL CHECK (rate_basis IN ('per_kg','per_tonne','per_trip')),
  rate            numeric(12,2) NOT NULL CHECK (rate > 0),
  minimum_charge  numeric(12,2) CHECK (minimum_charge >= 0),
  effective       daterange NOT NULL CHECK (NOT isempty(effective) AND lower(effective) IS NOT NULL),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','finalized')),
  finalized_by    bigint REFERENCES app_user,                     -- Owner only (server)
  finalized_at    timestamptz,
  CHECK (status = 'draft' OR (finalized_by IS NOT NULL AND finalized_at IS NOT NULL)),
  EXCLUDE USING gist (transporter_id WITH =, lower(from_city) WITH =, lower(to_city) WITH =,
                      lower(vehicle_type) WITH =, effective WITH &&)
);

-- -----------------------------------------------------------------------------
-- 7. Materials, grades, shapes, products                               (P01–P14)
-- -----------------------------------------------------------------------------

CREATE TABLE material (                                                -- P07
  code             text PRIMARY KEY,
  name             text NOT NULL UNIQUE,
  default_density  numeric(5,3) CHECK (default_density > 0)            -- NULL = enter per product
);
INSERT INTO material (code, name, default_density) VALUES
 ('TOOL','Tool steel',7.85),('ALLOY','Alloy steel',7.85),('CARBON','Carbon steel',7.85),
 ('MILD','Mild steel',7.85),('STAINLESS','Stainless steel',7.90),('ALUMINIUM','Aluminium',2.70),
 ('BRASS','Brass',8.50),('COPPER','Copper',8.96),('OTHER','Other — density entered per product',NULL);

CREATE TABLE grade (                                                   -- P03
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code           text NOT NULL CHECK (btrim(code) <> ''),               -- P20, EN31, D2 …
  material_code  text NOT NULL REFERENCES material,
  din_number     text CHECK (din_number ~ '^[0-9]\.[0-9]{4}$'),          -- 1.2311 (P04)
  description    text,
  is_active      boolean NOT NULL DEFAULT true,
  created_by     bigint REFERENCES app_user                              -- Owner only (server)
);
CREATE UNIQUE INDEX grade_code_uq ON grade (upper(regexp_replace(code, '[^A-Za-z0-9.]', '', 'g')));

-- Aliases: EN-31 = EN31, C-45 = C45.                                    (P04)
CREATE TABLE grade_alias (
  alias_key  text PRIMARY KEY CHECK (alias_key = upper(regexp_replace(alias_key, '[^A-Za-z0-9.]', '', 'g'))),
  grade_id   bigint NOT NULL REFERENCES grade
);

-- Approved equivalents (P20 = 1.2311 …); used when cutting.             (P04 P05)
CREATE TABLE grade_equivalent (
  grade_a      bigint NOT NULL REFERENCES grade,
  grade_b      bigint NOT NULL REFERENCES grade,
  approved_by  bigint REFERENCES app_user,
  PRIMARY KEY (grade_a, grade_b),
  CHECK (grade_a < grade_b)
);

CREATE TABLE shape (                                                   -- P06
  code     text PRIMARY KEY CHECK (code IN ('ROUND','FLAT','SQUARE','HEX')),
  name     text NOT NULL,
  formula  text NOT NULL
);
INSERT INTO shape VALUES
 ('ROUND','Round bar','π/4 × D²'),('FLAT','Flat / block / plate','width × thickness'),
 ('SQUARE','Square bar','side²'),('HEX','Hexagon bar','0.866 × A/F²');

CREATE SEQUENCE product_code_seq;

-- One product = grade + shape + size, code P-00123.                    (P01 P02)
-- Bars get numbers in the owner's format (61005001 = 2026, 5 Oct, serial 001;
-- remnant 61005001-A) — built with stock in Phase 3.                   (P01, owner 6 Oct 2026)
CREATE TABLE product (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code           text NOT NULL UNIQUE
                 DEFAULT 'P-' || lpad(nextval('erp.product_code_seq')::text, 5, '0'),
  grade_id       bigint NOT NULL REFERENCES grade,
  shape_code     text   NOT NULL REFERENCES shape,
  dia_mm         numeric(8,2) CHECK (dia_mm > 0),
  width_mm       numeric(8,2) CHECK (width_mm > 0),
  thickness_mm   numeric(8,2) CHECK (thickness_mm > 0),
  side_mm        numeric(8,2) CHECK (side_mm > 0),
  af_mm          numeric(8,2) CHECK (af_mm > 0),
  size_key       text GENERATED ALWAYS AS (
                   shape_code || ':' || coalesce(dia_mm::text, '') || ':' || coalesce(width_mm::text, '')
                   || ':' || coalesce(thickness_mm::text, '') || ':' || coalesce(side_mm::text, '')
                   || ':' || coalesce(af_mm::text, '')) STORED,
  density        numeric(5,3) CHECK (density > 0),     -- NULL = material default (P07)
  hsn_id         bigint NOT NULL REFERENCES hsn_code,
  stock_unit     text   NOT NULL DEFAULT 'kg' CHECK (stock_unit IN ('kg','pcs','nos','mtr','set')),  -- P14
  buy_unit       text   NOT NULL DEFAULT 'kg' CHECK (buy_unit  IN ('kg','pcs','bar','m')),        -- P10
  sell_unit      text   NOT NULL DEFAULT 'kg' CHECK (sell_unit IN ('kg','pcs','bar','m')),
  reorder_basis  text   CHECK (reorder_basis IN ('mm','kg')),                                   -- P13
  reorder_level  numeric(12,2) CHECK (reorder_level > 0),
  is_active      boolean NOT NULL DEFAULT true,                                                 -- P12
  created_by     bigint REFERENCES app_user,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT product_dimensions CHECK (
       (shape_code = 'ROUND'  AND dia_mm IS NOT NULL AND num_nonnulls(width_mm, thickness_mm, side_mm, af_mm) = 0)
    OR (shape_code = 'FLAT'   AND width_mm IS NOT NULL AND thickness_mm IS NOT NULL AND num_nonnulls(dia_mm, side_mm, af_mm) = 0)
    OR (shape_code = 'SQUARE' AND side_mm IS NOT NULL AND num_nonnulls(dia_mm, width_mm, thickness_mm, af_mm) = 0)
    OR (shape_code = 'HEX'    AND af_mm IS NOT NULL AND num_nonnulls(dia_mm, width_mm, thickness_mm, side_mm) = 0)),
  CONSTRAINT product_reorder_pair CHECK ((reorder_basis IS NULL) = (reorder_level IS NULL))
);
CREATE UNIQUE INDEX product_grade_size_uq ON product (grade_id, size_key);                     -- P02

-- Several mill lengths per product; the first (seq 1) is the PO default.   (P09)
CREATE TABLE product_mill_length (
  product_id  bigint   NOT NULL REFERENCES product,
  seq         smallint NOT NULL CHECK (seq >= 1),
  length_mm   integer  NOT NULL CHECK (length_mm BETWEEN 100 AND 20000),
  PRIMARY KEY (product_id, seq),
  UNIQUE (product_id, length_mm)
);

-- One Tally stock item per product per company; HSN and unit must match.  (P14)
CREATE TABLE product_tally_item (
  company_id     smallint NOT NULL REFERENCES company,
  product_id     bigint   NOT NULL REFERENCES product,
  stock_item_id  bigint   NOT NULL REFERENCES tally_stock_item,
  PRIMARY KEY (company_id, product_id)
);

-- Density actually used: product's own, else the material default.
CREATE FUNCTION product_density(p_product bigint) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT coalesce(p.density, m.default_density)
    FROM product p JOIN grade g ON g.id = p.grade_id JOIN material m ON m.code = g.material_code
   WHERE p.id = p_product
$$;

-- Calculated weight in kg, 3 decimals (weighed weights are stored as weighed).  (P06 P08, owner 4 Oct 2026)
CREATE FUNCTION calc_weight_kg(p_product bigint, p_length_mm numeric, p_pieces integer DEFAULT 1)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT round(
           (CASE p.shape_code
              WHEN 'ROUND'  THEN pi() / 4 * p.dia_mm ^ 2
              WHEN 'FLAT'   THEN p.width_mm * p.thickness_mm
              WHEN 'SQUARE' THEN p.side_mm ^ 2
              WHEN 'HEX'    THEN 0.866 * p.af_mm ^ 2
            END)::numeric * p_length_mm * product_density(p.id) / 1000000 * p_pieces, 3)
    FROM product p WHERE p.id = p_product
$$;

-- -----------------------------------------------------------------------------
-- 8. Approvals and owner alerts
-- -----------------------------------------------------------------------------

-- Changes that need a second person: credit limit/days (C11), reactivation (C07),
-- "No limit" (C09). The server applies the change only when approved.
CREATE TABLE change_request (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity        text   NOT NULL CHECK (entity IN ('customer','customer_site','vendor','product','freight_contract')),
  entity_id     bigint NOT NULL,
  kind          text   NOT NULL CHECK (kind IN ('credit_terms','reactivate','no_limit','other')),
  proposed      jsonb  NOT NULL,
  reason        text   NOT NULL CHECK (btrim(reason) <> ''),
  status        text   NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  requested_by  bigint NOT NULL REFERENCES app_user,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    bigint REFERENCES app_user,
  decided_at    timestamptz,
  decision_note text,
  CONSTRAINT change_decided CHECK (status IN ('pending','withdrawn') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CONSTRAINT change_maker_checker CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE INDEX change_request_open_ix ON change_request (entity, entity_id) WHERE status = 'pending';

-- Owner alerts, e.g. every new product or size (P11). Phase 1 sends them on.
CREATE TABLE owner_alert (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        text   NOT NULL,
  ref_table   text   NOT NULL,
  ref_id      bigint NOT NULL,
  message     text   NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  seen_at     timestamptz
);

-- -----------------------------------------------------------------------------
-- 9. Guard triggers
-- -----------------------------------------------------------------------------

-- Masters are never deleted, only deactivated.                         (C15)
CREATE FUNCTION forbid_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% records are never deleted — deactivate with a reason instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

-- Codes never change.                                                  (C01 V01 T02 P01)
CREATE FUNCTION forbid_code_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code THEN
    RAISE EXCEPTION '% code % cannot be changed', TG_TABLE_NAME, OLD.code
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer','customer_site','vendor','vendor_bank_account','address','contact',
                           'product','grade','hsn_code','hsn_rate','charge','freight_contract',
                           'change_request','tally_ledger','tally_stock_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.forbid_delete()',
                   t || '_no_delete', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['customer','vendor','product','charge'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.forbid_code_change()',
                   t || '_code_fixed', t);
  END LOOP;
END $$;

-- A customer must have a plant with a billing address by the end of the
-- transaction that creates it.                                          (C04)
CREATE FUNCTION check_customer_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cid bigint;
BEGIN
  IF TG_TABLE_NAME = 'customer' THEN
    cid := NEW.id;
  ELSE
    cid := NEW.customer_id;
  END IF;
  IF NOT EXISTS (
      SELECT 1 FROM customer_site s JOIN address a ON a.customer_site_id = s.id
       WHERE s.customer_id = cid AND a.kind = 'billing' AND a.is_active) THEN
    RAISE EXCEPTION 'Customer % needs at least one plant with a billing address', cid
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER customer_complete AFTER INSERT ON customer
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_customer_complete();
CREATE CONSTRAINT TRIGGER customer_site_complete AFTER INSERT ON customer_site
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_customer_complete();

-- A vendor used in a role must have that role (e.g. freight contracts → transporter).  (V05)
CREATE FUNCTION check_transporter_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vendor WHERE id = NEW.transporter_id AND 'transporter' = ANY (roles)) THEN
    RAISE EXCEPTION 'Vendor % is not a transporter', NEW.transporter_id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freight_contract_transporter BEFORE INSERT OR UPDATE ON freight_contract
  FOR EACH ROW EXECUTE FUNCTION check_transporter_role();

CREATE FUNCTION check_preferred_transporter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.preferred_transporter_id IS NOT NULL AND NOT EXISTS
     (SELECT 1 FROM vendor WHERE id = NEW.preferred_transporter_id AND 'transporter' = ANY (roles)) THEN
    RAISE EXCEPTION 'Preferred transporter must be a vendor with the transporter role'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_preferred_transporter BEFORE INSERT OR UPDATE OF preferred_transporter_id ON customer
  FOR EACH ROW EXECUTE FUNCTION check_preferred_transporter();

-- A finalized contract is locked except for the Owner, through the server,
-- which first sets it back to draft with a reason (audit trail).        (T06)
CREATE FUNCTION freight_contract_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'finalized' AND NEW.status = 'finalized' AND
     (NEW.rate, NEW.rate_basis, NEW.minimum_charge, NEW.effective, NEW.from_city, NEW.to_city, NEW.vehicle_type, NEW.transporter_id)
     IS DISTINCT FROM
     (OLD.rate, OLD.rate_basis, OLD.minimum_charge, OLD.effective, OLD.from_city, OLD.to_city, OLD.vehicle_type, OLD.transporter_id)
  THEN
    RAISE EXCEPTION 'Contract % is finalized; reopen it (Owner) before changing it', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freight_contract_lock BEFORE UPDATE ON freight_contract
  FOR EACH ROW EXECUTE FUNCTION freight_contract_locked();

-- Charges are locked once the CA has confirmed SAC and tax treatment.   (G08)
CREATE FUNCTION charge_locked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.confirmed_at IS NOT NULL AND
     (NEW.sac_id, NEW.itc_blocked, NEW.reverse_charge, NEW.applies_to, NEW.confirmed_at)
     IS DISTINCT FROM (OLD.sac_id, OLD.itc_blocked, OLD.reverse_charge, OLD.applies_to, OLD.confirmed_at)
  THEN
    RAISE EXCEPTION 'Charge % is confirmed by the CA and locked', OLD.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER charge_lock BEFORE UPDATE ON charge FOR EACH ROW EXECUTE FUNCTION charge_locked();

-- A product needs a density: its own, or its material's default.       (P07)
CREATE FUNCTION check_product_density() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.density IS NULL AND NOT EXISTS (
      SELECT 1 FROM grade g JOIN material m ON m.code = g.material_code
       WHERE g.id = NEW.grade_id AND m.default_density IS NOT NULL) THEN
    RAISE EXCEPTION 'Enter the density for this material when creating the product'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_density BEFORE INSERT OR UPDATE OF density, grade_id ON product
  FOR EACH ROW EXECUTE FUNCTION check_product_density();

-- The Owner is alerted to every new product or size.                   (P11)
CREATE FUNCTION alert_new_product() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO owner_alert (kind, ref_table, ref_id, message)
  SELECT 'new_product', 'product', NEW.id,
         'New product ' || NEW.code || ': ' || g.code || ' ' || NEW.shape_code || ' ' ||
         replace(trim(both ':' from regexp_replace(NEW.size_key, '^[A-Z]+:', '')), '::', ':')
    FROM grade g WHERE g.id = NEW.grade_id;
  RETURN NULL;
END $$;
CREATE TRIGGER product_alert AFTER INSERT ON product FOR EACH ROW EXECUTE FUNCTION alert_new_product();

-- Tally stock item must carry the product's HSN and unit.              (P14)
CREATE FUNCTION check_product_tally_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
      SELECT 1 FROM product p, tally_stock_item s
       WHERE p.id = NEW.product_id AND s.id = NEW.stock_item_id
         AND s.company_id = NEW.company_id AND s.hsn_id = p.hsn_id AND s.unit = p.stock_unit) THEN
    RAISE EXCEPTION 'Tally stock item must belong to this company and match the product''s HSN and unit'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_tally_item_match BEFORE INSERT OR UPDATE ON product_tally_item
  FOR EACH ROW EXECUTE FUNCTION check_product_tally_item();

-- -----------------------------------------------------------------------------
-- 10. Seed: our company (demo data only beyond this — real masters are
--     imported by the owner through the import screen, Phase 2)
-- -----------------------------------------------------------------------------
INSERT INTO company (name, gstin) VALUES ('SUMAN STEELS INDIA LLP', '27AEEFS9782F1ZH');
