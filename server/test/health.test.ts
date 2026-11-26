import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { as, makeApp, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);

describe('health', () => {
    it('reports ok when the database is connected', async () => {
        const res = await request(makeApp()).get('/health');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ status: 'ok', db: 'connected' });
    });
});

describe('authentication', () => {
    it('rejects a protected route without a user', async () => {
        const res = await request(makeApp()).get('/api/users/me');
        expect(res.status).toBe(401);
        expect(res.body).toEqual({ error: 'Unauthenticated' });
    });

    it('lets an authenticated user through to the handler', async () => {
        const res = await request(makeApp()).get('/api/users/me').set(as('user_1'));
        expect(res.status).toBe(404); // authenticated, but not synced yet
        expect(res.body).toEqual({ error: 'User not found' });
    });
});
