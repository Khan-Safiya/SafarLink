import dotenv from 'dotenv';
dotenv.config();

import http from 'http';
import mongoose from 'mongoose';
import { Server } from 'socket.io';
import Redis from 'ioredis';
import { corsOriginsFromEnv, createApp } from './app';
import { clerkAuthenticate } from './middleware/auth';
import { setupSocket } from './socket';
import { socketEmitter } from './socket/emitter';
import { verifyToken } from '@clerk/express';
import { RedisIdempotencyStore } from './middleware/idempotency';
import { releaseExpiredHolds, retryPendingRefunds } from './services/poolBooking';
import { gatewayFromEnv } from './services/paymentGateway';
import { logger } from './infra/logger';

const PORT = process.env.PORT || 5000;

// Redis backs idempotency keys and rate limits so they hold across instances. Without REDIS_URL the
// server falls back to in-memory stores, which is fine for a single local instance only.
const redis = process.env.REDIS_URL ? new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 2 }) : undefined;
if (!redis) logger.warn('REDIS_URL not set: using in-memory idempotency and rate-limit stores (single instance only)');
redis?.on('error', (err) => logger.error({ err }, 'Redis error'));

// Socket.IO is created first so REST handlers can emit to its rooms.
const server = http.createServer();
const io = new Server(server, {
  cors: {
    origin: corsOriginsFromEnv(),
    methods: ['GET', 'POST'],
  },
});

setupSocket(io, {
  verify: async (token) => {
    const claims = await verifyToken(token, { secretKey: process.env.CLERK_SECRET_KEY });
    return claims.sub ?? null;
  },
});

const payments = gatewayFromEnv() ?? null;
if (!payments) logger.warn('Razorpay keys not set: pool-ride booking answers 503 until they are');

const app = createApp({
  authenticate: clerkAuthenticate(),
  payments,
  redis,
  idempotency: redis ? new RedisIdempotencyStore(redis) : undefined,
  emit: socketEmitter(io),
});
server.on('request', app);

// Every minute: give back seats whose 10-minute hold ran out, and finish refunds that failed or were interrupted.
setInterval(() => {
  if (mongoose.connection.readyState !== 1) return;
  releaseExpiredHolds()
    .then((n) => { if (n) logger.info({ released: n }, 'Released expired seat holds'); })
    .catch((err) => logger.error({ err }, 'Releasing expired holds failed'));
  retryPendingRefunds(payments)
    .then((n) => { if (n) logger.info({ refunded: n }, 'Completed pending refunds'); })
    .catch((err) => logger.error({ err }, 'Retrying refunds failed'));
}, 60_000).unref();

mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/safarlink')
  .then(() => logger.info('MongoDB connected'))
  .catch((err) => logger.error({ err }, 'MongoDB connection error'));

server.listen(PORT, () => {
  logger.info({ port: PORT }, 'Server running; Swagger docs at /api-docs');
});
