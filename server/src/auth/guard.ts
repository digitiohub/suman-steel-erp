// Every route declares the permission it needs; the server checks it on every
// request. A route without a declaration is refused (deny by default), and a
// test fails the build if one exists.
//
//   'public'     no login needed (login itself, set-up links, /health)
//   'session'    logged in with a password; 2-step may still be pending
//   'signed_in'  logged in and 2-step done; no particular permission
//   'owner'      logged in, 2-step done, and an Owner
//   'x.y'        logged in, 2-step done, and the role grants permission x.y
//   'any:x.y|z.w' logged in, 2-step done, and the role grants at least one of them (a screen that gathers
//                 several people's work, such as Approvals)
//
// The office-only check runs here too, on every request with a session.

import { authenticateConnector } from '../tally/connectorAuth.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { logSecurity, requestInfo } from './log.js';
import { isAllowedFrom, OUTSIDE_OFFICE_MESSAGE } from './office.js';
import { endSession, loadSession, SESSION_COOKIE, type LiveSession } from './sessions.js';
import { getSessionSettings } from './settings.js';
import { loadUser, type AuthUser } from './users.js';

export type Permission = 'public' | 'session' | 'signed_in' | 'owner' | 'connector' | (string & {});

export interface RouteDeclaration {
  method: string | string[];
  url: string;
  permission: Permission | undefined;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    permission?: Permission;
  }
  interface FastifyRequest {
    user?: AuthUser;
    session?: LiveSession;
  }
  interface FastifyInstance {
    routeDeclarations: RouteDeclaration[];
  }
}

export const SESSION_COOKIE_OPTIONS = {
  path: '/',
  httpOnly: true,
  secure: true,
  sameSite: 'strict' as const,
};

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, SESSION_COOKIE_OPTIONS);
}

export function registerGuard(app: FastifyInstance): void {
  app.decorate('routeDeclarations', []);

  app.addHook('onRoute', (route) => {
    app.routeDeclarations.push({ method: route.method, url: route.url, permission: route.config?.permission });
  });

  app.addHook('onRequest', async (request, reply) => {
    if (request.is404) return;
    const permission = request.routeOptions.config.permission;

    if (permission === undefined) {
      request.log.error({ url: request.url }, 'route has no permission declaration');
      return reply.code(403).send({ error: 'You do not have permission to do this.' });
    }
    if (permission === 'public') return;
    // The Tally connector: a key issued by an Owner, no browser session (src/tally/connectorAuth.ts).
    if (permission === 'connector') {
      await authenticateConnector(app, request, reply);
      return;
    }

    const outcome = await authenticate(app, request, reply);
    if (outcome !== 'ok') return;

    if (permission === 'session') return;
    if (!request.session!.totpVerified && !app.authConfig.twoStepOff) {
      return reply.code(401).send({ error: 'Enter your 2-step code first.', code: 'totp_required' });
    }
    if (permission === 'signed_in') return;
    if (permission === 'owner') {
      if (!request.user!.isOwner) return reply.code(403).send({ error: 'Only an Owner can do this.' });
      return;
    }
    const needed = permission.startsWith('any:') ? permission.slice(4).split('|') : [permission];
    if (!request.user!.isOwner && !needed.some((p) => request.user!.permissions.has(p))) {
      return reply.code(403).send({ error: 'You do not have permission to do this.' });
    }
  });
}

async function authenticate(app: FastifyInstance, request: FastifyRequest, reply: FastifyReply): Promise<'ok' | 'refused'> {
  const now = app.clock.now();
  const cookieValue = request.cookies[SESSION_COOKIE];
  if (!cookieValue) {
    await reply.code(401).send({ error: 'Please log in.', code: 'login_required' });
    return 'refused';
  }

  const session = await loadSession(app.db, cookieValue, now, await getSessionSettings(app.db));
  if (!session) {
    clearSessionCookie(reply);
    await reply.code(401).send({ error: 'Your session has ended. Please log in again.', code: 'login_required' });
    return 'refused';
  }

  const user = await loadUser(app.db, session.userId);
  if (!user || !user.isActive) {
    await endSession(app.db, session.idHash, now, 'user disabled');
    clearSessionCookie(reply);
    await reply.code(401).send({ error: 'Your session has ended. Please log in again.', code: 'login_required' });
    return 'refused';
  }

  if (!(await isAllowedFrom(app.db, user, request.ip, now))) {
    await logSecurity(app.db, { event: 'request_refused_outside', at: now, userId: user.id, ...requestInfo(request), detail: { url: request.url } });
    await reply.code(403).send({ error: OUTSIDE_OFFICE_MESSAGE, code: 'outside_office' });
    return 'refused';
  }

  request.user = user;
  request.session = session;
  return 'ok';
}
