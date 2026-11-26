import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import PoolRide from '../models/PoolRide';
import SharedAuto from '../models/SharedAuto';
import { MemoryIdempotencyStore } from '../middleware/idempotency';
import { as, clearDb, makeApp, startDb, stopDb } from './helpers';
import { fakeGateway } from './fakeGateway';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

async function poolRide() {
    return PoolRide.create({
        hostId: 'host', hostName: 'Asha', hostPhone: '9876543210', vehicleType: 'Car', vehicleDetails: 'Swift',
        from: 'Kothrud', to: 'Hinjewadi', departureTime: new Date(Date.now() + 3_600_000),
        totalSeats: 3, availableSeats: 3, farePerSeat: 100, paymentDetails: 'asha@upi',
    });
}

async function sharedAuto() {
    return SharedAuto.create({
        driverId: 'driver', driverName: 'Sunil', driverPhone: '9000000001', vehicleNumber: 'MH 12 AB 1234',
        from: 'Bibwewadi', to: 'Swargate', farePerSeat: 15, estimatedMinutes: 12, distanceKm: 2.8,
        totalSeats: 3, availableSeats: 3,
    });
}

const book = { userName: 'Ravi', userPhone: '9123456789' };

describe('Idempotency-Key on bookings', () => {
    it('replays the first response for a repeated key without holding a second seat or opening a second order', async () => {
        const gateway = fakeGateway();
        const app = makeApp({ payments: gateway, idempotency: new MemoryIdempotencyStore() });
        const ride = await poolRide();
        const send = () => request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('rider'))
            .set('Idempotency-Key', 'key-1').send(book);

        const first = await send();
        const second = await send();
        expect(first.status).toBe(201);
        expect(second.status).toBe(201);
        expect(second.body).toEqual(first.body);
        expect((await PoolRide.findById(ride._id))!.riders).toHaveLength(1);
        expect(gateway.calls.orders).toHaveLength(1);
    });

    it('answers 409 to a concurrent duplicate while the first is still running', async () => {
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        // Pause the first request inside payment-order creation.
        const gateway = fakeGateway();
        const createOrder = vi.fn(async (input: Parameters<typeof gateway.createOrder>[0]) => { await gate; return gateway.createOrder(input); });
        const app = makeApp({ payments: { ...gateway, createOrder }, idempotency: new MemoryIdempotencyStore() });
        const ride = await poolRide();
        const send = () => request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('rider'))
            .set('Idempotency-Key', 'key-2').send(book);

        const first = send().then((r) => r); // starts the request
        await vi.waitFor(() => expect(createOrder).toHaveBeenCalled());
        const second = await send();
        release();
        expect(second.status).toBe(409);
        expect((await first).status).toBe(201);
    });

    it('scopes keys per user', async () => {
        const app = makeApp({ idempotency: new MemoryIdempotencyStore() });
        const ride = await poolRide();
        const a = await request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('alice')).set('Idempotency-Key', 'same').send(book);
        const b = await request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('bob')).set('Idempotency-Key', 'same').send(book);
        expect(a.status).toBe(201);
        expect(b.status).toBe(201);
        expect((await PoolRide.findById(ride._id))!.riders).toHaveLength(2);
    });

    it('requires the header on booking routes', async () => {
        const app = makeApp({ idempotency: new MemoryIdempotencyStore() });
        const auto = await sharedAuto();
        const res = await request(app).post(`/api/shared-autos/${auto._id}/book`).set('x-test-user', 'rider').send({ userName: 'Ravi' });
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/Idempotency-Key/);
    });

    it('lets a request be retried after a server error', async () => {
        const store = new MemoryIdempotencyStore();
        const app = makeApp({ idempotency: store });
        const auto = await sharedAuto();
        const spy = vi.spyOn(SharedAuto, 'findOneAndUpdate').mockRejectedValueOnce(new Error('db blip'));
        const send = () => request(app).post(`/api/shared-autos/${auto._id}/book`).set(as('rider'))
            .set('Idempotency-Key', 'retry-me').send({ userName: 'Ravi' });
        expect((await send()).status).toBe(500);
        spy.mockRestore();
        expect((await send()).status).toBe(200);
    });
});

describe('rate limits', () => {
    it('limits a user to 20 booking requests per minute', async () => {
        const app = makeApp({ idempotency: new MemoryIdempotencyStore() });
        const auto = await sharedAuto();
        const statuses: number[] = [];
        for (let i = 0; i < 21; i++) {
            const res = await request(app).post(`/api/shared-autos/${auto._id}/cancel`).set(as('rider'));
            statuses.push(res.status);
        }
        expect(statuses.slice(0, 20).every((s) => s !== 429)).toBe(true);
        expect(statuses[20]).toBe(429);
    });
});
