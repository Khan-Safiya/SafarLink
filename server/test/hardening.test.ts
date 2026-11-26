// Regression tests for the final-review findings on Plan 1.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import PoolRide from '../models/PoolRide';
import { MemoryIdempotencyStore } from '../middleware/idempotency';
import { as, clearDb, makeApp, startDb, stopDb } from './helpers';
import { fakeGateway } from './fakeGateway';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const pool = (over: Record<string, unknown> = {}) => PoolRide.create({
    hostId: 'host', hostName: 'Asha', hostPhone: '9876543210', vehicleType: 'Car', vehicleDetails: 'Swift',
    from: 'Kothrud', to: 'Hinjewadi', departureTime: new Date(Date.now() + 3_600_000),
    totalSeats: 3, availableSeats: 3, farePerSeat: 100, paymentDetails: 'asha@upi', ...over,
});
const book = { userName: 'Ravi', userPhone: '9123456789' };

describe('input that used to reach MongoDB raw', () => {
    it('treats regex characters in a ride search as plain text', async () => {
        const res = await request(makeApp()).get('/api/rides?to=(').set(as('rider'));
        expect(res.status).toBe(200);
        expect(res.body).toEqual([]);
    });

    it('rejects a repeated search parameter with 400', async () => {
        const res = await request(makeApp()).get('/api/rides?to=a&to=b').set(as('rider'));
        expect(res.status).toBe(400);
    });

    it('rejects out-of-range coordinates in an incident search with 400', async () => {
        const res = await request(makeApp()).get('/api/incidents?near=999,999');
        expect(res.status).toBe(400);
    });
});

describe('POST /api/users/sync', () => {
    it('answers a request with no body with 400, not a crash', async () => {
        const res = await request(makeApp()).post('/api/users/sync').set(as('user_1'));
        expect(res.status).toBe(400); // email is required to create the user record
        expect(res.body.error).toBe('Invalid request');
    });

    it('rejects an invalid email with 400', async () => {
        const res = await request(makeApp()).post('/api/users/sync').set(as('user_1')).send({ email: 'not-an-email' });
        expect(res.status).toBe(400);
    });

    it('creates the user from a valid body', async () => {
        const res = await request(makeApp()).post('/api/users/sync').set(as('user_1')).send({ email: 'a@b.in', name: 'A' });
        expect(res.status).toBe(200);
        expect(res.body.clerkId).toBe('user_1');
    });
});

describe('pool ride booking', () => {
    it('refuses to book a ride that has already departed', async () => {
        const notify = vi.fn().mockResolvedValue(undefined);
        const ride = await pool({ departureTime: new Date(Date.now() - 3 * 3_600_000) });
        const res = await request(makeApp({ notify })).post(`/api/pool-rides/${ride._id}/book`).set(as('rider')).send(book);
        expect(res.status).toBe(409);
        expect(notify).not.toHaveBeenCalled();
        expect((await PoolRide.findById(ride._id))!.riders).toHaveLength(0);
    });

    it('never sends WhatsApp messages for seeded demo rides', async () => {
        const notify = vi.fn().mockResolvedValue(undefined);
        const gateway = fakeGateway();
        const app = makeApp({ notify, payments: gateway });
        const ride = await pool({ demo: true });
        const res = await request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('rider')).send(book);
        expect(res.status).toBe(201);
        const { orderId } = res.body.checkout;
        const paid = await request(app).post('/api/payments/verify').set(as('rider'))
            .send({ orderId, paymentId: 'pay_1', signature: gateway.signCheckout(orderId, 'pay_1') });
        expect(paid.status).toBe(200);
        expect(notify).not.toHaveBeenCalled();
    });
});

describe('idempotency claims', () => {
    it('holds an in-progress claim only briefly, so a crash cannot block retries for a day', async () => {
        const store = new MemoryIdempotencyStore();
        const begin = vi.spyOn(store, 'begin');
        const complete = vi.spyOn(store, 'complete');
        const ride = await pool();
        await request(makeApp({ idempotency: store, notify: vi.fn().mockResolvedValue(undefined) }))
            .post(`/api/pool-rides/${ride._id}/book`).set(as('rider')).send(book);
        expect(begin.mock.calls[0][1]).toBeLessThanOrEqual(120);
        await vi.waitFor(() => expect(complete).toHaveBeenCalled());
        expect(complete.mock.calls[0][2]).toBe(86_400);
    });
});

describe('server errors', () => {
    it('does not leak internal error messages', async () => {
        const spy = vi.spyOn(PoolRide, 'find').mockImplementationOnce(() => { throw new Error('connection to db-internal-7:27017 refused'); });
        const res = await request(makeApp()).get('/api/pool-rides');
        spy.mockRestore();
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('db-internal');
    });
});
