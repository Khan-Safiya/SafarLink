/**
 * sessions.js — per-user conversation state for the WhatsApp bot.
 *
 * Backed by Redis when available (survives bot restarts), else by an
 * in-process Map. Sessions expire after ttlS seconds of inactivity.
 *
 * Session shape: { phase: 'idle' | 'route_selection' | 'booking_confirm', ... }
 */

const KEY_PREFIX = 'wa:session:';
const IDLE = Object.freeze({ phase: 'idle' });

function keyFor(userId) {
    return KEY_PREFIX + userId;
}

/**
 * @param {{ redis?: import('ioredis').Redis, ttlS?: number, now?: () => number }} opts
 * @returns {{ get(userId: string): Promise<object>, set(userId: string, session: object): Promise<void>, clear(userId: string): Promise<void> }}
 */
function createSessionStore({ redis, ttlS = 1800, now = Date.now } = {}) {
    if (redis) {
        return {
            async get(userId) {
                const raw = await redis.get(keyFor(userId));
                return raw ? JSON.parse(raw) : { ...IDLE };
            },
            async set(userId, session) {
                await redis.set(keyFor(userId), JSON.stringify(session), 'EX', ttlS);
            },
            async clear(userId) {
                await redis.del(keyFor(userId));
            },
        };
    }

    // Memory fallback: values stored as JSON so callers never share references
    // (same semantics as the Redis store).
    const entries = new Map(); // key -> { json, expiresAt }
    return {
        async get(userId) {
            const key = keyFor(userId);
            const entry = entries.get(key);
            if (!entry) return { ...IDLE };
            if (entry.expiresAt <= now()) {
                entries.delete(key);
                return { ...IDLE };
            }
            return JSON.parse(entry.json);
        },
        async set(userId, session) {
            entries.set(keyFor(userId), { json: JSON.stringify(session), expiresAt: now() + ttlS * 1000 });
        },
        async clear(userId) {
            entries.delete(keyFor(userId));
        },
    };
}

/**
 * Build a store from the environment: Redis when REDIS_URL is set, else memory.
 * Redis connection errors are logged, never thrown at the process.
 */
function fromEnv(env = process.env) {
    const url = env.REDIS_URL && env.REDIS_URL.trim();
    if (!url) {
        console.warn('⚠️ REDIS_URL not set: WhatsApp sessions are kept in memory and lost on restart.');
        return createSessionStore({});
    }
    const Redis = require('ioredis');
    const redis = new Redis(url);
    redis.on('error', (err) => console.error('Redis error (sessions):', err.message));
    return createSessionStore({ redis });
}

module.exports = { createSessionStore, fromEnv, KEY_PREFIX };
