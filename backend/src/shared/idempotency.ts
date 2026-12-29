import type { Request, RequestHandler } from 'express';
import { inTransaction, type Pool, type Tx } from './db.ts';
import { log, sleep } from './log.ts';

export type Reply = { status: number; body: Record<string, unknown> };

export const IDEMPOTENCY_SCHEMA = `
  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key        text PRIMARY KEY,
    status     int,
    body       jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  );`;

/**
 * Wraps an action so that the same Idempotency-Key does the work only once.
 * The key and the work are saved in ONE local transaction. So "work done but key
 * not saved" can never happen, even if this service crashes.
 */
export function idempotent(
  tag: string,
  pool: Pool,
  work: (tx: Tx, req: Request) => Promise<Reply>,
): RequestHandler {
  return async (req, res) => {
    const key = req.get('idempotency-key');
    if (!key) {
      res.status(400).json({ error: 'Idempotency-Key header is required' });
      return;
    }

    // SIMULATED FAULTS: the dashboard picks them, the orchestrator sends them here.
    const fault = process.env.DEMO_MODE === 'true' ? req.get('x-demo-fault') : undefined;
    if (fault === 'unavailable') {
      log(tag, `503 for ${key} (simulated fault)`);
      res.status(503).json({ error: 'service unavailable (simulated)' });
      return;
    }

    const { reply, repeated } = await inTransaction(pool, async (tx) => {
      // If another request with this key is still running, this INSERT waits for it.
      const claim = await tx.query(
        'INSERT INTO idempotency_keys (key) VALUES ($1) ON CONFLICT DO NOTHING', [key]);
      if (claim.rowCount === 0) {
        const saved = await tx.query<Reply>(
          'SELECT status, body FROM idempotency_keys WHERE key = $1', [key]);
        return { reply: saved.rows[0]!, repeated: true };
      }
      const reply = fault === 'reject'
        ? { status: 409, body: { error: 'rejected (simulated)' } }
        : await work(tx, req);
      await tx.query('UPDATE idempotency_keys SET status = $2, body = $3 WHERE key = $1',
        [key, reply.status, reply.body]);
      return { reply, repeated: false };
    });

    log(tag, repeated
      ? `${key}: seen before, sending the saved reply (${reply.status}), no work done`
      : `${key}: ${reply.status} ${JSON.stringify(reply.body)}`);

    if (fault === 'slow-reply') {
      // The work IS saved, but the caller will give up before it hears about it.
      log(tag, `${key}: work is done, but the reply is late (simulated fault)`);
      await sleep(Number(process.env.SLOW_REPLY_MS ?? 4000));
    }
    res.status(reply.status).json(reply.body);
  };
}
