import type { Express } from 'express';
import { inTransaction, openDatabase } from '../shared/db.ts';
import { idempotent, IDEMPOTENCY_SCHEMA } from '../shared/idempotency.ts';
import { createApp } from '../shared/server.ts';

// Seats and hotel rooms follow the same rules: hold one, confirm it, or release it.
// Flight and hotel use this same code, but as two processes with two databases.
//
//   HELD ──confirm──> CONFIRMED
//     └────release──> RELEASED

export type InventoryOptions = {
  tag: string;
  databaseUrl: string;
  /** false for flights: an issued ticket cannot be undone by the saga. */
  canReleaseConfirmed: boolean;
  /** Simulated starting stock. */
  stock: { id: string; total: number }[];
};

const SCHEMA = `
  ${IDEMPOTENCY_SCHEMA}
  CREATE TABLE IF NOT EXISTS stock (
    id    text PRIMARY KEY,
    total int NOT NULL,
    free  int NOT NULL CHECK (free >= 0)  -- last safety net against overselling
  );
  CREATE TABLE IF NOT EXISTS holds (
    booking_id text PRIMARY KEY,
    stock_id   text NOT NULL,
    status     text NOT NULL CHECK (status IN ('HELD', 'CONFIRMED', 'RELEASED'))
  );`;

export async function createInventoryApp(options: InventoryOptions): Promise<Express> {
  const { tag } = options;
  const pool = await openDatabase(options.databaseUrl, SCHEMA);
  const app = createApp(pool);

  const addStock = (id: string, total: number) => pool.query(
    'INSERT INTO stock (id, total, free) VALUES ($1, $2, $2) ON CONFLICT DO NOTHING', [id, total]);
  for (const item of options.stock) await addStock(item.id, item.total);

  // STEP: hold one item. It is "pending": nobody else can take it, but it is not sold yet.
  app.post('/holds', idempotent(tag, pool, async (tx, req) => {
    const { bookingId, stockId } = req.body;
    const hold = await tx.query(
      `INSERT INTO holds (booking_id, stock_id, status) VALUES ($1, $2, 'HELD')
       ON CONFLICT DO NOTHING`, [bookingId, stockId]);
    if (hold.rowCount === 0) {
      // The release arrived before this (late) request. Do not take a seat now.
      return { status: 409, body: { error: 'this booking was already cancelled' } };
    }
    // Check and decrease in one statement, so two bookings cannot both take the last one.
    const taken = await tx.query(
      'UPDATE stock SET free = free - 1 WHERE id = $1 AND free > 0', [stockId]);
    if (taken.rowCount === 0) {
      await tx.query('DELETE FROM holds WHERE booking_id = $1', [bookingId]);
      return { status: 409, body: { error: 'sold out' } };
    }
    return { status: 201, body: { status: 'HELD' } };
  }));

  // STEP: turn the hold into a final booking.
  app.post('/holds/:bookingId/confirm', idempotent(tag, pool, async (tx, req) => {
    const confirmed = await tx.query(
      `UPDATE holds SET status = 'CONFIRMED' WHERE booking_id = $1 AND status = 'HELD'`,
      [req.params.bookingId]);
    return confirmed.rowCount === 1
      ? { status: 200, body: { status: 'CONFIRMED' } }
      : { status: 409, body: { error: 'nothing is held for this booking' } };
  }));

  // COMPENSATION: give the item back.
  app.post('/holds/:bookingId/release', idempotent(tag, pool, async (tx, req) => {
    const { bookingId } = req.params;
    // If the hold never arrived, leave a RELEASED marker. It blocks a hold that comes late.
    const marker = await tx.query(
      `INSERT INTO holds (booking_id, stock_id, status) VALUES ($1, $2, 'RELEASED')
       ON CONFLICT DO NOTHING`, [bookingId, req.body.stockId]);
    if (marker.rowCount === 1) return { status: 200, body: { status: 'RELEASED', note: 'nothing was held' } };

    const releasable = options.canReleaseConfirmed ? ['HELD', 'CONFIRMED'] : ['HELD'];
    const released = await tx.query<{ stock_id: string }>(
      `UPDATE holds SET status = 'RELEASED' WHERE booking_id = $1 AND status = ANY($2)
       RETURNING stock_id`, [bookingId, releasable]);
    if (released.rowCount === 0) return { status: 409, body: { error: 'cannot be released' } };
    await tx.query('UPDATE stock SET free = free + 1 WHERE id = $1', [released.rows[0]!.stock_id]);
    return { status: 200, body: { status: 'RELEASED' } };
  }));

  // STATUS CHECK: used after a timeout, to learn what really happened.
  app.get('/holds/:bookingId', async (req, res) => {
    const found = await pool.query('SELECT status FROM holds WHERE booking_id = $1', [req.params.bookingId]);
    if (found.rowCount === 0) res.status(404).json({ error: 'not found' });
    else res.json(found.rows[0]);
  });

  app.get('/stats', async (_req, res) => {
    const stats = await pool.query(`
      SELECT s.id, s.total, s.free,
             count(*) FILTER (WHERE h.status = 'HELD')::int      AS held,
             count(*) FILTER (WHERE h.status = 'CONFIRMED')::int AS confirmed
      FROM stock s LEFT JOIN holds h ON h.stock_id = s.id
      GROUP BY s.id ORDER BY s.id`);
    res.json(stats.rows);
  });

  if (process.env.DEMO_MODE === 'true') {
    app.post('/demo/stock', async (req, res) => {
      await addStock(req.body.id, req.body.total);
      res.status(201).json({ ok: true });
    });
    app.post('/demo/reset', async (_req, res) => {
      await inTransaction(pool, (tx) => tx.query('TRUNCATE holds, stock, idempotency_keys'));
      for (const item of options.stock) await addStock(item.id, item.total);
      res.json({ ok: true });
    });
  }
  return app;
}
