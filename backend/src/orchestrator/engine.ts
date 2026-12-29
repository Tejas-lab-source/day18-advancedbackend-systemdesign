import { sleep } from '../shared/log.ts';
import { PermanentError, UnknownOutcomeError } from './client.ts';
import type { Config } from './config.ts';
import type { StepDefinition } from './steps.ts';
import type { SagaStore } from './store.ts';
import type { Saga, Step } from './types.ts';

/** Steps in these states did happen, or may have happened. So they must be undone. */
const NEEDS_UNDO = ['DONE', 'UNSURE', 'UNDOING'];

/**
 * The state machine. It looks only at the saved state to decide what to do next.
 * So a new booking and a booking picked up after a crash use exactly the same code.
 */
export class SagaEngine {
  private readonly store: SagaStore;
  private readonly definitions: StepDefinition[];
  private readonly config: Config;

  constructor(store: SagaStore, definitions: StepDefinition[], config: Config) {
    this.store = store;
    this.definitions = definitions;
    this.config = config;
  }

  async run(saga: Saga): Promise<void> {
    while (saga.status === 'RUNNING') {
      const next = saga.steps.find((step) => step.status !== 'DONE');
      if (next) {
        await this.runStep(saga, next);
      } else {
        saga.status = 'CONFIRMED';
        await this.store.save(saga, undefined, 'ok', 'BOOKING CONFIRMED');
      }
    }
    while (saga.status === 'COMPENSATING') {
      // Reverse order: the last finished step is undone first.
      const next = saga.steps.findLast((step) => NEEDS_UNDO.includes(step.status));
      if (next) {
        await this.undoStep(saga, next);
      } else {
        saga.status = 'CANCELLED';
        await this.store.save(saga, undefined, 'ok', 'BOOKING CANCELLED: every finished step was undone');
      }
    }
  }

  private async runStep(saga: Saga, step: Step): Promise<void> {
    const definition = this.define(step);
    // Already RUNNING in the database means: we crashed after sending the request.
    let outcomeUnknown = step.status === 'RUNNING';
    let lastError = 'the orchestrator stopped';

    while (true) {
      if (outcomeUnknown && (await this.checkIfDone(saga, definition))) {
        step.status = 'DONE';
        await this.store.save(saga, step, 'ok', `${definition.done}: status check says it already happened, so not sending it again`);
        return;
      }
      if (step.attempts >= this.config.maxStepAttempts) break;

      // Save the plan BEFORE calling. After a crash we then know a request may be out there.
      step.status = 'RUNNING';
      step.attempts++;
      await this.store.save(saga, step, 'info', `${definition.doing} (try ${step.attempts})`);
      await sleep(this.config.stepDelayMs);

      try {
        await definition.run(saga, {
          timeoutMs: this.config.callTimeoutMs,
          idempotencyKey: `${saga.id}:${step.name}`, // the same key on every try
          fault: stepFault(saga, step),
        });
        if (saga.faults.crashAt === step.name) await this.crash(saga);
        step.status = 'DONE';
        await this.store.save(saga, step, 'ok', definition.done);
        return;
      } catch (error) {
        if (error instanceof PermanentError) {
          step.status = 'FAILED';
          saga.status = 'COMPENSATING';
          await this.store.save(saga, step, 'error', `${definition.doing} FAILED: ${error.message}. Undoing earlier steps in reverse`);
          return;
        }
        if (!(error instanceof UnknownOutcomeError)) throw error;
        outcomeUnknown = true;
        lastError = error.message;
        await this.store.save(saga, step, 'warn', `${definition.doing}: ${error.message}. Result unknown, checking the status first`);
        await this.backoff(step.attempts);
      }
    }

    // Out of tries, and still no clear answer.
    step.status = 'UNSURE';
    saga.status = definition.undo ? 'COMPENSATING' : 'NEEDS_HUMAN';
    await this.store.save(saga, step, 'error', definition.undo
      ? `${definition.doing}: gave up after ${step.attempts} tries (${lastError}). Undoing it too, in case it did happen`
      : `${definition.doing}: gave up after ${step.attempts} tries (${lastError}). The ticket may be issued, so a HUMAN must check`);
  }

  private async undoStep(saga: Saga, step: Step): Promise<void> {
    const definition = this.define(step);
    if (!definition.undo) throw new Error(`${step.name} has no compensation`);

    let lastError = 'the orchestrator stopped';
    while (step.undoAttempts < this.config.maxUndoAttempts) {
      step.status = 'UNDOING';
      step.undoAttempts++;
      await this.store.save(saga, step, 'info', `Undo "${definition.doing}" (try ${step.undoAttempts})`);
      await sleep(this.config.stepDelayMs);
      try {
        // No status check is needed here: with the same key, undoing twice is safe.
        await definition.undo(saga, {
          timeoutMs: this.config.callTimeoutMs,
          idempotencyKey: `${saga.id}:${step.name}:undo`,
          fault: undoFault(saga, step),
        });
        step.status = 'UNDONE';
        await this.store.save(saga, step, 'ok', definition.undone);
        return;
      } catch (error) {
        if (!(error instanceof PermanentError || error instanceof UnknownOutcomeError)) throw error;
        lastError = error.message;
        await this.store.save(saga, step, 'warn', `Undo "${definition.doing}" failed: ${error.message}`);
        if (step.undoAttempts < this.config.maxUndoAttempts) await this.backoff(step.undoAttempts);
      }
    }
    step.status = 'UNDO_FAILED';
    saga.status = 'NEEDS_HUMAN';
    await this.store.save(saga, step, 'error',
      `Undo "${definition.doing}" failed ${step.undoAttempts} times (${lastError}). A HUMAN must fix this`);
  }

  private async checkIfDone(saga: Saga, definition: StepDefinition): Promise<boolean> {
    try {
      return await definition.isDone(saga, this.config.callTimeoutMs);
    } catch {
      return false; // Still unknown. Sending again with the same key is safe.
    }
  }

  /** Waits longer after each failure. The random part stops many bookings retrying together. */
  private backoff(attempt: number): Promise<void> {
    return sleep(this.config.retryBaseMs * 2 ** (attempt - 1) * (0.75 + Math.random() * 0.5));
  }

  /** DEMO: a real crash. SIGKILL ends the process at once, with no chance to clean up. */
  private async crash(saga: Saga): Promise<never> {
    await this.store.forgetCrash(saga.id);
    process.kill(process.pid, 'SIGKILL');
    return new Promise(() => {}); // Never continue while the signal arrives.
  }

  private define(step: Step): StepDefinition {
    return this.definitions.find((definition) => definition.name === step.name)!;
  }
}

// Translate the fault chosen on the dashboard into what the service should do on this try.
function stepFault({ faults }: Saga, step: Step): string | undefined {
  if (faults.failStep !== step.name) return undefined;
  switch (faults.failKind) {
    case 'reject': return 'reject';
    case 'down': return 'unavailable';
    case 'temporary': return step.attempts <= 2 ? 'unavailable' : undefined;
    case 'timeout': return step.attempts === 1 ? 'slow-reply' : undefined;
    default: return undefined;
  }
}

function undoFault({ faults }: Saga, step: Step): string | undefined {
  if (faults.undoFailStep !== step.name) return undefined;
  if (faults.undoFailKind === 'temporary') return step.undoAttempts <= 2 ? 'unavailable' : undefined;
  return faults.undoFailKind === 'down' ? 'unavailable' : undefined;
}
