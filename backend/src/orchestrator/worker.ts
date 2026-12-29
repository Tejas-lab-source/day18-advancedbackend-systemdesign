import { log } from '../shared/log.ts';
import type { Config } from './config.ts';
import type { SagaEngine } from './engine.ts';
import { LeaseLostError, type SagaStore } from './store.ts';
import type { Saga } from './types.ts';

/** Finds unfinished bookings in the database and runs them. This is also the crash recovery. */
export class SagaWorker {
  private readonly store: SagaStore;
  private readonly engine: SagaEngine;
  private readonly config: Config;
  private readonly active = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private polling = false;

  constructor(store: SagaStore, engine: SagaEngine, config: Config) {
    this.store = store;
    this.engine = engine;
    this.config = config;
  }

  start(): void {
    this.timer = setInterval(() => void this.poll(), this.config.pollMs);
    void this.poll();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async poll(): Promise<void> {
    const room = this.config.maxActiveSagas - this.active.size;
    if (this.polling || room <= 0) return;
    this.polling = true;
    try {
      const sagas = await this.store.claim(room, this.config.leaseMs);
      for (const saga of sagas) void this.runOne(saga);
    } catch (error) {
      log('SAGA', `could not look for work: ${(error as Error).message}`);
    } finally {
      this.polling = false;
    }
  }

  private async runOne(saga: Saga): Promise<void> {
    if (this.active.has(saga.id)) return;
    this.active.add(saga.id);
    // While we are alive the lease keeps moving forward. If we die, it runs out.
    const heartbeat = setInterval(() => {
      this.store.renewLease(saga.id, this.config.leaseMs)
        .catch((error) => log('SAGA', `${saga.id} lease not renewed: ${error.message}`));
    }, this.config.leaseMs / 4);
    try {
      await this.engine.run(saga);
    } catch (error) {
      // Nothing is lost: the state is saved, and the booking is picked up again after the lease ends.
      log('SAGA', error instanceof LeaseLostError
        ? `${saga.id} now belongs to another orchestrator, leaving it alone`
        : `${saga.id} interrupted: ${(error as Error).message}`);
    } finally {
      clearInterval(heartbeat);
      this.active.delete(saga.id);
    }
  }
}
