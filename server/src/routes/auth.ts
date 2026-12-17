// Login, 2-step verification, recovery codes, logout, own password, set-up links.

import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import {
  beginTotpSetup,
  changePassword,
  confirmTotpSetup,
  describeSetupLink,
  loginWithPassword,
  logout,
  setPasswordFromLink,
  useRecoveryCode,
  verifyTotpStep,
} from '../auth/flows.js';
import { clearSessionCookie, SESSION_COOKIE_OPTIONS } from '../auth/guard.js';
import { requestInfo } from '../auth/log.js';
import { MIN_PASSWORD_LENGTH, RECOMMENDED_PASSWORD_LENGTH } from '../auth/password.js';
import { SESSION_COOKIE } from '../auth/sessions.js';

// Login and 2-step endpoints are rate-limited per address (the account limit is the lockout).
const LOGIN_RATE = { max: 20, timeWindow: '1 minute' };

const text = { type: 'string', minLength: 1, maxLength: 200 };

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post<{ Body: { login: string; password: string } }>(
    '/auth/login',
    {
      config: { permission: 'public', rateLimit: LOGIN_RATE },
      schema: { body: { type: 'object', required: ['login', 'password'], properties: { login: text, password: text } } },
    },
    async (request, reply) => {
      const result = await loginWithPassword(app, request.body.login, request.body.password, requestInfo(request));
      reply.setCookie(SESSION_COOKIE, result.cookieValue, sessionCookieOptions(app));
      return { next: result.next };
    },
  );

  app.get('/auth/me', { config: { permission: 'session' } }, async (request) => {
    const user = request.user!;
    return {
      user: { id: user.id, fullName: user.fullName, email: user.email, username: user.username, roles: user.roles, isOwner: user.isOwner, permissions: [...user.permissions] },
      totpSetUp: user.totpSetUp,
      totpVerified: request.session!.totpVerified,
      twoStepLogin: !app.authConfig.twoStepOff,
    };
  });

  app.post('/auth/totp/setup', { config: { permission: 'session', rateLimit: LOGIN_RATE } }, async (request) => {
    const setup = await beginTotpSetup(app, request.user!);
    const qrSvg = await QRCode.toString(setup.otpauthUrl, { type: 'svg', margin: 1, width: 220 });
    return { secret: setup.secret, otpauthUrl: setup.otpauthUrl, qrSvg };
  });

  app.post<{ Body: { code: string } }>(
    '/auth/totp/confirm',
    { config: { permission: 'session', rateLimit: LOGIN_RATE }, schema: codeSchema },
    async (request, reply) => {
      const result = await confirmTotpSetup(app, request.user!, request.session!, request.body.code, requestInfo(request));
      reply.setCookie(SESSION_COOKIE, result.cookieValue, sessionCookieOptions(app));
      return { recoveryCodes: result.recoveryCodes };
    },
  );

  app.post<{ Body: { code: string } }>(
    '/auth/totp/verify',
    { config: { permission: 'session', rateLimit: LOGIN_RATE }, schema: codeSchema },
    async (request, reply) => {
      const cookieValue = await verifyTotpStep(app, request.user!, request.session!, request.body.code, requestInfo(request));
      reply.setCookie(SESSION_COOKIE, cookieValue, sessionCookieOptions(app));
      return { ok: true };
    },
  );

  app.post<{ Body: { code: string } }>(
    '/auth/recovery',
    { config: { permission: 'session', rateLimit: LOGIN_RATE }, schema: codeSchema },
    async (request, reply) => {
      const result = await useRecoveryCode(app, request.user!, request.session!, request.body.code, requestInfo(request));
      reply.setCookie(SESSION_COOKIE, result.cookieValue, sessionCookieOptions(app));
      return { ok: true, remaining: result.remaining };
    },
  );

  app.post('/auth/logout', { config: { permission: 'session' } }, async (request, reply) => {
    await logout(app, request.user!, request.session!, requestInfo(request));
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.post<{ Body: { currentPassword: string; code?: string; newPassword: string } }>(
    '/auth/password/change',
    {
      config: { permission: 'signed_in', rateLimit: LOGIN_RATE },
      schema: { body: { type: 'object', required: ['currentPassword', 'newPassword'], properties: { currentPassword: text, code: text, newPassword: text } } },
    },
    async (request) => {
      await changePassword(app, request.user!, request.session!, request.body, requestInfo(request));
      return { ok: true };
    },
  );

  app.get('/auth/password-rules', { config: { permission: 'public' } }, async () => ({
    minLength: MIN_PASSWORD_LENGTH,
    recommendedLength: RECOMMENDED_PASSWORD_LENGTH,
  }));

  app.get<{ Params: { token: string } }>(
    '/auth/setup/:token',
    { config: { permission: 'public', rateLimit: LOGIN_RATE } },
    async (request) => describeSetupLink(app, request.params.token),
  );

  app.post<{ Params: { token: string }; Body: { password: string } }>(
    '/auth/setup/:token',
    {
      config: { permission: 'public', rateLimit: LOGIN_RATE },
      schema: { body: { type: 'object', required: ['password'], properties: { password: text } } },
    },
    async (request, reply) => {
      const result = await setPasswordFromLink(app, request.params.token, request.body.password, requestInfo(request));
      reply.setCookie(SESSION_COOKIE, result.cookieValue, sessionCookieOptions(app));
      return { next: 'totp_setup' };
    },
  );
}

const codeSchema = { body: { type: 'object', required: ['code'], properties: { code: { type: 'string', minLength: 1, maxLength: 40 } } } };

function sessionCookieOptions(app: FastifyInstance) {
  return { ...SESSION_COOKIE_OPTIONS, maxAge: app.sessionCookieMaxAgeSeconds };
}
