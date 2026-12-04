// Users & roles — Owner only. Users are never deleted, only disabled.

import type { FastifyInstance } from 'fastify';
import { FlowError, issueSetupLink } from '../auth/flows.js';
import { decrypt } from '../auth/crypto.js';
import { logSecurity, requestInfo } from '../auth/log.js';
import { rangeProblem } from '../auth/office.js';
import { endAllSessions } from '../auth/sessions.js';
import { getOfficeLogin, setOfficeLogin } from '../auth/settings.js';
import { verifyTotp } from '../auth/totp.js';
import { createUser, findUserByLogin, listRoles, listUsers, loadUser, setRoles, USERNAME_PATTERN } from '../auth/users.js';
import { actorOf, withActor } from '../audit.js';
import { isDbRefusal } from '../db.js';

const text = { type: 'string', minLength: 1, maxLength: 200 };
const roleList = { type: 'array', items: { type: 'string', maxLength: 40 }, maxItems: 20 };
const idParam = { params: { type: 'object', required: ['id'], properties: { id: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } } } };

export function registerUserRoutes(app: FastifyInstance): void {
  app.get('/users', { config: { permission: 'user.view' } }, async () => {
    const users = await listUsers(app.db);
    return {
      users: users.map((u) => ({
        id: u.id,
        fullName: u.fullName,
        email: u.email,
        username: u.username,
        roles: u.roles,
        isOwner: u.isOwner,
        isActive: u.isActive,
        disabledReason: u.disabledReason,
        hasPassword: u.hasPassword,
        totpSetUp: u.totpSetUp,
        lockedUntil: u.lockedUntil,
        loginAnywhere: u.loginAnywhere,
        loginAnywhereReason: u.loginAnywhereReason,
        loginAnywhereUntil: u.loginAnywhereUntil,
        lastLoginAt: u.lastLoginAt,
      })),
    };
  });

  app.get('/roles', { config: { permission: 'user.view' } }, async () => ({ roles: await listRoles(app.db) }));

  app.post<{ Body: { fullName: string; email?: string; username?: string; roles: string[] } }>(
    '/users',
    {
      config: { permission: 'user.manage' },
      schema: {
        body: {
          type: 'object',
          required: ['fullName', 'roles'],
          properties: { fullName: text, email: { type: 'string', maxLength: 200 }, username: { type: 'string', maxLength: 40 }, roles: roleList },
        },
      },
    },
    async (request, reply) => {
      const actor = request.user!;
      const now = app.clock.now();
      const email = request.body.email?.trim() || null;
      const username = request.body.username?.trim().toLowerCase() || null;
      if (!email && !username) throw new FlowError(400, 'Give an email or a user name: the person needs one to log in with.');
      if (username && !USERNAME_PATTERN.test(username)) throw new FlowError(400, 'A user name is 2 to 40 letters, digits or dots, for example "ravi" or "cutting1".');
      if (request.body.roles.includes('owner') && !email) throw new FlowError(400, 'An Owner must have an email.');
      if (email && (await findUserByLogin(app.db, email))) throw new FlowError(409, 'A user with this email already exists.');
      if (username && (await findUserByLogin(app.db, username))) throw new FlowError(409, 'This user name is already taken.');
      const id = await withActor(app.db, actorOf(request), async (db) => {
        const userId = await createUser(db, { fullName: request.body.fullName, email, username, createdBy: actor.id, at: now });
        await setRoles(db, userId, request.body.roles, actor.id, now);
        await logSecurity(db, { event: 'user_added', at: now, userId, actorId: actor.id, ...requestInfo(request), detail: { roles: request.body.roles } });
        return userId;
      }).catch(rethrowRefusal);
      const link = await issueSetupLink(app, id, 'user_setup', actor.id, requestInfo(request));
      return reply.code(201).send({ id, setupUrl: link.url, expiresAt: link.expiresAt });
    },
  );

  // A fresh link for someone who never set a password (for example, the first one expired).
  app.post<{ Params: { id: number } }>(
    '/users/:id/setup-link',
    { config: { permission: 'user.manage' }, schema: idParam },
    async (request) => {
      const target = await loadUser(app.db, request.params.id);
      if (!target || !target.isActive) throw new FlowError(404, 'No such active user.');
      if (target.hasPassword) throw new FlowError(409, 'This user already has a password. To start them again, use "Reset login" instead.');
      const link = await issueSetupLink(app, target.id, 'user_setup', request.user!.id, requestInfo(request));
      return { setupUrl: link.url, expiresAt: link.expiresAt };
    },
  );

  // [PENDING users-4dec] Team request of 4 Dec 2026, awaiting the Owner's confirmation (docs/data-model/auth.md):
  // the Owner corrects a user's name, email or user name. The same checks as adding a user; logged with before and after.
  app.put<{ Params: { id: number }; Body: { fullName: string; email?: string; username?: string } }>(
    '/users/:id/details',
    {
      config: { permission: 'user.manage' },
      schema: {
        ...idParam,
        body: { type: 'object', required: ['fullName'], properties: { fullName: text, email: { type: 'string', maxLength: 200 }, username: { type: 'string', maxLength: 40 } } },
      },
    },
    async (request) => {
      const actor = request.user!;
      const target = await loadUser(app.db, request.params.id);
      if (!target) throw new FlowError(404, 'No such user.');
      const fullName = request.body.fullName.trim();
      const email = request.body.email?.trim() || null;
      const username = request.body.username?.trim().toLowerCase() || null;
      if (!fullName) throw new FlowError(400, 'Give the full name.');
      if (!email && !username) throw new FlowError(400, 'Give an email or a user name: the person needs one to log in with.');
      if (username && !USERNAME_PATTERN.test(username)) throw new FlowError(400, 'A user name is 2 to 40 letters, digits or dots, for example "ravi" or "cutting1".');
      if (target.roles.includes('owner') && !email) throw new FlowError(400, 'An Owner must have an email.');
      const clash = async (login: string) => {
        const other = await findUserByLogin(app.db, login);
        return other !== null && other.id !== target.id;
      };
      if (email && (await clash(email))) throw new FlowError(409, 'A user with this email already exists.');
      if (username && (await clash(username))) throw new FlowError(409, 'This user name is already taken.');
      const before = { fullName: target.fullName, email: target.email, username: target.username };
      const after = { fullName, email, username };
      if (before.fullName === after.fullName && before.email === after.email && before.username === after.username) return { ok: true, changed: false };
      const now = app.clock.now();
      await withActor(app.db, actorOf(request), async (db) => {
        await db.query('UPDATE erp.app_user SET full_name = $2, email = $3, username = $4 WHERE id = $1', [target.id, fullName, email, username]);
        await logSecurity(db, { event: 'user_details_changed', at: now, userId: target.id, actorId: actor.id, ...requestInfo(request), detail: { from: before, to: after } });
      }).catch(rethrowRefusal);
      return { ok: true, changed: true };
    },
  );

  app.put<{ Params: { id: number }; Body: { roles: string[] } }>(
    '/users/:id/roles',
    { config: { permission: 'user.manage' }, schema: { ...idParam, body: { type: 'object', required: ['roles'], properties: { roles: roleList } } } },
    async (request) => {
      const actor = request.user!;
      const target = await loadUser(app.db, request.params.id);
      if (!target) throw new FlowError(404, 'No such user.');
      if (request.body.roles.includes('owner') && !target.email) throw new FlowError(400, 'An Owner must have an email. Add one before giving the Owner role.');
      const now = app.clock.now();
      await withActor(app.db, actorOf(request), async (db) => {
        await setRoles(db, target.id, request.body.roles, actor.id, now);
        await logSecurity(db, { event: 'role_changed', at: now, userId: target.id, actorId: actor.id, ...requestInfo(request), detail: { from: target.roles, to: request.body.roles } });
      }).catch(rethrowRefusal);
      return { ok: true };
    },
  );

  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/users/:id/disable',
    { config: { permission: 'user.manage' }, schema: { ...idParam, body: { type: 'object', required: ['reason'], properties: { reason: text } } } },
    async (request) => {
      const actor = request.user!;
      if (request.params.id === actor.id) throw new FlowError(400, 'You cannot disable yourself.');
      const target = await loadUser(app.db, request.params.id);
      if (!target) throw new FlowError(404, 'No such user.');
      if (!target.isActive) throw new FlowError(409, 'This user is already disabled.');
      const now = app.clock.now();
      await withActor(app.db, actorOf(request, request.body.reason.trim()), async (db) => {
        await db.query(
          `UPDATE erp.app_user SET is_active = false, disabled_reason = $2, disabled_at = $3, disabled_by = $4 WHERE id = $1`,
          [target.id, request.body.reason.trim(), now, actor.id],
        );
        await endAllSessions(db, target.id, now, 'user disabled');
        await logSecurity(db, { event: 'user_disabled', at: now, userId: target.id, actorId: actor.id, ...requestInfo(request), detail: { reason: request.body.reason.trim() } });
      }).catch(rethrowRefusal);
      return { ok: true };
    },
  );

  // [PENDING users-30nov] Team request of 30 Nov 2026, awaiting the Owner's confirmation (docs/data-model/auth.md).
  app.post<{ Params: { id: number }; Body: { reason: string } }>(
    '/users/:id/enable',
    { config: { permission: 'user.manage' }, schema: { ...idParam, body: { type: 'object', required: ['reason'], properties: { reason: text } } } },
    async (request) => {
      const actor = request.user!;
      const reason = request.body.reason.trim();
      if (!reason) throw new FlowError(400, 'Give the reason for enabling this user again.');
      const target = await loadUser(app.db, request.params.id);
      if (!target) throw new FlowError(404, 'No such user.');
      if (target.isActive) throw new FlowError(409, 'This user is already active.');
      const now = app.clock.now();
      await withActor(app.db, actorOf(request, reason), async (db) => {
        await db.query(`UPDATE erp.app_user SET is_active = true, disabled_reason = NULL, disabled_at = NULL, disabled_by = NULL WHERE id = $1`, [target.id]);
        await logSecurity(db, { event: 'user_enabled', at: now, userId: target.id, actorId: actor.id, ...requestInfo(request), detail: { reason } });
      }).catch(rethrowRefusal);
      return { ok: true };
    },
  );

  // [PENDING users-30nov] For someone who already has a password (forgotten, or both password and phone lost): their
  // password and 2-step stop working at once, and they start again from a new set-up link. Needs the Owner's own code.
  app.post<{ Params: { id: number }; Body: { ownerCode: string } }>(
    '/users/:id/login-reset',
    { config: { permission: 'user.manage', rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { ...idParam, body: { type: 'object', required: ['ownerCode'], properties: { ownerCode: { type: 'string', minLength: 1, maxLength: 40 } } } } },
    async (request) => {
      const actor = request.user!;
      if (request.params.id === actor.id) throw new FlowError(400, 'You cannot reset your own login. Change your password from your own menu.');
      const target = await loadUser(app.db, request.params.id);
      if (!target || !target.isActive) throw new FlowError(404, 'No such active user.');
      await assertOwnerCode(app, actor.id, request.body.ownerCode);
      const now = app.clock.now();
      await withActor(app.db, actorOf(request), async (db) => {
        await db.query(
          'UPDATE erp.app_user SET password_hash = NULL, password_set_at = NULL, totp_secret_enc = NULL, totp_confirmed_at = NULL, failed_logins = 0, locked_until = NULL WHERE id = $1',
          [target.id],
        );
        await db.query('UPDATE erp.recovery_code SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL', [target.id, now]);
        await endAllSessions(db, target.id, now, 'login reset by the Owner');
        await logSecurity(db, { event: 'login_reset', at: now, userId: target.id, actorId: actor.id, ...requestInfo(request) });
      });
      const link = await issueSetupLink(app, target.id, 'user_setup', actor.id, requestInfo(request));
      return { setupUrl: link.url, expiresAt: link.expiresAt };
    },
  );

  // Resetting someone's 2-step verification needs the Owner's own current code.
  app.post<{ Params: { id: number }; Body: { ownerCode: string } }>(
    '/users/:id/totp-reset',
    { config: { permission: 'user.manage', rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { ...idParam, body: { type: 'object', required: ['ownerCode'], properties: { ownerCode: { type: 'string', minLength: 1, maxLength: 40 } } } } },
    async (request) => {
      const actor = request.user!;
      const target = await loadUser(app.db, request.params.id);
      if (!target) throw new FlowError(404, 'No such user.');
      await assertOwnerCode(app, actor.id, request.body.ownerCode);
      const now = app.clock.now();
      await withActor(app.db, actorOf(request), async (db) => {
        await db.query('UPDATE erp.app_user SET totp_secret_enc = NULL, totp_confirmed_at = NULL, failed_logins = 0, locked_until = NULL WHERE id = $1', [target.id]);
        await db.query('UPDATE erp.recovery_code SET used_at = $2 WHERE user_id = $1 AND used_at IS NULL', [target.id, now]);
        await endAllSessions(db, target.id, now, '2-step verification reset by the Owner');
        await logSecurity(db, { event: 'totp_reset', at: now, userId: target.id, actorId: actor.id, ...requestInfo(request) });
      });
      return { ok: true };
    },
  );

  app.put<{ Params: { id: number }; Body: { allowed: boolean; reason?: string; until?: string | null } }>(
    '/users/:id/login-anywhere',
    {
      config: { permission: 'security.settings' },
      schema: {
        ...idParam,
        body: { type: 'object', required: ['allowed'], properties: { allowed: { type: 'boolean' }, reason: { type: 'string', maxLength: 300 }, until: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' } } },
      },
    },
    async (request) => {
      const actor = request.user!;
      const target = await loadUser(app.db, request.params.id);
      if (!target) throw new FlowError(404, 'No such user.');
      const { allowed, until } = request.body;
      const reason = request.body.reason?.trim() ?? '';
      if (allowed && !reason) throw new FlowError(400, 'Give the reason for allowing login from anywhere.');
      const now = app.clock.now();
      await withActor(app.db, actorOf(request), async (db) => {
        await db.query(
          `UPDATE erp.app_user SET login_anywhere = $2, login_anywhere_reason = $3, login_anywhere_until = $4 WHERE id = $1`,
          [target.id, allowed, allowed ? reason : null, allowed ? (until ?? null) : null],
        );
        await logSecurity(db, { event: 'login_anywhere_changed', at: now, userId: target.id, actorId: actor.id, ...requestInfo(request), detail: { allowed, reason, until: until ?? null } });
      }).catch(rethrowRefusal);
      return { ok: true };
    },
  );

  app.get('/settings/office-login', { config: { permission: 'security.settings' } }, async () => getOfficeLogin(app.db));

  app.put<{ Body: { enabled: boolean; ranges: string[] } }>(
    '/settings/office-login',
    {
      config: { permission: 'security.settings' },
      schema: { body: { type: 'object', required: ['enabled', 'ranges'], properties: { enabled: { type: 'boolean' }, ranges: { type: 'array', items: { type: 'string', maxLength: 60 }, maxItems: 100 } } } },
    },
    async (request) => {
      const actor = request.user!;
      const ranges = request.body.ranges.map((r) => r.trim()).filter(Boolean);
      for (const r of ranges) {
        const problem = rangeProblem(r);
        if (problem) throw new FlowError(400, problem);
      }
      if (request.body.enabled && ranges.length === 0) throw new FlowError(400, 'Add at least one office address before switching this on.');
      const now = app.clock.now();
      const before = await getOfficeLogin(app.db);
      await withActor(app.db, actorOf(request), async (db) => {
        await setOfficeLogin(db, { enabled: request.body.enabled, ranges }, actor.id, now);
        await logSecurity(db, { event: 'office_login_changed', at: now, actorId: actor.id, ...requestInfo(request), detail: { from: before, to: { enabled: request.body.enabled, ranges } } });
      }).catch(rethrowRefusal);
      return { ok: true };
    },
  );

  app.get<{ Querystring: { limit?: number } }>(
    '/security-log',
    { config: { permission: 'security.log.view' }, schema: { querystring: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 500 } } } } },
    async (request) => {
      const { rows } = await app.db.query(
        `SELECT l.id, l.at, l.event, l.user_id, u.full_name AS user_name, l.actor_id, a.full_name AS actor_name,
                host(l.ip) AS ip, l.user_agent, l.detail
         FROM erp.security_log l
         LEFT JOIN erp.app_user u ON u.id = l.user_id
         LEFT JOIN erp.app_user a ON a.id = l.actor_id
         ORDER BY l.id DESC LIMIT $1`,
        [request.query.limit ?? 100],
      );
      return { entries: rows };
    },
  );
}

async function assertOwnerCode(app: FastifyInstance, ownerId: number, code: string): Promise<void> {
  const { rows } = await app.db.query<{ totp_secret_enc: string | null }>('SELECT totp_secret_enc FROM erp.app_user WHERE id = $1', [ownerId]);
  const sealed = rows[0]?.totp_secret_enc;
  const step = sealed ? verifyTotp(decrypt(sealed, app.authConfig.encryptionKey), code, app.clock.now().getTime()) : null;
  if (step === null) throw new FlowError(401, 'Your own 2-step code is wrong.');
  const { rowCount } = await app.db.query('INSERT INTO erp.totp_used (user_id, time_step) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ownerId, step]);
  if (rowCount === 0) throw new FlowError(401, 'This code has already been used. Wait for the next one.');
}

/** Turns a database guard (last Owner, missing reason, duplicate) into a message. */
function rethrowRefusal(err: unknown): never {
  if (isDbRefusal(err)) {
    const message = err.message.includes('last active Owner')
      ? 'The last active Owner cannot be disabled or lose the Owner role.'
      : err.code === '23505'
        ? 'This email or user name is already in use.'
        : 'The database refused this change: ' + err.message;
    throw new FlowError(409, message);
  }
  throw err;
}
