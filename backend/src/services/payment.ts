import type { Express } from 'express';
import { openDatabase } from '../shared/db.ts';
import { idempotent, IDEMPOTENCY_SCHEMA } from '../shared/idempotency.ts';
import { createApp } from '../shared/server.ts';

// SIMULATED payments. No real money and no real payment provider.
// `payments` holds the current state of each booking's payment.
// `ledger` is the history: one row each time money moves. We never change or delete a row,
// so a double charge would be visible as two CHARGE rows.
const SCHEMA = `
  ${IDEMPOTENCY_SCHEMA}
  CREATE TABLE IF NOT EXISTS payments (
    booking_id text PRIMARY KEY,
    amount     int  NOT NULL,
    status     text NOT NULL CHECK (status IN ('CHARGED', 'REFUNDED', 'CANCELLED'))
  );
  CREATE TABLE IF NOT EXISTS ledger (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    booking_id text NOT NULL,
    kind       text NOT NULL CHECK (kind IN ('CHARGE', 'REFUND')),
    amount     int  NOT NULL
  );`;

const TAG = 'PAYMENT';

export async function createPaymentApp(databaseUrl: string): Promise<Express> {
  const pool = await openDatabase(databaseUrl, SCHEMA);
  const app = createApp(pool);

  // STEP: take the money.
  app.post('/payments', idempotent(TAG, pool, async (tx, req) => {
    const { bookingId, amount } = req.body;
    const created = await tx.query(
      `INSERT INTO payments (booking_id, amount, status) VALUES ($1, $2, 'CHARGED')
       ON CONFLICT DO NOTHING`, [bookingId, amount]);
    if (created.rowCount === 0) {
      // The refund arrived before this (late) charge. Do not take money now.
      return { status: 409, body: { error: 'this booking was already cancelled' } };
    }
    await tx.query(`INSERT INTO ledger (booking_id, kind, amount) VALUES ($1, 'CHARGE', $2)`,
      [bookingId, amount]);
    return { status: 201, body: { status: 'CHARGED', amount } };
  }));

  // COMPENSATION: a refund is a new action. It does not delete the charge.
  app.post('/payments/:bookingId/refund', idempotent(TAG, pool, async (tx, req) => {
    const { bookingId } = req.params;
    // If the charge never arrived, leave a CANCELLED marker. It blocks a charge that comes late.
    const marker = await tx.query(
      `INSERT INTO payments (booking_id, amount, status) VALUES ($1, 0, 'CANCELLED')
       ON CONFLICT DO NOTHING`, [bookingId]);
    if (marker.rowCount === 1) return { status: 200, body: { status: 'CANCELLED', note: 'nothing was charged' } };

    const refunded = await tx.query<{ amount: number }>(
      `UPDATE payments SET status = 'REFUNDED' WHERE booking_id = $1 AND status = 'CHARGED'
       RETURNING amount`, [bookingId]);
    if (refunded.rowCount === 0) return { status: 409, body: { error: 'cannot be refunded' } };
    const { amount } = refunded.rows[0]!;
    await tx.query(`INSERT INTO ledger (booking_id, kind, amount) VALUES ($1, 'REFUND', $2)`,
      [bookingId, amount]);
    return { status: 200, body: { status: 'REFUNDED', amount } };
  }));

  // STATUS CHECK: used after a timeout, to learn if the money was really taken.
  app.get('/payments/:bookingId', async (req, res) => {
    const found = await pool.query(
      'SELECT status, amount FROM payments WHERE booking_id = $1', [req.params.bookingId]);
    if (found.rowCount === 0) res.status(404).json({ error: 'not found' });
    else res.json(found.rows[0]);
  });

  app.get('/stats', async (_req, res) => {
    const stats = await pool.query(`
      SELECT count(*) FILTER (WHERE kind = 'CHARGE')::int                    AS charges,
             count(*) FILTER (WHERE kind = 'REFUND')::int                    AS refunds,
             coalesce(sum(amount) FILTER (WHERE kind = 'CHARGE'), 0)::int    AS charged,
             coalesce(sum(amount) FILTER (WHERE kind = 'REFUND'), 0)::int    AS refunded,
             (SELECT count(*)::int FROM (
                SELECT 1 FROM ledger WHERE kind = 'CHARGE'
                GROUP BY booking_id HAVING count(*) > 1) AS twice)           AS "doubleCharges"
      FROM ledger`);
    res.json(stats.rows[0]);
  });

  if (process.env.DEMO_MODE === 'true') {
    app.post('/demo/reset', async (_req, res) => {
      await pool.query('TRUNCATE payments, ledger, idempotency_keys');
      res.json({ ok: true });
    });
  }
  return app;
}
