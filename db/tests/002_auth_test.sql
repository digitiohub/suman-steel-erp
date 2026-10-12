-- Tests for db/schema/002_auth.sql — every test names the control it proves.
-- Run with db/tests/run.sh. Uses invented demo data only; everything is rolled back.
\set ON_ERROR_STOP 1
BEGIN;
SET search_path = erp, public;
SET client_min_messages = warning;
\pset pager off

CREATE TEMP TABLE t_result (n serial, rule text, name text, ok boolean, detail text);

CREATE FUNCTION pg_temp.ok(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    INSERT INTO t_result (rule, name, ok) VALUES (rule, name, true);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'unexpected error: ' || SQLERRM);
  END;
END $$;

CREATE FUNCTION pg_temp.fails(rule text, name text, q text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE q;
    SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;
    RAISE EXCEPTION 'NO_ERROR';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'NO_ERROR' THEN
      INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, false, 'was accepted but should be refused');
    ELSE
      INSERT INTO t_result (rule, name, ok, detail) VALUES (rule, name, true, SQLERRM);
    END IF;
  END;
END $$;

CREATE FUNCTION pg_temp.eq(rule text, name text, got anyelement, want anyelement) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO t_result (rule, name, ok, detail)
  VALUES (rule, name, got IS NOT DISTINCT FROM want, format('got %s, want %s', got, want));
END $$;

SET CONSTRAINTS ALL DEFERRED;

-- ---------- fixtures (demo users; no passwords are needed at this level) ----------
INSERT INTO app_user (full_name, email) VALUES
  ('Demo Owner',  'owner@example.test'),
  ('Demo Sales',  'sales@example.test'),
  ('Demo Second Owner', 'owner2@example.test');
INSERT INTO user_role (user_id, role_id)
  SELECT u.id, r.id FROM app_user u, role r WHERE u.email = 'owner@example.test' AND r.key = 'owner';
INSERT INTO user_role (user_id, role_id)
  SELECT u.id, r.id FROM app_user u, role r WHERE u.email = 'sales@example.test' AND r.key = 'sales';

-- ---------- roles and permissions ----------
SELECT pg_temp.eq('Roles', 'The eight roles are seeded', (SELECT count(*) FROM role), 8::bigint);
SELECT pg_temp.eq('Roles', 'Exactly one role is the Owner', (SELECT count(*) FROM role WHERE is_owner), 1::bigint);
SELECT pg_temp.eq('Roles', 'The Owner holds every permission',
  (SELECT count(*) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE r.is_owner),
  (SELECT count(*) FROM permission));
SELECT pg_temp.eq('Roles', 'Sales cannot manage users (deny by default)',
  (SELECT count(*) FROM role_permission rp JOIN role r ON r.id = rp.role_id WHERE r.key = 'sales' AND rp.permission_key = 'user.manage'),
  0::bigint);
SELECT pg_temp.fails('Roles', 'A permission key must look like area.action',
  $q$INSERT INTO permission (key, description) VALUES ('Customers', 'bad key')$q$);

-- ---------- users ----------
SELECT pg_temp.fails('Users', 'A user is never deleted',
  $q$DELETE FROM app_user WHERE email = 'sales@example.test'$q$);
SELECT pg_temp.fails('Users', 'Disabling a user needs a reason',
  $q$UPDATE app_user SET is_active = false WHERE email = 'sales@example.test'$q$);
SELECT pg_temp.ok('Users', 'Disabling a user with a reason saves',
  $q$UPDATE app_user SET is_active = false, disabled_reason = 'Left the company', disabled_at = now() WHERE email = 'sales@example.test'$q$);
SELECT pg_temp.fails('Users', 'The last active Owner cannot be disabled',
  $q$UPDATE app_user SET is_active = false, disabled_reason = 'test' WHERE email = 'owner@example.test'$q$);
SELECT pg_temp.fails('Users', 'The last active Owner cannot lose the Owner role',
  $q$DELETE FROM user_role WHERE user_id = (SELECT id FROM app_user WHERE email = 'owner@example.test')$q$);
SELECT pg_temp.ok('Users', 'An Owner can be replaced by another active Owner in one transaction',
  $q$INSERT INTO user_role (user_id, role_id)
       SELECT u.id, r.id FROM app_user u, role r WHERE u.email = 'owner2@example.test' AND r.key = 'owner';
     DELETE FROM user_role WHERE user_id = (SELECT id FROM app_user WHERE email = 'owner@example.test')$q$);
SELECT pg_temp.fails('Users', 'The same email twice is refused',
  $q$INSERT INTO app_user (full_name, email) VALUES ('Copy', 'OWNER@example.test')$q$);
SELECT pg_temp.ok('Users', 'A simple user name saves',
  $q$INSERT INTO app_user (full_name, username) VALUES ('Demo Ravi', 'ravi')$q$);
SELECT pg_temp.fails('Users', 'The same user name in different case is refused',
  $q$INSERT INTO app_user (full_name, username) VALUES ('Copy', 'RAVI')$q$);
SELECT pg_temp.fails('Users', 'A user name with spaces or symbols is refused',
  $q$INSERT INTO app_user (full_name, username) VALUES ('X', 'ravi kumar!')$q$);
