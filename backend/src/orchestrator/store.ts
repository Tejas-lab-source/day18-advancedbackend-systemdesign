import { inTransaction, type Pool, type Tx } from '../shared/db.ts';
import { log } from '../shared/log.ts';
import { STEP_NAMES, type EventLevel, type Faults, type Saga, type SagaStatus, type Step } from './types.ts';

// The saga lives in this database, not in memory. That is why a restart can continue it.
export const SAGA_SCHEMA = `
  CREATE TABLE IF NOT EXISTS sagas (
    id          text PRIMARY KEY,
    request_key text NOT NULL UNIQUE,   -- a double click must not create two bookings
    flight_id   text NOT NULL,
    hotel_id    text NOT NULL,
    amount      int  NOT NULL,
    status      text NOT NULL DEFAULT 'RUNNING',
    faults      jsonb NOT NULL DEFAULT '{}',
    lease_owner text,                   -- which orchestrator works on it now
    lease_until timestamptz,            -- after this time another one may take it
    created_at  timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS sagas_unfinished ON sagas (created_at)
    WHERE status IN ('RUNNING', 'COMPENSATING');
  CREATE TABLE IF NOT EXISTS saga_steps (
    saga_id       text NOT NULL REFERENCES sagas ON DELETE CASCADE,
    position      int  NOT NULL,
    name          text NOT NULL,
    status        text NOT NULL DEFAULT 'PENDING',
    attempts      int  NOT NULL DEFAULT 0,
    undo_attempts int  NOT NULL DEFAULT 0,
    PRIMARY KEY (saga_id, position)
  );
  CREATE TABLE IF NOT EXISTS saga_events (
    id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    saga_id text NOT NULL REFERENCES sagas ON DELETE CASCADE,
    at      timestamptz NOT NULL DEFAULT now(),
    level   text NOT NULL,
    message text NOT NULL
  );
  CREATE INDEX IF NOT EXISTS saga_events_by_saga ON saga_events (saga_id, id);`;

/** Another orchestrator took over this booking. We must stop working on it. */
export class LeaseLostError extends Error {}

const SAGA_WITH_STEPS = `
  SELECT s.id, s.flight_id AS "flightId", s.hotel_id AS "hotelId", s.amount, s.status, s.faults,
         s.created_at AS "createdAt", s.finished_at AS "finishedAt",
         (SELECT json_agg(json_build_object('name', t.name, 'status', t.status,
                   'attempts', t.attempts, 'undoAttempts', t.undo_attempts) ORDER BY t.position)
          FROM saga_steps t WHERE t.saga_id = s.id) AS steps
  FROM sagas s`;

export type NewSaga = {
  id: string; requestKey: string; flightId: string; hotelId: string; amount: number; faults: Faults;
};

export class SagaStore {
  readonly pool: Pool;
  /** Name of this orchestrator process. Used as the lease owner. */
  readonly owner: string;

  constructor(pool: Pool, owner: string) {
    this.pool = pool;
    this.owner = owner;
  }

