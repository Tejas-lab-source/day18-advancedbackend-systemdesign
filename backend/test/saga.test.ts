import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { LeaseLostError, type SagaStore } from '../src/orchestrator/store.ts';
import { STEP_NAMES, type Faults } from '../src/orchestrator/types.ts';
import type { SagaWorker } from '../src/orchestrator/worker.ts';
import { createBooking, startOrchestrator, startServices, waitUntilStopped, type Services } from './helpers.ts';

let services: Services;
let store: SagaStore;
let worker: SagaWorker;

beforeEach(async () => {
  services = await startServices();
  ({ store, worker } = await startOrchestrator(services));
  worker.start();
});
afterEach(async () => {
  worker.stop();
  await store.pool.end();
  await services.stop();
});

async function book(faults: Faults = {}) {
  return waitUntilStopped(store, await createBooking(store, faults));
}

async function assertNothingIsLeftBehind() {
  const [flight, hotel, money] = await Promise.all([services.flight(), services.hotel(), services.money()]);
  assert.equal(flight.free, flight.total, 'every seat is free again');
  assert.equal(hotel.free, hotel.total, 'every room is free again');
  assert.equal(money.charged, money.refunded, 'all money is back');
  assert.equal(money.doubleCharges, 0);
}

const messages = (saga: Awaited<ReturnType<typeof book>>) => saga.events.map((event) => event.message);

test('happy path: seat, hotel and payment are booked and confirmed', async () => {
  const saga = await book();
  assert.equal(saga.status, 'CONFIRMED');
  assert.equal((await services.flight()).confirmed, 1);
  assert.equal((await services.hotel()).confirmed, 1);
  assert.equal((await services.money()).charges, 1);
});

test('payment fails: hotel is released first, then the seat', async () => {
  const saga = await book({ failStep: 'payment', failKind: 'reject' });
  assert.equal(saga.status, 'CANCELLED');
  const undone = messages(saga).filter((message) => message.endsWith('released'));
  assert.deepEqual(undone, ['Hotel room released', 'Seat released']);
  assert.deepEqual(saga.steps.map((step) => step.status), ['UNDONE', 'UNDONE', 'FAILED', 'PENDING']);
  await assertNothingIsLeftBehind();
});

test('a clear "no" at any step undoes every earlier step', async () => {
  for (const failStep of STEP_NAMES) {
    const saga = await book({ failStep, failKind: 'reject' });
    assert.equal(saga.status, 'CANCELLED', failStep);
    assert.equal(saga.steps.find((step) => step.name === failStep)!.attempts, 1, 'a permanent error is not retried');
    await assertNothingIsLeftBehind();
  }
  // Only the booking that failed at `confirm` was charged, and it was refunded.
  assert.deepEqual(await services.money(), { charges: 1, refunds: 1, charged: 8500, refunded: 8500, doubleCharges: 0 });
});

test('a temporary error is retried and the booking still succeeds', async () => {
  const saga = await book({ failStep: 'hotel', failKind: 'temporary' });
  assert.equal(saga.status, 'CONFIRMED');
  assert.equal(saga.steps[1]!.attempts, 3);
});

test('payment timeout: the status check finds the charge, so it is not sent again', async () => {
  const saga = await book({ failStep: 'payment', failKind: 'timeout' });
  assert.equal(saga.status, 'CONFIRMED');
  assert.equal(saga.steps[2]!.attempts, 1);
  assert.ok(messages(saga).some((message) => message.includes('it already happened')));
  assert.equal((await services.money()).charges, 1);
});

test('payment never answers clearly: it is undone too, to be safe', async () => {
  const saga = await book({ failStep: 'payment', failKind: 'down' });
  assert.equal(saga.status, 'CANCELLED');
  assert.deepEqual(saga.steps.map((step) => step.status), ['UNDONE', 'UNDONE', 'UNDONE', 'PENDING']);
  await assertNothingIsLeftBehind();
});

test('a compensation that fails for a short time is retried', async () => {
  const saga = await book({ failStep: 'payment', failKind: 'reject', undoFailStep: 'hotel', undoFailKind: 'temporary' });
  assert.equal(saga.status, 'CANCELLED');
  assert.equal(saga.steps[1]!.undoAttempts, 3);
  await assertNothingIsLeftBehind();
});

test('a compensation that keeps failing is given to a human, who can continue it', async () => {
  const stuck = await book({ failStep: 'payment', failKind: 'reject', undoFailStep: 'hotel', undoFailKind: 'down' });
  assert.equal(stuck.status, 'NEEDS_HUMAN');
  assert.deepEqual(stuck.steps.map((step) => step.status), ['DONE', 'UNDO_FAILED', 'FAILED', 'PENDING']);
  assert.equal(stuck.steps[1]!.undoAttempts, 4);

  assert.equal(await store.retryAfterHuman(stuck.id), true);
  assert.equal((await waitUntilStopped(store, stuck.id)).status, 'CANCELLED');
  assert.equal(await store.retryAfterHuman(stuck.id), false, 'a finished booking cannot be retried');
  await assertNothingIsLeftBehind();
});

test('an unclear confirm is never undone: a human continues it forward', async () => {
  const stuck = await book({ failStep: 'confirm', failKind: 'down' });
  assert.equal(stuck.status, 'NEEDS_HUMAN');
  assert.equal((await services.money()).refunds, 0);

  await store.retryAfterHuman(stuck.id);
  assert.equal((await waitUntilStopped(store, stuck.id)).status, 'CONFIRMED');
  assert.equal((await services.money()).charges, 1);
});

test('a double click (same request key) creates one booking', async () => {
  const request = { requestKey: 'click', flightId: 'F1', hotelId: 'H1', amount: 8500, faults: {} };
  const ids = await Promise.all(['BK-a', 'BK-b'].map((id) => store.create({ id, ...request })));
  assert.equal(ids[0], ids[1]);
});

test('an orchestrator that lost its lease cannot save anything', async () => {
  worker.stop();
  const id = await createBooking(store);
  const [saga] = await store.claim(10, 1); // the lease ends after 1 ms
  await new Promise((done) => setTimeout(done, 20));
  const other = await startOrchestrator(services, 'test-2');
  assert.equal((await other.store.claim(10, 5000)).length, 1);

  await assert.rejects(store.save(saga!, undefined, 'info', 'too late'), LeaseLostError);
  assert.ok(!(await store.get(id))!.events.some((event) => event.message === 'too late'));
  await other.store.pool.end();
});

test('sixty bookings, ten seats, three orchestrators: ten confirmed, nothing oversold or lost', async () => {
  const others = await Promise.all(['test-2', 'test-3'].map((name) => startOrchestrator(services, name, { maxActiveSagas: 10 })));
  const ids = await Promise.all(Array.from({ length: 60 }, () => createBooking(store)));
  for (const other of others) other.worker.start();
  const sagas = await Promise.all(ids.map((id) => waitUntilStopped(store, id)));
  for (const other of others) { other.worker.stop(); await other.store.pool.end(); }

  assert.equal(sagas.filter((saga) => saga.status === 'CONFIRMED').length, 10);
  assert.equal(sagas.filter((saga) => saga.status === 'CANCELLED').length, 50);
  assert.deepEqual(await services.flight(), { id: 'F1', total: 10, free: 0, held: 0, confirmed: 10 });
  assert.equal((await services.hotel()).confirmed, 10);
  assert.deepEqual(await services.money(), { charges: 10, refunds: 0, charged: 85000, refunded: 0, doubleCharges: 0 });
});
