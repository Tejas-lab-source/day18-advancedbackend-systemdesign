import { useState } from 'react';
import type { Faults } from './api';

const SCENARIOS: { title: string; note: string; faults: Faults }[] = [
  { title: 'Everything works', note: 'All four steps turn green', faults: {} },
  { title: 'Payment fails', note: 'Hotel and seat are undone', faults: { failStep: 'payment', failKind: 'reject' } },
  { title: 'Crash after the charge', note: 'Orchestrator dies, then continues', faults: { crashAt: 'payment' } },
  { title: 'Payment reply is late', note: 'Timeout, but the money was taken', faults: { failStep: 'payment', failKind: 'timeout' } },
  { title: 'The undo fails too', note: 'Retry, then ask a human', faults: { failStep: 'payment', failKind: 'reject', undoFailStep: 'hotel', undoFailKind: 'down' } },
];

const STEPS = [['seat', 'Reserve seat'], ['hotel', 'Reserve hotel'], ['payment', 'Charge payment'], ['confirm', 'Confirm']];
const NONE = ['', 'None'];

type Props = { disabled: boolean; onBook: (faults: Faults) => void; onRush: () => void };

export function Controls({ disabled, onBook, onRush }: Props) {
  const [custom, setCustom] = useState<Faults>({ failStep: 'hotel', failKind: 'reject', undoFailKind: 'temporary' });
  const choose = (name: keyof Faults, label: string, options: string[][]) => (
    <label>
      {label}
      <select value={custom[name] ?? ''} onChange={(event) => setCustom({ ...custom, [name]: event.target.value })}>
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </label>
  );

  return (
    <aside className="card controls">
      <h2>Book a trip and…</h2>
      {SCENARIOS.map(({ title, note, faults }) => (
        <button key={title} disabled={disabled} onClick={() => onBook(faults)}>
          <strong>{title}</strong><small>{note}</small>
        </button>
      ))}
      <button disabled={disabled} onClick={onRush}>
        <strong>50 bookings, 1 seat</strong><small>All at the same time</small>
      </button>

      <h2>Choose what fails</h2>
      <form onSubmit={(event) => { event.preventDefault(); onBook(custom); }}>
        {choose('failStep', 'Step', [NONE, ...STEPS])}
        {choose('failKind', 'How', [['reject', 'Clear "no"'], ['temporary', 'Fails 2 times'], ['down', 'Always down'], ['timeout', 'Late reply']])}
        {choose('undoFailStep', 'Undo', [NONE, ...STEPS.slice(0, 3)])}
        {choose('undoFailKind', 'How', [['temporary', 'Fails 2 times'], ['down', 'Always down']])}
        {choose('crashAt', 'Crash after', [NONE, ...STEPS])}
        <button className="primary" disabled={disabled}>Book</button>
      </form>
    </aside>
  );
}
