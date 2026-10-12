-- =============================================================================
-- SUMAN STEELS ERP — Phase 1.2: logins, 2-step verification, users, roles
-- 12 Oct 2026 · PostgreSQL 16
--
-- Extends the app_user stub from 001_masters.sql (ALTER TABLE only; 001 is
-- never edited). What the database itself guarantees here:
--   * users are never deleted, only disabled with a reason
--   * the last active Owner can neither be disabled nor lose the Owner role
--   * the security log is append-only: UPDATE, DELETE and TRUNCATE are refused
--     by a trigger, and the application's database role has no such privilege
--   * while office-only login is switched on, its address list is never empty
--   * a 2-step code's time window is recorded once per user (replay refused)
--   * a "may log in from anywhere" exception always carries a reason
-- Everything that depends on who is logged in (permissions, lockouts, rate
-- limits, session timeouts) is enforced by the server (server/src/auth).
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Users
-- -----------------------------------------------------------------------------

-- The legacy "role" column of the stub stays for compatibility with earlier
-- tests; roles now live in user_role below and the server never reads it.
ALTER TABLE app_user
  ALTER COLUMN role DROP NOT NULL,
  DROP CONSTRAINT app_user_role_check,
  ADD COLUMN email                 citext UNIQUE CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  -- A simple login name as an alternative to the email: letters, digits, dots; unique, case-insensitive.
  -- Email is optional for everyone except the Owner (the server enforces that).
  ADD COLUMN username              citext UNIQUE CHECK (username ~ '^[a-z0-9.]{2,40}$'),
  ADD COLUMN password_hash         text,          -- argon2id; never logged, never returned
  ADD COLUMN password_set_at       timestamptz,
  ADD COLUMN totp_secret_enc       text,          -- AES-256-GCM with the key from APP_ENCRYPTION_KEY
  ADD COLUMN totp_confirmed_at     timestamptz,
  ADD COLUMN failed_logins         smallint NOT NULL DEFAULT 0,
  ADD COLUMN locked_until          timestamptz,
  ADD COLUMN disabled_reason       text,
  ADD COLUMN disabled_at           timestamptz,
  ADD COLUMN disabled_by           bigint REFERENCES app_user,
  ADD COLUMN login_anywhere        boolean NOT NULL DEFAULT false,   -- Owner-granted exception to office-only login
  ADD COLUMN login_anywhere_reason text,
  ADD COLUMN login_anywhere_until  date,
  ADD COLUMN created_at            timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN created_by            bigint REFERENCES app_user,
  ADD CONSTRAINT app_user_disabled_reason CHECK (is_active OR btrim(coalesce(disabled_reason, '')) <> ''),
  ADD CONSTRAINT app_user_anywhere_reason CHECK (NOT login_anywhere OR btrim(coalesce(login_anywhere_reason, '')) <> '');

COMMENT ON COLUMN app_user.role IS 'Legacy stub column from 001; roles are in user_role.';

-- -----------------------------------------------------------------------------
-- 2. Roles and permissions — checked on the server, deny by default
-- -----------------------------------------------------------------------------

CREATE TABLE role (
  id        smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key       text    NOT NULL UNIQUE CHECK (key ~ '^[a-z_]+$'),
  name      text    NOT NULL UNIQUE,
  is_owner  boolean NOT NULL DEFAULT false      -- the Owner role: everything, always
);

CREATE TABLE permission (
  key          text PRIMARY KEY CHECK (key ~ '^[a-z]+(\.[a-z_]+)+$'),   -- e.g. customer.create
  description  text NOT NULL
);

CREATE TABLE role_permission (
  role_id         smallint NOT NULL REFERENCES role,
  permission_key  text     NOT NULL REFERENCES permission,
  PRIMARY KEY (role_id, permission_key)
);

CREATE TABLE user_role (
  user_id     bigint   NOT NULL REFERENCES app_user,
  role_id     smallint NOT NULL REFERENCES role,
  granted_at  timestamptz NOT NULL DEFAULT now(),
  granted_by  bigint REFERENCES app_user,
  PRIMARY KEY (user_id, role_id)
);

INSERT INTO role (key, name, is_owner) VALUES
  ('owner',            'Owner',            true),
  ('accounts_head',    'Accounts head',    false),
  ('accounts',         'Accounts',         false),
  ('sales',            'Sales',            false),
  ('purchase',         'Purchase',         false),
  ('stores_dispatch',  'Stores & dispatch', false),
  ('cutting_operator', 'Cutting operator', false),
  ('view_only',        'View only',        false);

