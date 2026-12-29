const number = (name: string, fallback: number) => Number(process.env[name] ?? fallback);

export type Config = typeof config;

export const config = {
  flightUrl: process.env.FLIGHT_URL ?? '',
  hotelUrl: process.env.HOTEL_URL ?? '',
  paymentUrl: process.env.PAYMENT_URL ?? '',
  callTimeoutMs: number('CALL_TIMEOUT_MS', 1500),
  maxStepAttempts: number('MAX_STEP_ATTEMPTS', 3),
  maxUndoAttempts: number('MAX_UNDO_ATTEMPTS', 4),
  retryBaseMs: number('RETRY_BASE_MS', 500),
  /** Only for the demo: a pause before each step so people can follow it. */
  stepDelayMs: number('STEP_DELAY_MS', 0),
  /** If an orchestrator dies, another one may take over its bookings after this time. */
  leaseMs: number('LEASE_MS', 4000),
  pollMs: number('POLL_MS', 500),
  maxActiveSagas: number('MAX_ACTIVE_SAGAS', 100),
};
