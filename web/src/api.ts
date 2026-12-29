export type StepName = 'seat' | 'hotel' | 'payment' | 'confirm';
export type StepStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED' | 'UNSURE' | 'UNDOING' | 'UNDONE' | 'UNDO_FAILED';
export type SagaStatus = 'RUNNING' | 'COMPENSATING' | 'NEEDS_HUMAN' | 'CONFIRMED' | 'CANCELLED';
export type Step = { name: StepName; status: StepStatus; attempts: number; undoAttempts: number };
export type SagaEvent = { id: string; at: string; level: 'info' | 'ok' | 'warn' | 'error'; message: string };
export type Booking = { id: string; flightId: string; amount: number; status: SagaStatus; steps: Step[] };
export type BookingDetail = Booking & { events: SagaEvent[] };
export type Stock = { id: string; total: number; free: number; held: number; confirmed: number };
export type Money = { charges: number; refunds: number; charged: number; refunded: number; doubleCharges: number };
export type Faults = Partial<Record<'failStep' | 'failKind' | 'undoFailStep' | 'undoFailKind' | 'crashAt', string>>;

export async function get<T>(path: string): Promise<T> {
  const response = await fetch(path, { signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return response.json();
}

export async function post<T>(path: string, body: object = {}): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    // A new key per click. If the browser repeats the request, no second booking is made.
    headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify(body),
  });
  const reply = await response.json().catch(() => ({ error: 'The orchestrator is not reachable. Wait for the restart.' }));
  if (!response.ok) throw new Error(reply.error);
  return reply;
}
