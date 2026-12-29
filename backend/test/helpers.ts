import pg from 'pg';
import { createInventoryApp } from '../src/services/inventory.ts';
import { createPaymentApp } from '../src/services/payment.ts';
import { openDatabase } from '../src/shared/db.ts';
import { listen } from '../src/shared/server.ts';
import { config as defaults, type Config } from '../src/orchestrator/config.ts';
import { SagaEngine } from '../src/orchestrator/engine.ts';
import { createSteps } from '../src/orchestrator/steps.ts';
import { SagaStore, SAGA_SCHEMA } from '../src/orchestrator/store.ts';
import type { Faults, SagaStatus } from '../src/orchestrator/types.ts';
import { SagaWorker } from '../src/orchestrator/worker.ts';

process.env.DEMO_MODE = 'true';
process.env.SLOW_REPLY_MS = '600';
process.env.LOG ??= 'off'; // LOG=on shows the full story

const adminUrl = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:local-demo-only@localhost:5432/postgres';

type Stock = { id: string; total: number; free: number; held: number; confirmed: number };
type Money = { charges: number; refunds: number; charged: number; refunded: number; doubleCharges: number };

/** Three real services with real HTTP and their own new databases. */
export async function startServices(seats = 10) {
  const prefix = `test_${process.pid}_${Date.now()}`;
  const admin = new pg.Client(adminUrl);
  await admin.connect();
  const urls: Record<string, string> = {};
  for (const name of ['flight', 'hotel', 'payment', 'orchestrator']) {
    await admin.query(`CREATE DATABASE ${prefix}_${name}`);
    const url = new URL(adminUrl);
    url.pathname = `/${prefix}_${name}`;
    urls[name] = url.toString();
  }

  const apps = await Promise.all([
    createInventoryApp({
      tag: 'FLIGHT', databaseUrl: urls.flight!, canReleaseConfirmed: false, stock: [{ id: 'F1', total: seats }],
    }),
    createInventoryApp({
      tag: 'HOTEL', databaseUrl: urls.hotel!, canReleaseConfirmed: true, stock: [{ id: 'H1', total: 100 }],
    }),
    createPaymentApp(urls.payment!),
  ]);
  const running = await Promise.all(apps.map((app) => listen(app, 'TEST', 0)));
  const [flightUrl, hotelUrl, paymentUrl] = running.map((service) => service.url) as [string, string, string];
  const stats = async (url: string) => (await fetch(`${url}/stats`)).json();

  return {
    flightUrl, hotelUrl, paymentUrl, orchestratorDb: urls.orchestrator!,
    flight: async () => ((await stats(flightUrl)) as Stock[])[0]!,
    hotel: async () => ((await stats(hotelUrl)) as Stock[])[0]!,
    money: async () => (await stats(paymentUrl)) as Money,
    async stop() {
      for (const { server } of running) {
        server.close();
        server.closeAllConnections();
      }
      await Promise.all(apps.map((app) => app.locals.pool.end()));
      for (const name of Object.keys(urls)) await admin.query(`DROP DATABASE ${prefix}_${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
export type Services = Awaited<ReturnType<typeof startServices>>;

/** An orchestrator inside the test process, with short waits. */
export async function startOrchestrator(services: Services, name = 'test-1', overrides: Partial<Config> = {}) {
  const config: Config = {
    ...defaults, flightUrl: services.flightUrl, hotelUrl: services.hotelUrl, paymentUrl: services.paymentUrl,
    callTimeoutMs: 300, retryBaseMs: 20, stepDelayMs: 0, pollMs: 50, ...overrides,
  };
  const pool = await openDatabase(services.orchestratorDb, SAGA_SCHEMA);
  const store = new SagaStore(pool, name);
  const engine = new SagaEngine(store, createSteps(config), config);
  const worker = new SagaWorker(store, engine, config);
  return { store, engine, worker };
}

let counter = 0;
export function createBooking(store: SagaStore, faults: Faults = {}): Promise<string> {
  const id = `BK-${process.pid}-${++counter}`;
  return store.create({ id, requestKey: id, flightId: 'F1', hotelId: 'H1', amount: 8500, faults });
}

/** Waits until the booking stops moving, then returns it with its events. */
export async function waitUntilStopped(store: SagaStore, id: string, timeoutMs = 20_000) {
  const stopped: SagaStatus[] = ['CONFIRMED', 'CANCELLED', 'NEEDS_HUMAN'];
  return waitFor(async () => {
    const saga = await store.get(id);
    return saga && stopped.includes(saga.status) ? saga : undefined;
  }, `booking ${id} to stop`, timeoutMs);
}

export async function waitFor<T>(check: () => Promise<T | undefined | false>, what: string, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`waited too long for ${what}`);
}
