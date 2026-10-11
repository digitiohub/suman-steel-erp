import { fastify, type FastifyInstance } from 'fastify';
import { isDatabaseReachable, type Pool } from './db.js';

export interface HealthReply {
  /** "ok" means the server itself is running and answering. */
  status: 'ok';
  database: 'reachable' | 'unreachable';
}

export function buildApp(pool: Pool, options: { logger?: boolean } = {}): FastifyInstance {
  const app = fastify({ logger: options.logger ?? false });

  // The only endpoint in step 1.1. HTTP 200 when the database answers,
  // 503 when it does not, so an uptime monitor can tell the two apart.
  app.get('/health', async (_request, reply) => {
    const database = (await isDatabaseReachable(pool)) ? 'reachable' : 'unreachable';
    const body: HealthReply = { status: 'ok', database };
    return reply.code(database === 'reachable' ? 200 : 503).send(body);
  });

  app.addHook('onClose', async () => {
    await pool.end();
  });

  return app;
}
