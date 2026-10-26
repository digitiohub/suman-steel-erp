import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';

const auth = { encryptionKey: randomBytes(32), origins: ['https://erp.test'], appUrl: 'https://erp.test', trustProxy: 0, issuer: 'SUMAN STEELS ERP' };

describe('GET /health', () => {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  const live = buildApp(createPool(databaseUrl), { auth });
  // Nothing listens on port 1, so this connection is refused at once.
  const noDatabase = buildApp(createPool('postgres://nobody:nobody@127.0.0.1:1/nothing'), { auth });

  afterAll(async () => {
    await (await live).close();
    await (await noDatabase).close();
  });

  it('answers 200, status ok, database reachable — when the database answers', async () => {
    const res = await (await live).inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', database: 'reachable', demo: false });
  });

  it('answers 503, database unreachable — when the database does not answer', async () => {
    const res = await (await noDatabase).inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'ok', database: 'unreachable', demo: false });
  });

  // DEMO-BANNER: only a demo server says it is one; dev, test and live never do, so the banner never shows there.
  it.each([
    ['demo', true],
    ['dev', false],
    ['test', false],
    ['live', false],
  ] as const)('DEMO-BANNER — ERP_ENV=%s answers demo: %s', async (erpEnv, demo) => {
    const app = await buildApp(createPool(databaseUrl), { auth, erpEnv });
    try {
      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.json().demo).toBe(demo);
    } finally {
      await app.close();
    }
  });

  it('sends the standard security headers on every reply', async () => {
    const res = await (await live).inject({ method: 'GET', url: '/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBeDefined();
    expect(res.headers['content-security-policy']).toBeDefined();
  });
});
