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
import { originVerdict, REFUSED } from './originCheck.js';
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
import { registerProductRoutes } from './routes/products.js';
import { registerGrnRoutes } from './routes/grns.js';
import { registerPurchaseOrderRoutes } from './routes/purchaseOrders.js';
import { registerRequisitionRoutes } from './routes/requisitions.js';
import { registerStockRoutes } from './routes/stock.js';
import { registerQualityRoutes } from './routes/quality.js';
import { registerTallyRoutes } from './routes/tally.js';
import { registerRfqRoutes } from './routes/rfq.js';
import { registerSalesOrderRoutes } from './routes/salesOrders.js';
import { registerSalesReportRoutes } from './routes/salesReports.js';
import { registerQuotationRoutes } from './routes/quotations.js';
import { registerPurchaseBillRoutes } from './routes/purchaseBills.js';
import { registerTransporterBillRoutes } from './routes/transporterBills.js';
import { registerDebitNoteRoutes } from './routes/debitNotes.js';
import { registerSalesRoutes } from './routes/sales.js';
import { registerDispatchRoutes } from './routes/dispatch.js';
import { registerMoneyRoutes } from './routes/money.js';
import { registerStockControlRoutes } from './routes/stockControl.js';
import { registerComplaintRoutes } from './routes/complaints.js';
import { registerJobWorkRoutes } from './routes/jobWork.js';
import { registerReportRoutes } from './routes/reports.js';
import { registerCollectionRoutes } from './routes/collections.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerBranchRoutes } from './routes/branches.js';
import { registerCustomer360Routes } from './routes/customer360.js';
import { registerDataExportRoutes } from './routes/dataExport.js';
import { registerGstr2bRoutes } from './routes/gstr2b.js';
import { registerNestingRoutes } from './routes/nesting.js';
import { registerOwnMaterialRoutes } from './routes/ownMaterial.js';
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

const DIAGNOSTICS = '/demo/diagnostics';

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
  // One rule for every POST, PUT, PATCH and DELETE: src/originCheck.ts.
  const demo = options.erpEnv === 'demo';
  app.addHook('onRequest', async (request, reply) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return;
    // The Tally connector is not a web page: it sends a key, never a cookie, so there is nothing for a forged page to ride on.
    if (request.routeOptions.config.permission === 'connector') return;
    // The DEMO diagnostics only report what the check sees; they change nothing.
    if (demo && request.routeOptions.url === DIAGNOSTICS) return;
    const verdict = originVerdict(request.headers, options.auth.origins, demo);
    if (demo) {
      // DEMO only: what the server received, so a refusal in a codespace can be explained from the log.
      // The route pattern is logged, never the address itself (a set-up link carries its token).
      request.log.info({ originCheck: { route: `${request.method} ${request.routeOptions.url ?? '(unknown)'}`, ...verdict.seen, allowed: options.auth.origins, ok: verdict.ok, reason: verdict.reason } }, 'DEMO origin check');
    }
    if (!verdict.ok) {
      const seenFrom = verdict.seen.origin ?? verdict.seen.refererOrigin ?? 'nowhere';
      return reply.code(403).send({
        error: demo ? `${REFUSED} (DEMO preview: it said it came from ${seenFrom}; this preview accepts ${options.auth.origins.join(', ')}. Open /demo/diagnostics for details.)` : REFUSED,
      });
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

  // DEMO only: what the origin check sees for a request from this page (docs/ops/demo_preview.md).
  // On any other server the address does not exist (404). Never shows a cookie, token or key.
  app.post(DIAGNOSTICS, { config: { permission: 'public' } }, async (request, reply) => {
    if (!demo) return reply.code(404).send({ error: 'Not found.' });
    const verdict = originVerdict(request.headers, options.auth.origins, demo);
    return { erpEnv: options.erpEnv, appUrl: options.auth.appUrl, allowed: options.auth.origins, ...verdict };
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
  registerProductRoutes(app);
  registerRequisitionRoutes(app);
  registerPurchaseOrderRoutes(app);
  registerGrnRoutes(app);
  registerStockRoutes(app);
  registerQualityRoutes(app);
  registerPurchaseBillRoutes(app);
  registerTransporterBillRoutes(app);
  registerDebitNoteRoutes(app);
  registerTallyRoutes(app);
  registerSalesRoutes(app);
  registerSalesOrderRoutes(app);
  registerQuotationRoutes(app);
  registerSalesReportRoutes(app);
  registerRfqRoutes(app);
  registerDispatchRoutes(app);
  registerMoneyRoutes(app);
  registerStockControlRoutes(app);
  registerComplaintRoutes(app);
  registerJobWorkRoutes(app);
  registerReportRoutes(app);
  registerCollectionRoutes(app);
  registerSettingsRoutes(app);
  registerDataExportRoutes(app);
  registerGstr2bRoutes(app);
  registerBranchRoutes(app);
  registerOwnMaterialRoutes(app);
  registerNestingRoutes(app);
  registerCustomer360Routes(app);

  app.addHook('onClose', async () => {
    await pool.end();
  });

  return app;
}


function hasNul(v: unknown, depth = 0): boolean {
  if (typeof v === 'string') return v.includes('\u0000');
  if (depth > 20 || v === null || typeof v !== 'object') return false;
  return Object.entries(v).some(([k, x]) => k.includes('\u0000') || hasNul(x, depth + 1));
}
