// Every write that the activity log should attribute to a person runs inside
// withActor(): one transaction with erp.user_id / erp.ip / erp.user_agent /
// erp.reason set for that transaction only. The audit triggers read them.

import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { Pool } from './db.js';

export interface Actor {
  userId: number | null;
  ip: string | null;
  userAgent: string | null;
  reason?: string | null;
}

export function actorOf(request: FastifyRequest, reason?: string | null): Actor {
  return { userId: request.user?.id ?? null, ip: request.ip, userAgent: request.headers['user-agent'] ?? null, reason: reason ?? null };
}

export async function setActor(db: pg.PoolClient, actor: Actor): Promise<void> {
  await db.query(
    `SELECT set_config('erp.user_id', $1, true), set_config('erp.ip', $2, true),
            set_config('erp.user_agent', $3, true), set_config('erp.reason', $4, true)`,
    [actor.userId === null ? '' : String(actor.userId), actor.ip ?? '', actor.userAgent ?? '', actor.reason ?? ''],
  );
}

/** Runs `work` in one transaction with the actor set, so the activity log says who. */
export async function withActor<T>(pool: Pool, actor: Actor, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setActor(client, actor);
    const result = await work(client);
    // A refused statement whose error was caught still aborts the transaction, and COMMIT then answers ROLLBACK:
    // never report as saved what the database undid.
    const done = await client.query('COMMIT');
    if (done.command === 'ROLLBACK') throw new Error('The transaction was rolled back by the database: nothing was saved.');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
