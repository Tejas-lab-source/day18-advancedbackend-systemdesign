import pg from 'pg';
import { log, sleep } from './log.ts';

export type Pool = pg.Pool;
export type Tx = pg.PoolClient;

/** Connects to the service's own database and creates its tables if they are missing. */
export async function openDatabase(url: string, schema: string): Promise<Pool> {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  // Without this handler, a dropped idle connection would stop the whole process.
  pool.on('error', (error) => log('DB', `idle connection lost: ${error.message}`));
  for (let attempt = 1; ; attempt++) {
    try {
      await pool.query('SELECT 1');
      break;
    } catch (error) {
      if (attempt === 20) throw error;
      await sleep(500); // Postgres may still be starting.
    }
  }
  // The lock stops two copies of a service from creating the tables at the same moment.
  await inTransaction(pool, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(18)');
    await tx.query(schema);
  });
  return pool;
}

/** Everything inside `work` is saved together, or not at all. */
export async function inTransaction<T>(pool: Pool, work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await pool.connect();
  let broken: Error | undefined;
  try {
    await tx.query('BEGIN');
    const result = await work(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch((e: Error) => (broken = e));
    throw error;
  } finally {
    tx.release(broken); // A broken connection is closed, not reused.
  }
}
