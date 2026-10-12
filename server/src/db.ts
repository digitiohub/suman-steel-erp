import pg from 'pg';

// Ids are bigint; pg would hand them over as strings. Our ids stay far below 2^53.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));

export type Pool = pg.Pool;
/** Anything that can run a query: the pool, or one client inside a transaction. */
export type Db = pg.Pool | pg.PoolClient;

export function createPool(databaseUrl: string): Pool {
  return new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2_000 });
}

/** True when the database answers a trivial query. Never throws. */
export async function isDatabaseReachable(pool: Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

/** Runs `work` inside one transaction; rolls back if it throws. */
export async function withTransaction<T>(pool: Pool, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** True when a database error is one of our own guards (restrict_violation) or a constraint. */
export function isDbRefusal(err: unknown): err is pg.DatabaseError {
  return err instanceof pg.DatabaseError && ['23505', '23514', '23001', '23503'].includes(err.code ?? '');
}
