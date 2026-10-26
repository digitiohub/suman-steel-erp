// Starts the server: settings, the demo-data lock, then listening.

import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { assertNoDemoData } from './demoLock.js';

export async function startServer(env: NodeJS.ProcessEnv = process.env, options: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const config = loadConfig(env);
  const pool = createPool(config.databaseUrl);
  try {
    await assertNoDemoData(pool, config.erpEnv);
  } catch (err) {
    await pool.end();
    throw err;
  }
  const app = await buildApp(pool, { auth: config.auth, logger: options.logger ?? true, erpEnv: config.erpEnv });
  await app.listen({ host: config.host, port: config.port });
  return app;
}
