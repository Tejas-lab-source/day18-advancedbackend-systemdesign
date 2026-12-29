export const STEP_NAMES = ['seat', 'hotel', 'payment', 'confirm'] as const;
export type StepName = (typeof STEP_NAMES)[number];

export type SagaStatus =
  | 'RUNNING'       // going forward
  | 'COMPENSATING'  // going backward, undoing steps in reverse
  | 'NEEDS_HUMAN'   // stopped after too many tries; a person must look at it
  | 'CONFIRMED'     // finished: everything is booked
  | 'CANCELLED';    // finished: everything is undone

export type StepStatus =
  | 'PENDING'      // not started
  | 'RUNNING'      // request sent, answer not saved yet
  | 'DONE'
  | 'FAILED'       // the service clearly said no, so there is nothing to undo
  | 'UNSURE'       // we never got a clear answer, so it must be undone to be safe
  | 'UNDOING'
  | 'UNDONE'
  | 'UNDO_FAILED';

/** Simulated faults, chosen on the dashboard for one booking. */
export type Faults = {
  failStep?: StepName;
  /** reject: clear "no". temporary: 503 twice. down: always 503. timeout: work is done, reply is late. */
  failKind?: 'reject' | 'temporary' | 'down' | 'timeout';
  undoFailStep?: StepName;
  undoFailKind?: 'temporary' | 'down';
  /** The orchestrator kills itself after this step's work is done, but before saving that. */
  crashAt?: StepName;
};

export type Step = { name: StepName; status: StepStatus; attempts: number; undoAttempts: number };

export type Saga = {
  id: string;
  flightId: string;
  hotelId: string;
  amount: number;
  status: SagaStatus;
  faults: Faults;
  steps: Step[];
};

export type EventLevel = 'info' | 'ok' | 'warn' | 'error';