SELECT pg_temp.fails('Users', 'A malformed email is refused',
  $q$INSERT INTO app_user (full_name, email) VALUES ('X', 'not-an-email')$q$);
SELECT pg_temp.fails('Office-only login', 'A "may log in from anywhere" exception needs a reason',
  $q$UPDATE app_user SET login_anywhere = true WHERE email = 'owner2@example.test'$q$);
SELECT pg_temp.ok('Office-only login', 'An exception with a reason and an end date saves',
  $q$UPDATE app_user SET login_anywhere = true, login_anywhere_reason = 'Travelling for the Pune visit', login_anywhere_until = current_date + 7
     WHERE email = 'owner2@example.test'$q$);

-- ---------- settings ----------
SELECT pg_temp.eq('Office-only login', 'Ships switched off with an empty list',
  (SELECT value FROM app_setting WHERE key = 'office_login'), '{"enabled": false, "ranges": []}'::jsonb);
SELECT pg_temp.fails('Office-only login', 'Cannot be switched on with an empty list',
  $q$UPDATE app_setting SET value = '{"enabled": true, "ranges": []}' WHERE key = 'office_login'$q$);
SELECT pg_temp.ok('Office-only login', 'Switching on with one address range saves',
  $q$UPDATE app_setting SET value = '{"enabled": true, "ranges": ["203.0.113.0/24"]}' WHERE key = 'office_login'$q$);
SELECT pg_temp.fails('Office-only login', 'The list cannot be emptied while it is on',
  $q$UPDATE app_setting SET value = '{"enabled": true, "ranges": []}' WHERE key = 'office_login'$q$);
SELECT pg_temp.eq('Sessions', 'Idle timeout defaults to 60 minutes',
  (SELECT value FROM app_setting WHERE key = 'session_idle_minutes'), '60'::jsonb);
SELECT pg_temp.eq('Sessions', 'Absolute limit defaults to 12 hours',
  (SELECT value FROM app_setting WHERE key = 'session_absolute_hours'), '12'::jsonb);
SELECT pg_temp.fails('Sessions', 'An ended session needs a reason',
  $q$INSERT INTO user_session (id, user_id, created_at, last_seen_at, ended_at)
     VALUES (repeat('a', 64), (SELECT id FROM app_user WHERE email = 'owner@example.test'), now(), now(), now())$q$);

-- ---------- 2-step verification ----------
SELECT pg_temp.ok('2-step', 'A used time window is recorded',
  $q$INSERT INTO totp_used (user_id, time_step) VALUES ((SELECT id FROM app_user WHERE email = 'owner@example.test'), 59000000)$q$);
SELECT pg_temp.fails('2-step', 'The same time window cannot be recorded twice (reused code refused)',
  $q$INSERT INTO totp_used (user_id, time_step) VALUES ((SELECT id FROM app_user WHERE email = 'owner@example.test'), 59000000)$q$);
SELECT pg_temp.fails('Setup link', 'A link must be for the first Owner or a new user',
  $q$INSERT INTO setup_link (user_id, token_hash, purpose, created_at, expires_at)
     VALUES ((SELECT id FROM app_user WHERE email = 'owner@example.test'), repeat('b', 64), 'password_reset', now(), now())$q$);

-- ---------- security log: append-only ----------
INSERT INTO security_log (event, user_id, ip, user_agent, detail)
  VALUES ('login_failed', (SELECT id FROM app_user WHERE email = 'owner@example.test'), '203.0.113.9', 'demo browser', '{"reason": "wrong password"}');
SELECT pg_temp.fails('Security log', 'UPDATE is refused by the database',
  $q$UPDATE security_log SET event = 'login_success'$q$);
SELECT pg_temp.fails('Security log', 'DELETE is refused by the database',
  $q$DELETE FROM security_log$q$);
SELECT pg_temp.fails('Security log', 'TRUNCATE is refused by the database',
  $q$TRUNCATE security_log$q$);
SELECT pg_temp.eq('Security log', 'The application role can add to the log',
  has_table_privilege('erp_app', 'erp.security_log', 'INSERT'), true);
SELECT pg_temp.eq('Security log', 'The application role has no UPDATE privilege on the log',
  has_table_privilege('erp_app', 'erp.security_log', 'UPDATE'), false);
SELECT pg_temp.eq('Security log', 'The application role has no DELETE privilege on the log',
  has_table_privilege('erp_app', 'erp.security_log', 'DELETE'), false);
SELECT pg_temp.eq('Security log', 'The application role has no TRUNCATE privilege on the log',
  has_table_privilege('erp_app', 'erp.security_log', 'TRUNCATE'), false);

-- ---------- report ----------
\pset footer off
SELECT rule, name, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result,
       left(coalesce(detail, ''), 110) AS detail
  FROM t_result ORDER BY n;

DO $$
DECLARE p int; f int;
BEGIN
  SELECT count(*) FILTER (WHERE ok), count(*) FILTER (WHERE NOT ok) INTO p, f FROM t_result;
  RAISE NOTICE 'RESULT: % passed, % failed', p, f;
  IF f > 0 THEN RAISE EXCEPTION '% test(s) failed', f; END IF;
END $$;

ROLLBACK;
