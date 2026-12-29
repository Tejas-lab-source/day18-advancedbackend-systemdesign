import { getStatus, post, type CallOptions } from './client.ts';
import type { Config } from './config.ts';
import type { Saga, StepName } from './types.ts';

/** What the state machine needs to know about one step. */
export type StepDefinition = {
  name: StepName;
  doing: string;
  done: string;
  undone: string;
  run: (saga: Saga, options: CallOptions) => Promise<void>;
  /** Asks the service: did this step really happen? */
  isDone: (saga: Saga, timeoutMs: number) => Promise<boolean>;
  /** The compensation. `confirm` has none: an issued ticket cannot be undone, so it goes last. */
  undo?: (saga: Saga, options: CallOptions) => Promise<void>;
};

export function createSteps({ flightUrl, hotelUrl, paymentUrl }: Config): StepDefinition[] {
  return [
    {
      name: 'seat',
      doing: 'Reserve seat', done: 'Seat held', undone: 'Seat released',
      run: (saga, options) =>
        post(`${flightUrl}/holds`, { bookingId: saga.id, stockId: saga.flightId }, options),
      isDone: async (saga, timeoutMs) =>
        (await getStatus(`${flightUrl}/holds/${saga.id}`, timeoutMs)) === 'HELD',
      undo: (saga, options) =>
        post(`${flightUrl}/holds/${saga.id}/release`, { stockId: saga.flightId }, options),
    },
    {
      name: 'hotel',
      doing: 'Reserve hotel', done: 'Hotel room held', undone: 'Hotel room released',
      run: (saga, options) =>
        post(`${hotelUrl}/holds`, { bookingId: saga.id, stockId: saga.hotelId }, options),
      isDone: async (saga, timeoutMs) =>
        (await getStatus(`${hotelUrl}/holds/${saga.id}`, timeoutMs)) === 'HELD',
      undo: (saga, options) =>
        post(`${hotelUrl}/holds/${saga.id}/release`, { stockId: saga.hotelId }, options),
    },
    {
      name: 'payment',
      doing: 'Charge payment', done: 'Payment charged', undone: 'Payment refunded',
      run: (saga, options) =>
        post(`${paymentUrl}/payments`, { bookingId: saga.id, amount: saga.amount }, options),
      isDone: async (saga, timeoutMs) =>
        (await getStatus(`${paymentUrl}/payments/${saga.id}`, timeoutMs)) === 'CHARGED',
      undo: (saga, options) =>
        post(`${paymentUrl}/payments/${saga.id}/refund`, {}, options),
    },
    {
      name: 'confirm',
      doing: 'Confirm booking', done: 'Ticket issued', undone: '',
      // Two calls. The hotel goes first because it can still be released afterwards.
      // The ticket is the very last action, because it cannot be undone.
      run: async (saga, options) => {
        await post(`${hotelUrl}/holds/${saga.id}/confirm`, {},
          { ...options, idempotencyKey: `${options.idempotencyKey}:hotel`, fault: undefined });
        await post(`${flightUrl}/holds/${saga.id}/confirm`, {},
          { ...options, idempotencyKey: `${options.idempotencyKey}:ticket` });
      },
      isDone: async (saga, timeoutMs) =>
        (await getStatus(`${flightUrl}/holds/${saga.id}`, timeoutMs)) === 'CONFIRMED',
    },
  ];
}
