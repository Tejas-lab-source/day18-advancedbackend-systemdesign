// Runs the failure demos against the running project and checks the results.
//   docker compose run --rm demo             all of them
//   docker compose run --rm demo node scripts/demo.ts payment|crash|rush
import { randomUUID } from 'node:crypto';
import type { Faults, Saga } from '../src/orchestrator/types.ts';
import { sleep } from '../src/shared/log.ts';

const baseUrl = process.env.BASE_URL ?? 'http://localhost:8080';
type Event = { id: string; at: string; message: string };
type Booking = Saga & { events: Event[]; createdAt: string; finishedAt: string | null };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(baseUrl + path, init);
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as T;
}
const post = <T>(path: string, body: object) => call<T>(path, {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
});
const money = () => call<{ charges: number; refunds: number; doubleCharges: number }>('/stats/payment');
const flights = () => call<{ id: string; free: number; held: number; confirmed: number }[]>('/stats/flight');

function check(ok: boolean, what: string): void {
  console.log(`   ${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) process.exitCode = 1;
}

/** Prints the story of one booking until it stops. Survives the time the orchestrator is dead. */
async function follow(id: string): Promise<Booking> {
  let printed = 0;
  let wasDown = false;
  for (const deadline = Date.now() + 60_000; Date.now() < deadline; await sleep(200)) {
    const booking = await call<Booking>(`/api/bookings/${id}`).catch(() => undefined);
    if (!booking) {
      if (!wasDown) console.log('   ... orchestrator is DOWN ...');
      wasDown = true;
      continue;
    }
    for (const event of booking.events.slice(printed)) console.log(`   ${event.at.slice(11, 23)} ${event.message}`);
    printed = booking.events.length;
    if (!['RUNNING', 'COMPENSATING'].includes(booking.status)) return booking;
  }
  throw new Error(`${id} did not finish in 60 seconds`);
}
const book = async (faults: Faults) => follow((await post<{ id: string }>('/api/bookings', { faults })).id);

const demos = {
  async payment() {
    console.log('\n1. Payment is rejected');
    const before = await flights();
    const booking = await book({ failStep: 'payment', failKind: 'reject' });
    const undone = booking.events.map((event) => event.message).filter((message) => message.endsWith('released'));
    check(booking.status === 'CANCELLED', 'booking is cancelled');
    check(undone.join(' > ') === 'Hotel room released > Seat released', 'undone in reverse: hotel, then seat');
    check(JSON.stringify(await flights()) === JSON.stringify(before), 'the seat is free again');
  },

  async crash() {
    console.log('\n2. Orchestrator is killed after the charge, before it can save it');
    const before = await money();
    const booking = await book({ crashAt: 'payment' });
    const after = await money();
    check(booking.events.some((event) => event.message.startsWith('RESUMED')), 'continued from the saved state');
    check(booking.status === 'CONFIRMED', 'booking is confirmed');
    check(after.charges - before.charges === 1, 'charged exactly once');
  },

  async rush() {
    const count = Number(process.env.RUSH ?? 50);
    console.log(`\n3. ${count} bookings at once for the last seat`);
    const { flightId } = await post<{ flightId: string }>('/api/demo/rush', { count });
    let mine: Booking[];
    do {
      await sleep(200);
      mine = (await call<Booking[]>('/api/bookings')).filter((booking) => booking.flightId === flightId);
    } while (mine.some((booking) => ['RUNNING', 'COMPENSATING'].includes(booking.status)));
    const confirmed = mine.filter((booking) => booking.status === 'CONFIRMED').length;
    const seat = (await flights()).find((flight) => flight.id === flightId)!;
    const start = Math.min(...mine.map((booking) => Date.parse(booking.createdAt)));
    const end = Math.max(...mine.map((booking) => Date.parse(booking.finishedAt!)));
    console.log(`   measured: all ${mine.length} finished in ${end - start} ms (includes STEP_DELAY_MS pauses)`);
    check(confirmed === 1, `${confirmed} confirmed, ${mine.length - confirmed} cancelled`);
    check(seat.confirmed === 1 && seat.held === 0 && seat.free === 0, 'the seat is sold once, nothing is left on hold');
    check((await money()).doubleCharges === 0, 'no booking was charged twice');
  },
};

const only = process.argv[2] as keyof typeof demos | undefined;
if (only && !(only in demos)) throw new Error('Choose one of: payment, crash, rush');
for (const name of only ? [only] : (Object.keys(demos) as (keyof typeof demos)[])) await demos[name]();
console.log(process.exitCode ? '\nSOMETHING FAILED' : '\nALL CHECKS PASSED');
