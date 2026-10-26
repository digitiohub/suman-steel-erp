import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { fastify, type FastifyInstance } from 'fastify';
import { FlowError } from './auth/flows.js';
import { registerGuard } from './auth/guard.js';
import { MakerCheckerError } from './auth/makerChecker.js';
import type { AuthConfig, ErpEnv } from './config.js';
import pg from 'pg';
import { isDatabaseReachable, type Pool } from './db.js';
import { registerActivityLogRoutes } from './routes/activityLog.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerCustomerRoutes } from './routes/customers.js';
import { registerImportRoutes } from './routes/imports.js';
import { registerListRoutes } from './routes/lists.js';
import { registerPartyChangeRoutes } from './routes/partyChanges.js';
import { registerVendorRoutes } from './routes/vendors.js';
import { FieldsError } from './parties/common.js';
import { registerNumberingRoutes } from './routes/numbering.js';
import { registerRoleRoutes } from './routes/roles.js';
import { registerTaxRoutes } from './routes/tax.js';
import { registerUserRoutes } from './routes/users.js';

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export interface AppOptions {
  auth: AuthConfig;
  logger?: boolean;
  /** Tests pass a clock they can move; production uses the real one. */
  clock?: Clock;
  /** Which kind of server this is (ERP_ENV); "dev" when not given. Only "demo" shows the DEMO banner. */
  erpEnv?: ErpEnv;
}

export interface HealthReply {
  /** "ok" means the server itself is running and answering. */
  status: 'ok';
  database: 'reachable' | 'unreachable';
  /** True only on a demo server (ERP_ENV=demo): every screen then shows the orange DEMO banner. */
  demo: boolean;
}

declare module 'fastify' {
  interface FastifyInstance {
    db: Pool;
    clock: Clock;
    authConfig: AuthConfig;
    sessionCookieMaxAgeSeconds: number;
  }
}

export async function buildApp(pool: Pool, options: AppOptions): Promise<FastifyInstance> {
  const hops = options.auth.trustProxy;
  const app = fastify({
    logger: options.logger ?? false,
    // Behind the hosting provider's proxy the real client address arrives in
    // X-Forwarded-For; only that many hops are believed (TRUST_PROXY). With 0,
    // the header is ignored, so nobody can fake an office address.
    trustProxy: hops === 0 ? false : (_address: string, hop: number) => hop < hops,
  });

  app.decorate('db', pool);
  app.decorate('clock', options.clock ?? systemClock);
  app.decorate('authConfig', options.auth);
  app.decorate('sessionCookieMaxAgeSeconds', 12 * 3600);

  await app.register(helmet);
  await app.register(cookie);
  await app.register(rateLimit, { global: false });

  // State-changing requests must come from the web app itself (plus SameSite=Strict on the cookie).
  app.addHook('onRequest', async (request, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
    const origin = request.headers.origin ?? originOf(request.headers.referer);
    if (!origin || !options.auth.origins.includes(origin)) {
      return reply.code(403).send({ error: 'This request did not come from the ERP itself and was refused.' });
    }
  });

  registerGuard(app);

  // A NUL character can never be stored (PostgreSQL text refuses it): refused in plain words, never a 500.
  app.addHook('preValidation', async (request, reply) => {
    if (hasNul(request.body) || hasNul(request.query) || hasNul(request.params)) {
      return reply.code(400).send({ error: 'A hidden control character (NUL) was found in the text. Retype the text and try again.' });
    }
  });

  app.setErrorHandler((err: unknown, request, reply) => {
    if (err instanceof FieldsError) {
      return reply.code(400).send({ error: err.message, fields: err.fields });
    }
    if (err instanceof FlowError) {
      return reply.code(err.statusCode).send({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
    if (err instanceof MakerCheckerError) {
      return reply.code(err.statusCode).send({ error: err.message });
    }
    const known = err as { validation?: unknown; statusCode?: number };
    if (known.validation) {
      return reply.code(400).send({ error: 'Some of the details entered are missing or not valid.' });
    }
    if (known.statusCode === 413) {
      return reply.code(413).send({ error: 'The file is larger than 5 MB. Split it into smaller files.' });
    }
    if (known.statusCode === 429) {
      return reply.code(429).send({ error: 'Too many attempts. Wait a minute and try again.' });
    }
    // A value the database cannot hold (a number or date out of range, text it cannot read): the checks
    // before it should have caught it; it is still the request's fault, said in plain words.
    if (err instanceof pg.DatabaseError && err.code?.startsWith('22')) {
      request.log.warn(err);
      return reply.code(400).send({ error: 'Some of the details entered are not valid.' });
    }
    request.log.error(err);
    return reply.code(known.statusCode ?? 500).send({ error: 'Something went wrong on the server. Please try again.' });
  });

  // HTTP 200 when the database answers, 503 when it does not, so an uptime
  // monitor can tell the two apart.
  app.get('/health', { config: { permission: 'public' } }, async (_request, reply) => {
    const database = (await isDatabaseReachable(pool)) ? 'reachable' : 'unreachable';
    const body: HealthReply = { status: 'ok', database, demo: options.erpEnv === 'demo' };
    return reply.code(database === 'reachable' ? 200 : 503).send(body);
  });

  registerAuthRoutes(app);
  registerUserRoutes(app);
  registerRoleRoutes(app);
  registerActivityLogRoutes(app);
  registerNumberingRoutes(app);
  registerCustomerRoutes(app);
  registerVendorRoutes(app);
  registerImportRoutes(app);
  registerPartyChangeRoutes(app);
  registerListRoutes(app);
  registerTaxRoutes(app);

  app.addHook('onClose', async () => {
    await pool.end();
  });

  return app;
}

function originOf(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  const url = URL.parse(referer);
  return url ? url.origin : undefined;
}

function hasNul(v: unknown, depth = 0): boolean {
  if (typeof v === 'string') return v.includes('\u0000');
  if (depth > 20 || v === null || typeof v !== 'object') return false;
  return Object.entries(v).some(([k, x]) => k.includes('\u0000') || hasNul(x, depth + 1));
}
