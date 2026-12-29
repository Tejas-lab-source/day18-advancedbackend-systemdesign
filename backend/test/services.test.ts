import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startServices, type Services } from './helpers.ts';

let services: Services;
before(async () => { services = await startServices(1); });
after(() => services.stop());

const post = (url: string, key: string | undefined, body: object = {}) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(key && { 'idempotency-key': key }) },
  body: JSON.stringify(body),
});

test('a request without an idempotency key is refused', async () => {
  const response = await post(`${services.paymentUrl}/payments`, undefined, { bookingId: 'x', amount: 1 });
  assert.equal(response.status, 400);
});

test('ten equal charge requests at the same moment take the money once', async () => {
  const send = () => post(`${services.paymentUrl}/payments`, 'A:payment', { bookingId: 'A', amount: 100 });
  const replies = await Promise.all(Array.from({ length: 10 }, send));
  assert.ok(replies.every((reply) => reply.status === 201), 'every caller gets the same good answer');
  assert.deepEqual(await services.money(), { charges: 1, refunds: 0, charged: 100, refunded: 0, doubleCharges: 0 });
});

test('two equal refund requests give the money back once', async () => {
  for (let i = 0; i < 2; i++) {
    const reply = await post(`${services.paymentUrl}/payments/A/refund`, 'A:payment:undo');
    assert.equal(reply.status, 200);
  }
  assert.equal((await services.money()).refunds, 1);
});

test('a charge that arrives after its refund is refused', async () => {
  assert.equal((await post(`${services.paymentUrl}/payments/B/refund`, 'B:payment:undo')).status, 200);
  assert.equal((await post(`${services.paymentUrl}/payments`, 'B:payment', { bookingId: 'B', amount: 100 })).status, 409);
  assert.equal((await services.money()).charges, 1, 'only the charge from the earlier test');
});

test('fifty holds at once for one seat: exactly one wins, and its ticket cannot be released', async () => {
  const hold = (i: number) => post(`${services.flightUrl}/holds`, `S${i}:seat`, { bookingId: `S${i}`, stockId: 'F1' });
  const replies = await Promise.all(Array.from({ length: 50 }, (_, i) => hold(i)));
  const winners = replies.flatMap((reply, i) => (reply.status === 201 ? [`S${i}`] : []));
  assert.equal(winners.length, 1);

  const seat = `${services.flightUrl}/holds/${winners[0]}`;
  assert.equal((await post(`${seat}/confirm`, 'W:confirm')).status, 200);
  assert.equal((await post(`${seat}/release`, 'W:undo', { stockId: 'F1' })).status, 409);
  assert.deepEqual(await services.flight(), { id: 'F1', total: 1, free: 0, held: 0, confirmed: 1 });
});
