import type { RequestHandler } from 'express';
import type Redis from 'ioredis';
import { logger } from '../infra/logger';

export type StoredResponse = { status: number; body: unknown };

/**
 * Remembers the outcome of a request per key, so a retried request gets the same answer instead of
 * running twice. `begin` claims a key atomically; only one caller can hold it.
 */
export interface IdempotencyStore {
    /** The completed response for this key, or null if none (unknown or still in progress). */
    get(key: string): Promise<StoredResponse | null>;
    /** Claims the key. False when another request already holds or completed it. */
    begin(key: string, ttlS: number): Promise<boolean>;
    complete(key: string, res: StoredResponse, ttlS: number): Promise<void>;
    /** Drops the claim so the request can be retried (used after a server error). */
    release(key: string): Promise<void>;
}

type Entry = { state: 'pending' } | { state: 'done'; res: StoredResponse };

export class MemoryIdempotencyStore implements IdempotencyStore {
    private entries = new Map<string, { entry: Entry; expiresAt: number }>();

    private read(key: string): Entry | null {
        const hit = this.entries.get(key);
        if (!hit) return null;
        if (hit.expiresAt <= Date.now()) {
            this.entries.delete(key);
            return null;
        }
        return hit.entry;
    }

    async get(key: string) {
        const e = this.read(key);
        return e?.state === 'done' ? e.res : null;
    }

    async begin(key: string, ttlS: number) {
        if (this.read(key)) return false;
        this.entries.set(key, { entry: { state: 'pending' }, expiresAt: Date.now() + ttlS * 1000 });
        return true;
    }

    async complete(key: string, res: StoredResponse, ttlS: number) {
        this.entries.set(key, { entry: { state: 'done', res }, expiresAt: Date.now() + ttlS * 1000 });
    }

    async release(key: string) {
        this.entries.delete(key);
    }
}

export class RedisIdempotencyStore implements IdempotencyStore {
    constructor(private redis: Redis) {}

    async get(key: string) {
        const raw = await this.redis.get(key);
        if (!raw) return null;
        const e = JSON.parse(raw) as Entry;
        return e.state === 'done' ? e.res : null;
    }

    async begin(key: string, ttlS: number) {
        return (await this.redis.set(key, JSON.stringify({ state: 'pending' }), 'EX', ttlS, 'NX')) === 'OK';
    }

    async complete(key: string, res: StoredResponse, ttlS: number) {
        await this.redis.set(key, JSON.stringify({ state: 'done', res } satisfies Entry), 'EX', ttlS);
    }

    async release(key: string) {
        await this.redis.del(key);
    }
}

/**
 * Requires an `Idempotency-Key` header and makes the route safe to retry: the same user sending the same
 * key gets the first response replayed; a duplicate that arrives while the first is running gets 409.
 * 5xx responses are not stored, so a request that failed on our side can be retried.
 * Mount after `requireUser`.
 */
/** How long an in-progress claim lives. Short, so a crash mid-request can't block retries for long. */
const PENDING_TTL_S = 60;

export function idempotent(store: IdempotencyStore, { ttlS = 86_400 } = {}): RequestHandler {
    return async (req, res, next) => {
        const header = req.get('Idempotency-Key');
        if (!header || header.length > 200) {
            res.status(400).json({ error: 'An Idempotency-Key header (up to 200 characters) is required.' });
            return;
        }
        const key = `idem:${req.userId}:${req.method}:${req.originalUrl}:${header}`;

        try {
            const done = await store.get(key);
            if (done) {
                res.status(done.status).json(done.body);
                return;
            }
            if (!(await store.begin(key, PENDING_TTL_S))) {
                res.status(409).json({ error: 'Request in progress' });
                return;
            }
        } catch (err) {
            next(err);
            return;
        }

        const json = res.json.bind(res);
        res.json = (body: unknown) => {
            const finish = res.statusCode >= 500 ? store.release(key) : store.complete(key, { status: res.statusCode, body }, ttlS);
            finish.catch((err) => logger.error({ err, key }, 'Idempotency store write failed'));
            return json(body);
        };
        next();
    };
}
