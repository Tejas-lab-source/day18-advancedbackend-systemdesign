import express, { type ErrorRequestHandler, type Express } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Pool } from './db.ts';
import { log } from './log.ts';

/** An Express app with JSON bodies and a health check that also tests the database. */
export function createApp(pool: Pool): Express {
  const app = express();
  app.locals.pool = pool; // so the tests can close it
  app.disable('x-powered-by');
  app.use(express.json());
  app.get('/health', async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  });
  return app;
}

/** Starts listening. Port 0 means "any free port", which the tests use. */
export function listen(app: Express, tag: string, port: number): Promise<{ server: Server; url: string }> {
  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    log(tag, `ERROR ${error.message}`);
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({ error: 'internal error' });
  };
  app.use(onError);
  return new Promise((resolve, reject) => {
    const server = app.listen(port, (error) => {
      if (error) return reject(error);
      const actualPort = (server.address() as AddressInfo).port;
      log(tag, `listening on port ${actualPort}`);
      resolve({ server, url: `http://127.0.0.1:${actualPort}` });
    });
  });
}
