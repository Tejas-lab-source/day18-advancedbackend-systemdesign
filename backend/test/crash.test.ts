import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, beforeEach, test } from 'node:test';
import type { SagaStore } from '../src/orchestrator/store.ts';
import { STEP_NAMES } from '../src/orchestrator/types.ts';
import { createBooking, startOrchestrator, startServices, waitFor, waitUntilStopped, type Services } from './helpers.ts';

// Here the orchestrator is a real separate process, and it really dies (SIGKILL).
let services: Services;
let store: SagaStore; // only to create and read bookings; no worker runs in the test process
let orchestrator: ChildProcess | undefined;

beforeEach(async () => {
  services = await startServices(1);
  ({ store } = await startOrchestrator(services));
});
afterEach(async () => {
  if (orchestrator?.exitCode === null && orchestrator.signalCode === null) {
    orchestrator.kill('SIGKILL');
    await once(orchestrator, 'exit');
  }
  await store.pool.end();
  await services.stop();
});

function startProcess(stepDelayMs = 0): ChildProcess {
  orchestrator = spawn(process.execPath, ['src/orchestrator/main.ts'], {
    stdio: process.env.LOG === 'on' ? 'inherit' : 'ignore',
    env: {
      ...process.env, PORT: '0', DATABASE_URL: services.orchestratorDb,
      FLIGHT_URL: services.flightUrl, HOTEL_URL: services.hotelUrl, PAYMENT_URL: services.paymentUrl,
      LEASE_MS: '800', POLL_MS: '50', RETRY_BASE_MS: '20', STEP_DELAY_MS: String(stepDelayMs),
    },
  });
  return orchestrator;
}

for (const crashAt of STEP_NAMES) {
  test(`killed after ${crashAt} is done but not saved: the restart finishes the booking`, async () => {
    const id = await createBooking(store, { crashAt });
    const [, signal] = await once(startProcess(), 'exit');
    assert.equal(signal, 'SIGKILL');
    const saved = (await store.get(id))!;
    assert.equal(saved.status, 'RUNNING', 'the booking is stuck in the middle');
    assert.equal(saved.steps.find((step) => step.name === crashAt)!.status, 'RUNNING');

    startProcess();
    const saga = await waitUntilStopped(store, id);
    assert.equal(saga.status, 'CONFIRMED');
    assert.ok(saga.events.some((event) => event.message.startsWith('RESUMED')));
    assert.equal(saga.steps.find((step) => step.name === crashAt)!.attempts, 1, 'the request was not sent twice');
    assert.deepEqual(await services.flight(), { id: 'F1', total: 1, free: 0, held: 0, confirmed: 1 });
    assert.deepEqual(await services.money(), { charges: 1, refunds: 0, charged: 8500, refunded: 0, doubleCharges: 0 });
  });
}

test('killed while undoing: the restart finishes the undo, and the seat is not lost', async () => {
  const id = await createBooking(store, { failStep: 'confirm', failKind: 'reject' });
  const first = startProcess(150);
  await waitFor(async () => (await store.get(id))!.steps[1]!.status === 'UNDOING', 'the hotel undo to start');
  first.kill('SIGKILL');
  await once(first, 'exit');
  assert.equal((await store.get(id))!.status, 'COMPENSATING');

  startProcess();
  assert.equal((await waitUntilStopped(store, id)).status, 'CANCELLED');
  assert.deepEqual(await services.flight(), { id: 'F1', total: 1, free: 1, held: 0, confirmed: 0 });
  assert.equal((await services.hotel()).free, 100);
  assert.deepEqual(await services.money(), { charges: 1, refunds: 1, charged: 8500, refunded: 8500, doubleCharges: 0 });
});
