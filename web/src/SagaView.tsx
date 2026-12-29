import type { Booking, SagaStatus, Step, StepName, StepStatus } from './api';

const TEXT: Record<StepName, { title: string; service: string; undo: string }> = {
  seat: { title: 'Reserve seat', service: 'Flight service', undo: 'Release seat' },
  hotel: { title: 'Reserve hotel', service: 'Hotel service', undo: 'Release hotel' },
  payment: { title: 'Charge payment', service: 'Payment service', undo: 'Refund payment' },
  confirm: { title: 'Confirm', service: 'Hotel, then flight ticket', undo: 'none, so it goes last' },
};

const STEP_LOOK: Record<StepStatus, { icon: string; label: string; look: string }> = {
  PENDING: { icon: '·', label: 'Waiting', look: 'idle' },
  RUNNING: { icon: '⟳', label: 'Working', look: 'busy' },
  DONE: { icon: '✓', label: 'Done', look: 'good' },
  FAILED: { icon: '✕', label: 'Failed', look: 'bad' },
  UNSURE: { icon: '?', label: 'No clear answer', look: 'bad' },
  UNDOING: { icon: '⟲', label: 'Undoing', look: 'undo busy-back' },
  UNDONE: { icon: '↩', label: 'Undone', look: 'undo' },
  UNDO_FAILED: { icon: '!', label: 'Undo failed', look: 'bad' },
};

export const SAGA_LOOK: Record<SagaStatus, { label: string; look: string }> = {
  RUNNING: { label: 'Going forward', look: 'busy' },
  COMPENSATING: { label: 'Undoing in reverse', look: 'undo' },
  NEEDS_HUMAN: { label: 'Needs a human', look: 'bad' },
  CONFIRMED: { label: 'Confirmed', look: 'good' },
  CANCELLED: { label: 'Cancelled', look: 'undo' },
};

export function SagaView({ booking, frozen, onRetry }: { booking?: Booking; frozen: boolean; onRetry: () => void }) {
  const steps: Step[] = booking?.steps
    ?? (Object.keys(TEXT) as StepName[]).map((name) => ({ name, status: 'PENDING', attempts: 0, undoAttempts: 0 }));
  const backward = steps.some((step) => step.status.startsWith('UND'));

  return (
    <section className={`card saga ${frozen ? 'frozen' : ''}`}>
      <header>
        <h2>{booking ? `Booking ${booking.id}` : 'No booking yet. Pick a scenario on the left.'}</h2>
        {booking && <span className={`pill ${SAGA_LOOK[booking.status].look}`}>{SAGA_LOOK[booking.status].label}</span>}
        {booking?.status === 'NEEDS_HUMAN' && (
          <button className="primary" onClick={onRetry}>Problem fixed, try again</button>
        )}
      </header>
      <ol className="steps">
        {steps.map((step, index) => <StepCard key={step.name} step={step} index={index} frozen={frozen} />)}
      </ol>
      <p className={`direction ${backward ? 'backward' : ''}`}>
        {backward ? '◀ Undo runs in reverse order' : 'Steps run in this order ▶'}
      </p>
    </section>
  );
}

function StepCard({ step, index, frozen }: { step: Step; index: number; frozen: boolean }) {
  const text = TEXT[step.name];
  const { icon, label, look } = STEP_LOOK[step.status];
  const interrupted = frozen && (step.status === 'RUNNING' || step.status === 'UNDOING');
  return (
    <li className={`step ${look}`}>
      <span className="icon" aria-hidden>{icon}</span>
      <strong>{index + 1}. {text.title}</strong>
      <span className="label">{interrupted ? 'Result not saved' : label}</span>
      <small>{text.service}</small>
      <small>Undo: {text.undo}</small>
      <small className="tries">
        {step.attempts > 0 && `Tries: ${step.attempts}`}
        {step.undoAttempts > 0 && ` · Undo tries: ${step.undoAttempts}`}
      </small>
    </li>
  );
}