-- Permission keys. Phase 1 uses the first group; the rest name the doors the
-- later phases will put their screens behind, so the roles mean something from
-- day one. The Owner can change what each role may do later.
INSERT INTO permission (key, description) VALUES
  ('user.view',                 'See the list of users'),
  ('user.manage',               'Add users, assign roles, disable users, reset 2-step verification'),
  ('security.settings',         'Office-only login: allowed addresses and per-user exceptions'),
  ('security.log.view',         'Read the security log'),
  ('customer.view',             'See customers'),
  ('customer.create',           'Add a customer'),
  ('customer.edit',             'Change a customer'),
  ('vendor.view',               'See vendors and transporters'),
  ('vendor.create',             'Add a vendor or transporter'),
  ('vendor.edit',               'Change a vendor or transporter'),
  ('product.view',              'See products and grades'),
  ('product.create',            'Add a product'),
  ('product.edit',              'Change a product'),
  ('master.import',             'Import masters from Excel or Tally'),
  ('purchase.requisition.create', 'Raise a purchase requisition'),
  ('purchase.order.create',     'Make a purchase order'),
  ('purchase.order.approve',    'Approve a purchase order'),
  ('purchase.receive',          'Record goods received'),
  ('purchase.bill.create',      'Enter a purchase bill'),
  ('purchase.bill.approve',     'Approve a purchase bill'),
  ('sales.quotation.create',    'Make a quotation'),
  ('sales.order.create',        'Make a sales order'),
  ('sales.order.approve',       'Approve a sales order or credit'),
  ('sales.delivery.create',     'Make a delivery challan'),
  ('sales.invoice.create',      'Make a sales invoice'),
  ('sales.invoice.cancel',      'Cancel a sales invoice'),
  ('money.receipt.create',      'Record a customer receipt'),
  ('money.payment.create',      'Prepare a vendor payment'),
  ('money.payment.approve',     'Approve a vendor payment'),
  ('stock.view',                'See stock'),
  ('stock.cut',                 'Record cutting and remnants'),
  ('stock.adjust',              'Write stock off or adjust it'),
  ('report.view',               'See operational reports'),
  ('report.profit.view',        'See profit and margin reports'),
  ('tally.export',              'Send vouchers to Tally');

-- What each role may do today. The Owner holds everything.
INSERT INTO role_permission (role_id, permission_key)
SELECT r.id, p.key FROM role r CROSS JOIN permission p WHERE r.is_owner;

INSERT INTO role_permission (role_id, permission_key)
SELECT r.id, k
FROM (VALUES
  ('accounts_head', ARRAY['user.view','security.log.view',
     'customer.view','customer.edit','vendor.view','vendor.edit','product.view',
     'purchase.bill.approve','sales.order.approve','sales.invoice.cancel',
     'money.receipt.create','money.payment.create','money.payment.approve',
     'stock.view','report.view','report.profit.view','tally.export']),
  ('accounts', ARRAY['customer.view','vendor.view','product.view',
     'purchase.bill.create','sales.invoice.create','money.receipt.create','money.payment.create',
     'stock.view','report.view','tally.export']),
  ('sales', ARRAY['customer.view','customer.create','customer.edit','product.view',
     'sales.quotation.create','sales.order.create','sales.delivery.create','sales.invoice.create',
     'stock.view','report.view']),
  ('purchase', ARRAY['vendor.view','vendor.create','vendor.edit','product.view','product.create',
     'purchase.requisition.create','purchase.order.create','purchase.receive','purchase.bill.create',
     'stock.view','report.view']),
  ('stores_dispatch', ARRAY['customer.view','vendor.view','product.view',
     'purchase.receive','sales.delivery.create','stock.view','stock.cut']),
  ('cutting_operator', ARRAY['product.view','stock.view','stock.cut']),
  ('view_only', ARRAY['customer.view','vendor.view','product.view','stock.view','report.view'])
) AS m(role_key, keys)
JOIN role r ON r.key = m.role_key
CROSS JOIN LATERAL unnest(m.keys) AS k;

-- -----------------------------------------------------------------------------
-- 3. Sessions, set-up links, recovery codes, 2-step replay guard
-- -----------------------------------------------------------------------------

-- Server-side sessions. The cookie carries a random id; only its SHA-256 is stored.
CREATE TABLE user_session (
  id             char(64) PRIMARY KEY,
  user_id        bigint  NOT NULL REFERENCES app_user,
  created_at     timestamptz NOT NULL,
  last_seen_at   timestamptz NOT NULL,
  totp_verified  boolean NOT NULL DEFAULT false,   -- false until the 2-step code is entered
  ip             inet,
  user_agent     text,
  ended_at       timestamptz,
  end_reason     text,
  CONSTRAINT user_session_end_reason CHECK (ended_at IS NULL OR btrim(coalesce(end_reason, '')) <> '')
);
CREATE INDEX user_session_open_ix ON user_session (user_id) WHERE ended_at IS NULL;

