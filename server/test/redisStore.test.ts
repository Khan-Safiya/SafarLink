import { afterAll, describe, expect, it } from 'vitest';
import Redis from 'ioredis';
import { RedisIdempotencyStore } from '../middleware/idempotency';

// Runs only against a real Redis: REDIS_TEST_URL=redis://127.0.0.1:6379 pnpm test
const url = process.env.REDIS_TEST_URL;
const redis = url ? new Redis(url) : null;
afterAll(async () => { await redis?.quit(); });

describe.skipIf(!redis)('RedisIdempotencyStore (real Redis)', () => {
    it('claims a key once, replays it, and frees it on release', async () => {
        const store = new RedisIdempotencyStore(redis!);
        const key = `idem:test:${Date.now()}`;
        expect(await store.begin(key, 30)).toBe(true);
        expect(await store.begin(key, 30)).toBe(false);
        expect(await store.get(key)).toBeNull(); // pending, not done
        await store.complete(key, { status: 200, body: { ok: true } }, 30);
        expect(await store.get(key)).toEqual({ status: 200, body: { ok: true } });
        expect(await store.begin(key, 30)).toBe(false);
        await store.release(key);
        expect(await store.begin(key, 30)).toBe(true);
        await store.release(key);
    });

    it('lets exactly one of many concurrent claims win', async () => {
        const store = new RedisIdempotencyStore(redis!);
        const key = `idem:race:${Date.now()}`;
        const wins = await Promise.all(Array.from({ length: 20 }, () => store.begin(key, 30)));
        expect(wins.filter(Boolean)).toHaveLength(1);
        await store.release(key);
    });
});
