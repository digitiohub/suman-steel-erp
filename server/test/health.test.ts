import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';

describe('GET /health', () => {
  const live = buildApp(createPool(loadConfig().databaseUrl));
  // Nothing listens on port 1, so this connection is refused at once.
  const noDatabase = buildApp(createPool('postgres://nobody:nobody@127.0.0.1:1/nothing'));

  afterAll(async () => {
    await live.close();
    await noDatabase.close();
  });

  it('answers 200, status ok, database reachable — when the database answers', async () => {
    const res = await live.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', database: 'reachable' });
  });

  it('answers 503, database unreachable — when the database does not answer', async () => {
    const res = await noDatabase.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'ok', database: 'unreachable' });
  });
});
