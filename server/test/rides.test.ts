import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { as, clearDb, makeApp, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const ride = (body: Record<string, unknown> = {}) => ({
    driverName: 'Asha', vehicleType: 'car', from: 'Kothrud', to: 'Vanaz Metro',
    departureTime: new Date(Date.now() + 3_600_000).toISOString(), availableSeats: 3, costPerSeat: 40, ...body,
});

describe('POST /api/rides', () => {
    it('stores the driver from the token', async () => {
        const res = await request(makeApp()).post('/api/rides').set(as('driver')).send(ride({ driverId: 'mallory' }));
        expect(res.status).toBe(201);
        expect(res.body.driverId).toBe('driver');
    });

    it('rejects zero seats with 400', async () => {
        const res = await request(makeApp()).post('/api/rides').set(as('driver')).send(ride({ availableSeats: 0 }));
        expect(res.status).toBe(400);
    });

    it('rejects a negative fare with 400', async () => {
        const res = await request(makeApp()).post('/api/rides').set(as('driver')).send(ride({ costPerSeat: -5 }));
        expect(res.status).toBe(400);
    });
});
