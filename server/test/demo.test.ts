import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { makeApp, startDb, stopDb } from './helpers';
import { fakeGuests } from './fakeGuests';
import { sweepGuests } from '../services/guestAccounts';
import { trustProxyFromEnv } from '../app';

beforeAll(startDb);
afterAll(stopDb);

describe('POST /api/demo/guest', () => {
    it('returns 404 when demo mode is off', async () => {
        const res = await request(makeApp({ guests: null })).post('/api/demo/guest');
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ error: 'Not found' });
    });

    it('creates a guest and returns a sign-in ticket', async () => {
        const guests = fakeGuests();
        const res = await request(makeApp({ guests })).post('/api/demo/guest');
        expect(res.status).toBe(201);
        expect(res.body).toEqual({ ticket: `ticket-for-${guests.calls.created[0]}` });
        expect(guests.calls.created).toHaveLength(1);
    });

    it('does not require authentication', async () => {
        const res = await request(makeApp({ guests: fakeGuests() })).post('/api/demo/guest');
        expect(res.status).toBe(201);
    });

    it('answers 503 when Clerk fails', async () => {
        const res = await request(makeApp({ guests: fakeGuests({ failCreate: true }) })).post('/api/demo/guest');
        expect(res.status).toBe(503);
        expect(res.body).toEqual({ error: 'Demo login is unavailable right now' });
    });

    it('limits each IP to 5 guest accounts per hour', async () => {
        const app = makeApp({ guests: fakeGuests() });
        for (let i = 0; i < 5; i++) expect((await request(app).post('/api/demo/guest')).status).toBe(201);
        expect((await request(app).post('/api/demo/guest')).status).toBe(429);
    });

    it('gives each forwarded client IP its own guest limit when trust proxy is on', async () => {
        const app = makeApp({ guests: fakeGuests(), trustProxy: 1 });
        const from = (ip: string) => request(app).post('/api/demo/guest').set('X-Forwarded-For', ip);
        for (let i = 0; i < 5; i++) expect((await from('203.0.113.1')).status).toBe(201);
        expect((await from('203.0.113.1')).status).toBe(429);
        expect((await from('198.51.100.7')).status).toBe(201);
    });

    it('ignores X-Forwarded-For when trust proxy is off', async () => {
        const app = makeApp({ guests: fakeGuests(), trustProxy: false });
        for (let i = 0; i < 5; i++) {
            expect((await request(app).post('/api/demo/guest').set('X-Forwarded-For', `203.0.113.${i}`)).status).toBe(201);
        }
        expect((await request(app).post('/api/demo/guest').set('X-Forwarded-For', '198.51.100.7')).status).toBe(429);
    });

    it('only POST counts against the guest limit', async () => {
        const app = makeApp({ guests: fakeGuests() });
        for (let i = 0; i < 6; i++) await request(app).get('/api/demo/guest');
        expect((await request(app).post('/api/demo/guest')).status).toBe(201);
    });
});

describe('trustProxyFromEnv', () => {
    it('parses a hop count and defaults to off', () => {
        expect(trustProxyFromEnv(undefined)).toBe(false);
        expect(trustProxyFromEnv('')).toBe(false);
        expect(trustProxyFromEnv('0')).toBe(false);
        expect(trustProxyFromEnv('1')).toBe(1);
        expect(trustProxyFromEnv('2')).toBe(2);
        expect(trustProxyFromEnv('true')).toBe(false); // never trust every hop: X-Forwarded-For could be spoofed
    });
});

describe('sweepGuests', () => {
    it('deletes guests older than 24h and never throws', async () => {
        const now = new Date('2026-11-26T12:00:00Z');
        const ok = fakeGuests();
        const okLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        expect(await sweepGuests(ok, now, okLog)).toEqual({ deleted: 3, failed: 0 });
        expect(ok.calls.deleted[0]).toEqual(new Date('2026-11-25T12:00:00Z'));
        expect(okLog.info).toHaveBeenCalledOnce();

        const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        await expect(sweepGuests(fakeGuests({ failDelete: true }), now, log)).resolves.toEqual({ deleted: 0, failed: 0 });
        expect(log.error).toHaveBeenCalledOnce();
    });

    it('logs a warning when some guests could not be deleted', async () => {
        const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        await sweepGuests(fakeGuests({ partialFailures: 2 }), new Date(), log);
        expect(log.warn).toHaveBeenCalledWith({ deleted: 3, failed: 2 }, expect.any(String));
    });
});
