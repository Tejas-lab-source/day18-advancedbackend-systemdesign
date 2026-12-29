import { hostname } from 'node:os';
import { openDatabase } from '../shared/db.ts';
import { log } from '../shared/log.ts';
import { listen } from '../shared/server.ts';
import { createApi } from './api.ts';
import { config } from './config.ts';
import { SagaEngine } from './engine.ts';
import { createSteps } from './steps.ts';
import { SagaStore, SAGA_SCHEMA } from './store.ts';
import { SagaWorker } from './worker.ts';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL is not set');

const pool = await openDatabase(databaseUrl, SAGA_SCHEMA);
// A new name after every start, so a restarted process is never mixed up with the dead one.
const store = new SagaStore(pool, `${hostname()}-${Date.now().toString(36)}`);
const worker = new SagaWorker(store, new SagaEngine(store, createSteps(config), config), config);

const unfinished = await store.countByStatus('RUNNING', 'COMPENSATING');
log('SAGA', `orchestrator ${store.owner} started, ${unfinished} unfinished booking(s) in the database`);

await listen(createApi(store, worker, config), 'SAGA', Number(process.env.PORT ?? 4000));
worker.start();
