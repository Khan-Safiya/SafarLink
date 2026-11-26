const { test } = require('node:test');
const assert = require('node:assert');
const { createSessionStore } = require('../sessions');

test('memory store: set/get round trip', async () => {
    const store = createSessionStore({});
    const session = { phase: 'booking_confirm', lastQuery: 'A to B', selectedOption: { label: 'fastest' } };
    await store.set('u1@c.us', session);
    assert.deepStrictEqual(await store.get('u1@c.us'), session);
});

test('memory store: a missing key returns idle', async () => {
    const store = createSessionStore({});
    assert.deepStrictEqual(await store.get('nobody@c.us'), { phase: 'idle' });
});

test('memory store: get returns a copy, not the stored object', async () => {
    const store = createSessionStore({});
    await store.set('u1@c.us', { phase: 'route_selection' });
    const got = await store.get('u1@c.us');
    got.phase = 'booking_confirm';
    assert.deepStrictEqual(await store.get('u1@c.us'), { phase: 'route_selection' });
});

test('memory store: entries expire after the TTL (injected clock)', async () => {
    let t = 1_000_000;
    const store = createSessionStore({ ttlS: 60, now: () => t });
    await store.set('u1@c.us', { phase: 'route_selection' });
    t += 59_000;
    assert.deepStrictEqual(await store.get('u1@c.us'), { phase: 'route_selection' });
    t += 2_000;
    assert.deepStrictEqual(await store.get('u1@c.us'), { phase: 'idle' });
});

test('memory store: clear removes the session', async () => {
    const store = createSessionStore({});
    await store.set('u1@c.us', { phase: 'route_selection' });
    await store.clear('u1@c.us');
    assert.deepStrictEqual(await store.get('u1@c.us'), { phase: 'idle' });
});

const REDIS_TEST_URL = process.env.REDIS_TEST_URL;

test('redis: a second store on the same Redis (restart) reads the first store\'s session',
    { skip: REDIS_TEST_URL ? false : 'REDIS_TEST_URL not set' },
    async () => {
        const Redis = require('ioredis');
        const userId = `test-${process.pid}-${Date.now()}@c.us`;
        const r1 = new Redis(REDIS_TEST_URL);
        const r2 = new Redis(REDIS_TEST_URL);
        try {
            const before = createSessionStore({ redis: r1, ttlS: 60 });
            const selected = { label: 'cheapest', fare: { mode: 'Bus', estimated_fare_inr: 25 } };
            await before.set(userId, { phase: 'booking_confirm', lastQuery: 'A to B', selectedOption: selected });
            await r1.quit();

            const after = createSessionStore({ redis: r2, ttlS: 60 });
            const session = await after.get(userId);
            assert.strictEqual(session.phase, 'booking_confirm');
            assert.deepStrictEqual(session.selectedOption, selected);

            const ttl = await r2.ttl(`wa:session:${userId}`);
            assert.ok(ttl > 0 && ttl <= 60, `expected TTL in (0, 60], got ${ttl}`);

            await after.clear(userId);
            assert.deepStrictEqual(await after.get(userId), { phase: 'idle' });
        } finally {
            if (r1.status !== 'end') r1.disconnect();
            await r2.quit();
        }
    });
