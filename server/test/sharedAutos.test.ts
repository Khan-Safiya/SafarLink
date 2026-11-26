import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import SharedAuto from '../models/SharedAuto';
import { bookSeat } from '../services/sharedAutoService';
import { as, clearDb, makeApp, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const autoBody = (body: Record<string, unknown> = {}) => ({
    driverName: 'Sunil', driverPhone: '9000000001', vehicleNumber: 'MH 12 AB 1234',
    from: 'Bibwewadi', to: 'Swargate', farePerSeat: 15, estimatedMinutes: 12, distanceKm: 2.8, totalSeats: 3,
    ...body,
});

async function createAuto(app = makeApp(), driver = 'driver', body: Record<string, unknown> = {}) {
    const res = await request(app).post('/api/shared-autos').set(as(driver)).send(autoBody(body));
    expect(res.status).toBe(201);
    return res.body;
}

describe('POST /api/shared-autos (driver creates an auto)', () => {
    it('stores the driver from the token and starts with every seat free', async () => {
        const auto = await createAuto(makeApp(), 'driver', { driverId: 'mallory' });
        expect(auto.driverId).toBe('driver');
        expect(auto.availableSeats).toBe(3);
        expect(auto.status).toBe('waiting');
    });

    it('rejects a second active auto for the same driver', async () => {
        await createAuto();
        const res = await request(makeApp()).post('/api/shared-autos').set(as('driver')).send(autoBody());
        expect(res.status).toBe(409);
    });

    it('rejects more than 6 seats with 400', async () => {
        const res = await request(makeApp()).post('/api/shared-autos').set(as('driver')).send(autoBody({ totalSeats: 7 }));
        expect(res.status).toBe(400);
    });
});

describe('GET /api/shared-autos/mine', () => {
    it("returns the driver's open auto, or null", async () => {
        const none = await request(makeApp()).get('/api/shared-autos/mine').set(as('driver'));
        expect(none.status).toBe(200);
        expect(none.body).toBeNull();
        const auto = await createAuto();
        const mine = await request(makeApp()).get('/api/shared-autos/mine').set(as('driver'));
        expect(mine.body._id).toBe(auto._id);
        const other = await request(makeApp()).get('/api/shared-autos/mine').set(as('someone-else'));
        expect(other.body).toBeNull();
    });
});

describe('GET /api/shared-autos/available', () => {
    it('returns an empty list on an empty database (no built-in demo driver)', async () => {
        const res = await request(makeApp()).get('/api/shared-autos/available');
        expect(res.status).toBe(200);
        expect(res.body).toEqual([]);
        expect(await SharedAuto.countDocuments()).toBe(0);
    });

    it('filters by route', async () => {
        await createAuto(makeApp(), 'd1');
        await createAuto(makeApp(), 'd2', { from: 'Kothrud Depot', to: 'Vanaz Metro' });
        const res = await request(makeApp()).get('/api/shared-autos/available?from=kothrud');
        expect(res.body).toHaveLength(1);
        expect(res.body[0].to).toBe('Vanaz Metro');
    });

    it('is still reachable at the old /v2 path', async () => {
        await createAuto();
        const res = await request(makeApp()).get('/api/shared-autos/v2/available');
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
    });
});

describe('booking a seat', () => {
    it('never oversells: 20 parallel bookings on 3 seats → exactly 3 succeed', async () => {
        const auto = await createAuto();
        const results = await Promise.allSettled(
            Array.from({ length: 20 }, (_, i) => bookSeat(auto._id, { userId: `rider${i}`, userName: `Rider ${i}` })),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
        const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        expect(rejected).toHaveLength(17);
        for (const r of rejected) expect(r.reason.status).toBe(409);

        const saved = await SharedAuto.findById(auto._id);
        expect(saved!.availableSeats).toBe(0);
        expect(saved!.status).toBe('full');
        expect(new Set(saved!.passengers.map((p) => p.userId)).size).toBe(3);
    });

    it('books the token user over HTTP and announces the new seat count', async () => {
        const emit = vi.fn();
        const app = makeApp({ emit });
        const auto = await createAuto(app);
        const res = await request(app).post(`/api/shared-autos/${auto._id}/book`).set(as('rider'))
            .send({ userId: 'mallory', userName: 'Ravi' });
        expect(res.status).toBe(200);
        expect(res.body.passengers[0].userId).toBe('rider');
        expect(res.body.availableSeats).toBe(2);
        expect(emit).toHaveBeenCalledWith(`auto:${auto._id}`, 'auto_seats_changed', expect.objectContaining({
            autoId: String(auto._id), availableSeats: 2, status: 'waiting',
        }));
    });

    it('rejects booking the same auto twice', async () => {
        const auto = await createAuto();
        await request(makeApp()).post(`/api/shared-autos/${auto._id}/book`).set(as('rider')).send({ userName: 'Ravi' });
        const res = await request(makeApp()).post(`/api/shared-autos/${auto._id}/book`).set(as('rider')).send({ userName: 'Ravi' });
        expect(res.status).toBe(409);
        expect(res.body.error).toBe('Already booked');
    });

    it('does not let the driver book their own auto', async () => {
        const auto = await createAuto();
        const res = await request(makeApp()).post(`/api/shared-autos/${auto._id}/book`).set(as('driver')).send({ userName: 'Sunil' });
        expect(res.status).toBe(409);
    });

    it('requires a signed-in user', async () => {
        const auto = await createAuto();
        const res = await request(makeApp()).post(`/api/shared-autos/${auto._id}/book`).send({ userName: 'Ravi' });
        expect(res.status).toBe(401);
    });

    it('rejects a malformed id with 400', async () => {
        const res = await request(makeApp()).post('/api/shared-autos/abc/book').set(as('rider')).send({ userName: 'Ravi' });
        expect(res.status).toBe(400);
    });
});

describe('cancelling and departing', () => {
    it('frees the seat on cancel and reopens a full auto', async () => {
        const auto = await createAuto(makeApp(), 'driver', { totalSeats: 1 });
        await request(makeApp()).post(`/api/shared-autos/${auto._id}/book`).set(as('rider')).send({ userName: 'Ravi' });
        const res = await request(makeApp()).post(`/api/shared-autos/${auto._id}/cancel`).set(as('rider'));
        expect(res.status).toBe(200);
        expect(res.body.availableSeats).toBe(1);
        expect(res.body.status).toBe('waiting');
        expect(res.body.passengers).toHaveLength(0);
    });

    it('returns 404 when cancelling a booking that does not exist', async () => {
        const auto = await createAuto();
        const res = await request(makeApp()).post(`/api/shared-autos/${auto._id}/cancel`).set(as('rider'));
        expect(res.status).toBe(404);
    });

    it('forbids departing someone else\'s auto', async () => {
        const auto = await createAuto();
        const res = await request(makeApp()).post(`/api/shared-autos/${auto._id}/depart`).set(as('rider'));
        expect(res.status).toBe(403);
        expect((await SharedAuto.findById(auto._id))!.status).toBe('waiting');
    });

    it('lets the driver depart, announces it, and then blocks cancelling', async () => {
        const emit = vi.fn();
        const app = makeApp({ emit });
        const auto = await createAuto(app);
        await request(app).post(`/api/shared-autos/${auto._id}/book`).set(as('rider')).send({ userName: 'Ravi' });
        const dep = await request(app).post(`/api/shared-autos/${auto._id}/depart`).set(as('driver'));
        expect(dep.status).toBe(200);
        expect(dep.body.status).toBe('departed');
        expect(emit).toHaveBeenCalledWith(`auto:${auto._id}`, 'auto_has_departed', { autoId: String(auto._id) });
        const res = await request(app).post(`/api/shared-autos/${auto._id}/cancel`).set(as('rider'));
        expect(res.status).toBe(409);
    });
});

describe('removed demo endpoints', () => {
    it('no longer exposes the reset endpoint', async () => {
        const res = await request(makeApp()).post('/api/shared-autos/v2/reset-ramesh').set(as('rider'));
        expect(res.status).toBe(404);
    });
});
