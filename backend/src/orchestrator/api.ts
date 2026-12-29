import { randomBytes } from 'node:crypto';
import type { Express } from 'express';
import { log } from '../shared/log.ts';
import { createApp } from '../shared/server.ts';
import { FLIGHT_STOCK, HOTEL_STOCK, TRIP_PRICE } from '../services/stock.ts';
import type { Config } from './config.ts';
import type { SagaStore } from './store.ts';
import { STEP_NAMES, type Faults } from './types.ts';
import type { SagaWorker } from './worker.ts';

const newBookingId = () => `BK-${randomBytes(4).toString('hex').toUpperCase()}`;
const MAX_RUSH = 100;

const allowed: Record<keyof Faults, readonly string[]> = {
  failStep: STEP_NAMES,
  failKind: ['reject', 'temporary', 'down', 'timeout'],
  undoFailStep: ['seat', 'hotel', 'payment'],
  undoFailKind: ['temporary', 'down'],
  crashAt: STEP_NAMES,
};

/** Keeps only known fault names and values. */
function readFaults(input: unknown): Faults {
  const source = (input ?? {}) as Record<string, unknown>;
  const entries = Object.entries(allowed)
    .filter(([name, values]) => values.includes(source[name] as string))
    .map(([name]) => [name, source[name]]);
  return Object.fromEntries(entries) as Faults;
}

export function createApi(store: SagaStore, worker: SagaWorker, config: Config): Express {
  const app = createApp(store.pool);
  const demoMode = process.env.DEMO_MODE === 'true';
  const startedAt = new Date();

  const book = (requestKey: string, flightId: string, faults: Faults) => store.create({
    id: newBookingId(), requestKey, flightId, hotelId: HOTEL_STOCK[0]!.id, amount: TRIP_PRICE, faults,
  });

  app.get('/api/orchestrator', (_req, res) => {
    res.json({ name: store.owner, startedAt });
  });

  app.post('/api/bookings', async (req, res) => {
    const requestKey = req.get('idempotency-key');
    if (!requestKey) return void res.status(400).json({ error: 'Idempotency-Key header is required' });
    const id = await book(requestKey, FLIGHT_STOCK[0]!.id, demoMode ? readFaults(req.body?.faults) : {});
    // 202 = accepted, not finished. The saga runs in the background.
    res.status(202).json({ id });
    void worker.poll();
  });

  app.get('/api/bookings', async (_req, res) => {
    res.json(await store.list(120));
  });

  app.get('/api/bookings/:id', async (req, res) => {
    const saga = await store.get(req.params.id);
    if (saga) res.json(saga);
    else res.status(404).json({ error: 'not found' });
  });

  app.post('/api/bookings/:id/retry', async (req, res) => {
    const ok = await store.retryAfterHuman(req.params.id);
    res.status(ok ? 202 : 409).json(ok ? { ok } : { error: 'this booking is not waiting for a human' });
    void worker.poll();
  });

  if (!demoMode) return app;

  // Demo controls only. Never offer these in a real system.
  app.post('/api/demo/kill', (_req, res) => {
    res.on('finish', () => {
      log('SAGA', 'DEMO: kill button pressed, this process dies now');
      process.kill(process.pid, 'SIGKILL');
    });
    res.status(202).json({ ok: true });
  });

  app.post('/api/demo/rush', async (req, res) => {
    const count = Math.min(Math.max(Math.trunc(Number(req.body?.count)) || 50, 1), MAX_RUSH);
    const flightId = `RUSH-${randomBytes(2).toString('hex').toUpperCase()}`;
    await callDemo(`${config.flightUrl}/demo/stock`, { id: flightId, total: 1 });
    await Promise.all(Array.from({ length: count }, (_, i) => book(`${flightId}:${i}`, flightId, {})));
    log('SAGA', `DEMO: ${count} bookings want the only seat on ${flightId}`);
    res.status(202).json({ flightId, count });
    void worker.poll();
  });

  app.post('/api/demo/reset', async (_req, res) => {
    if ((await store.countByStatus('RUNNING', 'COMPENSATING')) > 0) {
      return void res.status(409).json({ error: 'Wait until all bookings are finished' });
    }
    await store.pool.query('TRUNCATE sagas CASCADE');
    for (const url of [config.flightUrl, config.hotelUrl, config.paymentUrl]) await callDemo(`${url}/demo/reset`, {});
    res.json({ ok: true });
  });
  return app;
}

async function callDemo(url: string, body: object): Promise<void> {
  const response = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
}
