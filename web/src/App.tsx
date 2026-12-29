import { useState } from 'react';
import { post, type Booking, type Faults, type SagaEvent } from './api';
import { Controls } from './Controls';
import { SAGA_LOOK, SagaView } from './SagaView';
import { useLiveData } from './useLiveData';

const rupees = (amount: number) => `₹${amount.toLocaleString('en-IN')}`;

export function App() {
  const [selectedId, setSelectedId] = useState<string>();
  const [rushFlight, setRushFlight] = useState<string>();
  const [problem, setProblem] = useState('');
  const { orchestratorUp, bookings, detail, flights, hotels, money } = useLiveData(selectedId);

  // Runs a button's action and shows the error text if it fails.
  const run = (action: () => Promise<void>) => {
    setProblem('');
    action().catch((error: Error) => setProblem(error.message));
  };
  const book = (faults: Faults) => run(async () => {
    setSelectedId((await post<{ id: string }>('/api/bookings', { faults })).id);
  });
  const rush = () => run(async () => {
    const { flightId } = await post<{ flightId: string }>('/api/demo/rush', { count: 50 });
    setRushFlight(flightId);
    setSelectedId(undefined);
  });
  const reset = () => run(async () => {
    await post('/api/demo/reset');
    setSelectedId(undefined);
    setRushFlight(undefined);
  });

  const rushBookings = bookings.filter((booking) => booking.flightId === rushFlight);
  const showRush = selectedId === undefined && rushBookings.length > 0;
  const shown = selectedId ? detail : undefined;
  const flight = flights.find(({ id }) => id === (showRush ? rushFlight : shown?.flightId ?? 'SIM-101')) ?? flights[0];
  const hotel = hotels[0];

  return (
    <main>
      <header className="top">
        <h1>✈️ Distributed Flight Booking <span>Saga Pattern</span></h1>
        <span className="pill idle">All data is simulated</span>
        <button onClick={toggleTheme}>Light / dark</button>
        <button onClick={reset} disabled={!orchestratorUp}>Reset</button>
      </header>

      <section className="tiles">
        <Tile title={`Seats on ${flight?.id ?? '…'}`} numbers={[['Free', flight?.free], ['On hold', flight?.held], ['Sold', flight?.confirmed]]} />
        <Tile title="Hotel rooms" numbers={[['Free', hotel?.free], ['On hold', hotel?.held], ['Booked', hotel?.confirmed]]} />
        <Tile title="Money" numbers={[['Charged', money && rupees(money.charged)], ['Refunded', money && rupees(money.refunded)]]} />
        <Tile title="Safety check" bad={!!money?.doubleCharges} numbers={[['Double charges', money?.doubleCharges]]} />
        <div className={`card tile orchestrator ${orchestratorUp ? '' : 'down'}`}>
          <h3>Orchestrator</h3>
          <b>{orchestratorUp ? '● Running' : '✕ DOWN'}</b>
          <button className="danger" disabled={!orchestratorUp} onClick={() => run(() => post('/api/demo/kill'))}>Kill it now</button>
        </div>
      </section>

      <Controls disabled={!orchestratorUp} onBook={book} onRush={rush} />

      <div className="center">
        {!orchestratorUp && (
          <p className="banner" role="alert">The orchestrator process is dead. The booking state is safe in its database. Waiting for the restart…</p>
        )}
        {problem && <p className="banner" role="alert">{problem}</p>}
        {showRush
          ? <Rush flightId={rushFlight!} bookings={rushBookings} onSelect={setSelectedId} />
          : <SagaView booking={shown} frozen={!orchestratorUp} onRetry={() => run(() => post(`/api/bookings/${shown!.id}/retry`))} />}
        {!showRush && <EventLog events={shown?.events ?? []} />}
      </div>

      <BookingList bookings={bookings} selectedId={selectedId} onSelect={setSelectedId} />
    </main>
  );
}

function Tile({ title, numbers, bad }: { title: string; numbers: [string, number | string | undefined][]; bad?: boolean }) {
  return (
    <div className={`card tile ${bad ? 'down' : ''}`}>
      <h3>{title}</h3>
      <dl>{numbers.map(([label, value]) => <div key={label}><dd>{value ?? '–'}</dd><dt>{label}</dt></div>)}</dl>
    </div>
  );
}

function Rush({ flightId, bookings, onSelect }: { flightId: string; bookings: Booking[]; onSelect: (id: string) => void }) {
  const count = (...statuses: string[]) => bookings.filter((booking) => statuses.includes(booking.status)).length;
  return (
    <section className="card saga rush">
      <header><h2>{bookings.length} bookings want the last seat on {flightId}</h2></header>
      <p className="rush-result">
        <b className="good">{count('CONFIRMED')} confirmed</b>
        <b className="undo">{count('CANCELLED')} cancelled</b>
        <b className="busy">{count('RUNNING', 'COMPENSATING')} working</b>
      </p>
      <div className="dots">
        {bookings.map((booking) => (
          <button key={booking.id} className={SAGA_LOOK[booking.status].look} title={`${booking.id}: ${SAGA_LOOK[booking.status].label}`}
            aria-label={`${booking.id}: ${SAGA_LOOK[booking.status].label}`} onClick={() => onSelect(booking.id)} />
        ))}
      </div>
      <p>One square is one booking. Click a square to see its story.</p>
    </section>
  );
}

function EventLog({ events }: { events: SagaEvent[] }) {
  return (
    <section className="card log">
      <h2>What happened (newest first)</h2>
      <ol>
        {events.toReversed().map((event) => (
          <li key={event.id} className={event.level}>
            <time>{new Date(event.at).toLocaleTimeString('en-GB')}</time>{event.message}
          </li>
        ))}
      </ol>
    </section>
  );
}

function BookingList({ bookings, selectedId, onSelect }: { bookings: Booking[]; selectedId?: string; onSelect: (id: string) => void }) {
  return (
    <aside className="card list">
      <h2>Last bookings</h2>
      {bookings.slice(0, 30).map((booking) => (
        <button key={booking.id} aria-pressed={booking.id === selectedId} onClick={() => onSelect(booking.id)}>
          <span>{booking.id}</span>
          <span className={`pill ${SAGA_LOOK[booking.status].look}`}>{SAGA_LOOK[booking.status].label}</span>
        </button>
      ))}
    </aside>
  );
}

function toggleTheme() {
  const root = document.documentElement;
  const dark = getComputedStyle(root).colorScheme === 'dark';
  root.dataset.theme = dark ? 'light' : 'dark';
}
