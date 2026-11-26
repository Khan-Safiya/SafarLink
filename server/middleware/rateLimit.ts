import type { RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit, type Store } from 'express-rate-limit';
import type Redis from 'ioredis';
import { RedisStore } from 'rate-limit-redis';

const json = { error: 'Too many requests. Wait a minute and try again.' };

function store(redis: Redis | undefined, prefix: string): Store | undefined {
    if (!redis) return undefined; // express-rate-limit's in-memory store (tests, single instance)
    return new RedisStore({
        prefix,
        sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<any>,
    });
}

/**
 * - `global`: 300 requests per minute per IP across the API.
 * - `writes`: 20 booking-type writes per minute per signed-in user (mount after authentication).
 * - `guest`: 5 guest-account creations per hour per IP.
 * Shared across instances when Redis is given.
 */
export function rateLimits(redis?: Redis): { global: RequestHandler; writes: RequestHandler; guest: RequestHandler } {
    return {
        global: rateLimit({
            windowMs: 60_000,
            limit: 300,
            standardHeaders: 'draft-8',
            legacyHeaders: false,
            message: json,
            store: store(redis, 'rl:global:'),
        }),
        writes: rateLimit({
            windowMs: 60_000,
            limit: 20,
            standardHeaders: 'draft-8',
            legacyHeaders: false,
            message: json,
            keyGenerator: (req) => req.userId ?? ipKeyGenerator(req.ip ?? ''),
            skip: (req) => req.method === 'GET',
            store: store(redis, 'rl:writes:'),
        }),
        guest: rateLimit({
            windowMs: 3_600_000,
            limit: 5,
            standardHeaders: 'draft-8',
            legacyHeaders: false,
            message: { error: 'Too many demo logins from this network. Try again in an hour.' },
            store: store(redis, 'rl:guest:'),
        }),
    };
}
