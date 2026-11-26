import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type Redis from 'ioredis';
import { makeApp, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);

const redisStub = (up: boolean) => ({ ping: async () => { if (!up) throw new Error('down'); return 'PONG'; } }) as unknown as Redis;

describe('request ids', () => {
    it('gives every response an x-request-id', async () => {
        const res = await request(makeApp()).get('/health');
        expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('echoes an incoming x-request-id', async () => {
        const res = await request(makeApp()).get('/health').set('x-request-id', 'trace-123');
        expect(res.headers['x-request-id']).toBe('trace-123');
    });
});

describe('GET /ready', () => {
    it('is ready when MongoDB and Redis are up', async () => {
        const res = await request(makeApp({ redis: redisStub(true) })).get('/ready');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ status: 'ready', mongo: 'up', redis: 'up' });
    });

    it('is not ready when Redis is down, and says which dependency failed', async () => {
        const res = await request(makeApp({ redis: redisStub(false) })).get('/ready');
        expect(res.status).toBe(503);
        expect(res.body).toEqual({ status: 'not ready', mongo: 'up', redis: 'down' });
    });

    it('reports Redis as not configured when the app runs without it', async () => {
        const res = await request(makeApp()).get('/ready');
        expect(res.status).toBe(200);
        expect(res.body.redis).toBe('not configured');
    });
});

describe('CORS', () => {
    it('allows a configured origin', async () => {
        const res = await request(makeApp({ corsOrigins: ['https://safarlink.app'] }))
            .get('/health').set('Origin', 'https://safarlink.app');
        expect(res.headers['access-control-allow-origin']).toBe('https://safarlink.app');
    });

    it('does not allow any other origin', async () => {
        const res = await request(makeApp({ corsOrigins: ['https://safarlink.app'] }))
            .get('/health').set('Origin', 'https://evil.example');
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
});