  /** Saves a new booking. If the same request came before, returns the id of the first one. */
  async create(saga: NewSaga): Promise<string> {
    return inTransaction(this.pool, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO sagas (id, request_key, flight_id, hotel_id, amount, faults)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (request_key) DO NOTHING`,
        [saga.id, saga.requestKey, saga.flightId, saga.hotelId, saga.amount, saga.faults]);
      if (inserted.rowCount === 0) {
        const first = await tx.query<{ id: string }>(
          'SELECT id FROM sagas WHERE request_key = $1', [saga.requestKey]);
        return first.rows[0]!.id;
      }
      for (const [position, name] of STEP_NAMES.entries()) {
        await tx.query('INSERT INTO saga_steps (saga_id, position, name) VALUES ($1, $2, $3)',
          [saga.id, position, name]);
      }
      await this.addEvent(tx, saga.id, 'info', 'Booking started and saved in the database');
      return saga.id;
    });
  }

  /**
   * Takes unfinished bookings that nobody is working on: new ones, and ones whose
   * orchestrator died. SKIP LOCKED lets several orchestrators do this at the same time
   * without waiting for each other or taking the same booking.
   */
  async claim(limit: number, leaseMs: number): Promise<Saga[]> {
    const claimed = await inTransaction(this.pool, async (tx) => {
      const free = await tx.query<{ id: string; lease_owner: string | null }>(
        `SELECT id, lease_owner FROM sagas
         WHERE status IN ('RUNNING', 'COMPENSATING') AND (lease_until IS NULL OR lease_until < now())
         ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit]);
      const ids = free.rows.map((row) => row.id);
      if (ids.length === 0) return ids;
      await tx.query(
        `UPDATE sagas SET lease_owner = $2, lease_until = now() + $3 * interval '1 ms'
         WHERE id = ANY($1)`, [ids, this.owner, leaseMs]);
      for (const { id, lease_owner } of free.rows) {
        if (lease_owner) {
          await this.addEvent(tx, id, 'warn',
            'RESUMED: the last orchestrator stopped in the middle, continuing from the saved state');
        }
      }
      return ids;
    });
    if (claimed.length === 0) return [];
    const sagas = await this.pool.query<Saga>(`${SAGA_WITH_STEPS} WHERE s.id = ANY($1)`, [claimed]);
    return sagas.rows;
  }

  /** "I am still alive and still working on this." */
  async renewLease(sagaId: string, leaseMs: number): Promise<void> {
    await this.pool.query(
      `UPDATE sagas SET lease_until = now() + $3 * interval '1 ms'
       WHERE id = $1 AND lease_owner = $2`, [sagaId, this.owner, leaseMs]);
  }

  /**
   * Saves the booking's status, one step and the log line together.
   * It only works while we own the lease, so an old, frozen orchestrator cannot
   * overwrite the work of the one that replaced it.
   */
  async save(saga: Saga, step: Step | undefined, level: EventLevel, message: string): Promise<void> {
    const stopped = !['RUNNING', 'COMPENSATING'].includes(saga.status);
    const finished = ['CONFIRMED', 'CANCELLED'].includes(saga.status);
    await inTransaction(this.pool, async (tx) => {
      const updated = await tx.query(
        `UPDATE sagas SET status = $3,
                finished_at = CASE WHEN $5 THEN now() END,
                lease_owner = CASE WHEN $4 THEN NULL ELSE lease_owner END,
                lease_until = CASE WHEN $4 THEN NULL ELSE lease_until END
         WHERE id = $1 AND lease_owner = $2`,
        [saga.id, this.owner, saga.status, stopped, finished]);
      if (updated.rowCount === 0) throw new LeaseLostError(saga.id);
      if (step) {
        await tx.query(
          `UPDATE saga_steps SET status = $3, attempts = $4, undo_attempts = $5
           WHERE saga_id = $1 AND name = $2`,
          [saga.id, step.name, step.status, step.attempts, step.undoAttempts]);
      }
      await this.addEvent(tx, saga.id, level, message);
    });
  }

  /** The demo crash must happen once, not again after the restart. */
  async forgetCrash(sagaId: string): Promise<void> {
    await inTransaction(this.pool, async (tx) => {
      await tx.query(`UPDATE sagas SET faults = faults - 'crashAt' WHERE id = $1`, [sagaId]);
      await this.addEvent(tx, sagaId, 'error', 'DEMO: killing the orchestrator now, before it can save the result');
    });
  }

  /** A person fixed the problem and pressed "try again". Returns false if it was not waiting. */
  async retryAfterHuman(sagaId: string): Promise<boolean> {
    return inTransaction(this.pool, async (tx) => {
      const found = await tx.query(
        `SELECT 1 FROM sagas WHERE id = $1 AND status = 'NEEDS_HUMAN' FOR UPDATE`, [sagaId]);
      if (found.rowCount === 0) return false;
      // Stuck while undoing? Continue undoing. Otherwise continue forward.
      const undo = await tx.query(
        `UPDATE saga_steps SET status = 'UNDOING', undo_attempts = 0
         WHERE saga_id = $1 AND status = 'UNDO_FAILED'`, [sagaId]);
      const backward = undo.rowCount! > 0;
      if (!backward) {
        await tx.query(
          `UPDATE saga_steps SET status = 'RUNNING', attempts = 0
           WHERE saga_id = $1 AND status = 'UNSURE'`, [sagaId]);
      }
      // The simulated fault is "repaired" too, otherwise it would fail again.
      await tx.query(`UPDATE sagas SET status = $2, faults = '{}' WHERE id = $1`,
        [sagaId, backward ? 'COMPENSATING' : 'RUNNING']);
      await this.addEvent(tx, sagaId, 'info', 'A human fixed the problem and pressed "Try again"');
      return true;
    });
  }

  async list(limit: number) {
    return (await this.pool.query(`${SAGA_WITH_STEPS} ORDER BY s.created_at DESC, s.id LIMIT $1`, [limit])).rows;
  }

  async get(sagaId: string) {
    const saga = await this.pool.query<Saga>(`${SAGA_WITH_STEPS} WHERE s.id = $1`, [sagaId]);
    if (!saga.rows[0]) return undefined;
    const events = await this.pool.query<{ id: string; at: Date; level: EventLevel; message: string }>(
      'SELECT id, at, level, message FROM saga_events WHERE saga_id = $1 ORDER BY id', [sagaId]);
    return { ...saga.rows[0], events: events.rows };
  }

  async countByStatus(...statuses: SagaStatus[]): Promise<number> {
    const result = await this.pool.query('SELECT count(*)::int AS n FROM sagas WHERE status = ANY($1)', [statuses]);
    return result.rows[0].n;
  }

  private async addEvent(tx: Tx, sagaId: string, level: EventLevel, message: string): Promise<void> {
    await tx.query('INSERT INTO saga_events (saga_id, level, message) VALUES ($1, $2, $3)',
      [sagaId, level, message]);
    log('SAGA', `${sagaId} ${message}`);
  }
}
