import express, { NextFunction, Request, RequestHandler, Response } from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import { swaggerUi, specs } from './config/swagger';
import userRoutes from './routes/users';
import routesRouter from './routes/routes';
import rideRoutes from './routes/rides';
import { sharedAutosRouter } from './routes/sharedAutos';
import { incidentsRouter } from './routes/incidents';
import { poolRidesRouter } from './routes/poolRides';
import { paymentsRouter, paymentsWebhook } from './routes/payments';
import { gatewayFromEnv, type PaymentGateway } from './services/paymentGateway';
import { notifierFromEnv, type Notifier } from './services/notify';
import { noopEmitter, type Emitter } from './socket/emitter';
import { MemoryIdempotencyStore, type IdempotencyStore } from './middleware/idempotency';
import { rateLimits } from './middleware/rateLimit';
import type Redis from 'ioredis';
import { httpLogger, logger } from './infra/logger';
import { demoGuestHandler } from './routes/demo';
import { guestAccountsFromEnv, type GuestAccounts } from './services/guestAccounts';
import feedbackRoutes from './routes/feedback';

/**
 * Everything the app needs from the outside world, injected so tests can swap in fakes.
 */
export type AppDeps = {
  /** Sets `req.userId` when the caller is authenticated; must not reject on its own. */
  authenticate: RequestHandler | RequestHandler[];
  /** Sends a WhatsApp message. Defaults to the WhatsApp bot's /notify endpoint. */
  notify?: Notifier;
  /** Pushes real-time events to Socket.IO rooms. Defaults to a no-op (tests, scripts). */
  emit?: Emitter;
  /** Stores booking responses per Idempotency-Key. Defaults to in-memory (single instance, tests). */
  idempotency?: IdempotencyStore;
  /** Shared store for rate limits across instances, and a readiness dependency. In-memory when absent. */
  redis?: Redis;
  /** Browser origins allowed to call the API. Defaults to CORS_ORIGINS (comma-separated) or the local client. */
  corsOrigins?: string[];
  /** Payment provider. Defaults to Razorpay from env; `null` means payments are off (booking answers 503). */
  payments?: PaymentGateway | null;
  /** One-click guest login. Defaults to Clerk when DEMO_MODE=true; `null` means demo login is off (404). */
  guests?: GuestAccounts | null;
  /**
   * Express `trust proxy` as a hop count, so `req.ip` (and every per-IP rate limit) is the visitor, not the
   * hosting load balancer. Defaults to TRUST_PROXY; `false` (off) when unset. Never `true`: that would let a
   * client spoof X-Forwarded-For and dodge the per-IP limits.
   */
  trustProxy?: number | false;
};

/** Parses TRUST_PROXY as a positive hop count; anything else means off. */
export function trustProxyFromEnv(value = process.env.TRUST_PROXY): number | false {
  const hops = Number(value);
  return Number.isInteger(hops) && hops > 0 ? hops : false;
}

export const corsOriginsFromEnv = (): string[] =>
  (process.env.CORS_ORIGINS ?? 'http://localhost:5173').split(',').map((o) => o.trim()).filter(Boolean);

export function createApp(deps: AppDeps): express.Express {
  const notify = deps.notify ?? notifierFromEnv();
  const emit = deps.emit ?? noopEmitter;
  const idempotency = deps.idempotency ?? new MemoryIdempotencyStore();
  const limits = rateLimits(deps.redis);
  const payments = deps.payments === undefined ? gatewayFromEnv() ?? null : deps.payments;

  const guests = deps.guests === undefined ? guestAccountsFromEnv() : deps.guests;

  const app = express();
  app.set('trust proxy', deps.trustProxy === undefined ? trustProxyFromEnv() : deps.trustProxy);

  app.use(httpLogger);
  app.use(cors({ origin: deps.corsOrigins ?? corsOriginsFromEnv() }));
  // The payment webhook needs the raw body for its signature, so it is mounted before the JSON parser.
  app.post('/api/payments/webhook', limits.global, ...paymentsWebhook({ payments, notify }));
  app.use(express.json({ limit: '100kb' }));

  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(specs));

  app.get('/', (_req: Request, res: Response) => {
    res.send('Last Mile Connectivity API is running');
  });

  app.get('/health', (_req: Request, res: Response) => {
    const dbUp = mongoose.connection.readyState === 1;
    res.status(dbUp ? 200 : 503).json({ status: dbUp ? 'ok' : 'degraded', db: dbUp ? 'connected' : 'disconnected' });
  });

  // Readiness: can this instance serve traffic? Used by Docker/hosting healthchecks.
  app.get('/ready', async (_req: Request, res: Response) => {
    const mongo = mongoose.connection.readyState === 1 ? 'up' : 'down';
    let redis: 'up' | 'down' | 'not configured' = 'not configured';
    if (deps.redis) redis = await deps.redis.ping().then(() => 'up' as const, () => 'down' as const);
    const ready = mongo === 'up' && redis !== 'down';
    res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not ready', mongo, redis });
  });

  app.post('/api/demo/guest', limits.global, limits.guest, demoGuestHandler(guests)); // public: no authentication
  app.use('/api', limits.global);
  app.use('/api', deps.authenticate);
  app.use(['/api/shared-autos', '/api/pool-rides'], limits.writes);
  app.use('/api/users', userRoutes);
  app.use('/api/routes', routesRouter);
  app.use('/api/rides', rideRoutes);
  const sharedAutos = sharedAutosRouter({ emit, idempotency });
  app.use('/api/shared-autos/v2', sharedAutos); // old path, kept for one release
  app.use('/api/shared-autos', sharedAutos);
  app.use('/api/incidents', incidentsRouter({ emit }));
  app.use('/api/pool-rides', poolRidesRouter({ notify, idempotency, payments }));
  app.use('/api/feedback', feedbackRoutes);
  app.use('/api/payments', paymentsRouter({ payments, notify }));

  // Central error handler: JSON for every failure.
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.message === 'Unauthenticated') {
      return res.status(401).json({ error: 'Unauthenticated' });
    }
    const status = err?.status || err?.statusCode || 500;
    if (status >= 500) {
      logger.error({ err }, 'Unhandled error');
      return res.status(status).json({ error: 'Internal Server Error' });
    }
    res.status(status).json({ error: err?.message || 'Request failed' });
  });

  return app;
}