-- Single-use links for setting a password: the first Owner (30 minutes) and
-- every new user (24 hours). Only the SHA-256 of the token is stored.
CREATE TABLE setup_link (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     bigint   NOT NULL REFERENCES app_user,
  token_hash  char(64) NOT NULL UNIQUE,
  purpose     text     NOT NULL CHECK (purpose IN ('owner_setup', 'user_setup')),
  created_at  timestamptz NOT NULL,
  created_by  bigint REFERENCES app_user,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

-- Ten one-time recovery codes per 2-step set-up, stored hashed.
CREATE TABLE recovery_code (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     bigint   NOT NULL REFERENCES app_user,
  code_hash   char(64) NOT NULL,
  created_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX recovery_code_user_ix ON recovery_code (user_id) WHERE used_at IS NULL;

-- A 2-step code is good for one 30-second window; the window used is
-- remembered so the same code cannot be entered twice.
CREATE TABLE totp_used (
  user_id    bigint NOT NULL REFERENCES app_user,
  time_step  bigint NOT NULL,
  PRIMARY KEY (user_id, time_step)
);

-- -----------------------------------------------------------------------------
-- 4. Settings the Owner edits on the Users & roles screen
-- -----------------------------------------------------------------------------

CREATE TABLE app_setting (
  key         text  PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  bigint REFERENCES app_user,
  -- While office-only login is on, the address list can never be emptied.
  CONSTRAINT office_login_needs_addresses CHECK (
    key <> 'office_login'
    OR NOT coalesce((value ->> 'enabled')::boolean, false)
    OR jsonb_array_length(value -> 'ranges') > 0)
);

INSERT INTO app_setting (key, value) VALUES
  ('office_login',           '{"enabled": false, "ranges": []}'),  -- ships OFF with an empty list
  ('session_idle_minutes',   '60'),                                  -- owner's decision
  ('session_absolute_hours', '12');

-- -----------------------------------------------------------------------------
-- 5. Security log — append-only
-- -----------------------------------------------------------------------------

CREATE TABLE security_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  event       text   NOT NULL,            -- login_success, login_failed, lockout, …
  user_id     bigint REFERENCES app_user, -- whose account
  actor_id    bigint REFERENCES app_user, -- who did it, when not the user (e.g. the Owner)
  ip          inet,
  user_agent  text,
  detail      jsonb  NOT NULL DEFAULT '{}'
);
CREATE INDEX security_log_user_ix ON security_log (user_id, at);
CREATE INDEX security_log_event_ix ON security_log (event, at);

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: its records are never changed or deleted', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER security_log_append_only BEFORE UPDATE OR DELETE ON security_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER security_log_no_truncate BEFORE TRUNCATE ON security_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- The application's database role. The server should connect as a login role
-- that is a member of erp_app, so that even a bug cannot change the log.
DO $$
BEGIN
  CREATE ROLE erp_app NOLOGIN;
EXCEPTION WHEN duplicate_object THEN
  NULL;   -- already created by an earlier database on this server
END $$;
GRANT USAGE ON SCHEMA erp TO erp_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA erp TO erp_app;
GRANT DELETE ON totp_used TO erp_app;          -- old windows are swept out
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA erp TO erp_app;
REVOKE UPDATE, DELETE, TRUNCATE ON security_log FROM erp_app;

-- -----------------------------------------------------------------------------
-- 6. Guards
-- -----------------------------------------------------------------------------

-- Users are never deleted, only disabled with a reason.
CREATE TRIGGER app_user_no_delete BEFORE DELETE ON app_user
  FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- The last active Owner can neither be disabled nor lose the Owner role.
-- Checked at the end of the transaction, so an Owner can be replaced in one go.
CREATE FUNCTION assert_owner_remains() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
      SELECT 1 FROM erp.app_user u
      JOIN erp.user_role ur ON ur.user_id = u.id
      JOIN erp.role r ON r.id = ur.role_id
      WHERE r.is_owner AND u.is_active) THEN
    RAISE EXCEPTION 'The last active Owner cannot be disabled or lose the Owner role'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER app_user_owner_remains
  AFTER UPDATE OF is_active ON app_user DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
  EXECUTE FUNCTION assert_owner_remains();

CREATE CONSTRAINT TRIGGER user_role_owner_remains
  AFTER DELETE ON user_role DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_owner_remains();
