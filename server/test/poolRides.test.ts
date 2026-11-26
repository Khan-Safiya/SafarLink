import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import PoolRide from '../models/PoolRide';
import { as, clearDb, makeApp, startDb, stopDb } from './helpers';
import { fakeGateway } from './fakeGateway';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const inOneHour = () => new Date(Date.now() + 3_600_000).toISOString();
const offer = (body: Record<string, unknown> = {}) => ({
    hostName: 'Asha', hostPhone: '9876543210', vehicleType: 'Car', vehicleDetails: 'Swift MH12AB1234',
    from: 'Kothrud', to: 'Hinjewadi', departureTime: inOneHour(), totalSeats: 2, farePerSeat: 120,
    paymentDetails: 'asha@upi', ...body,
});

async function hostRide(app = makeApp(), body: Record<string, unknown> = {}) {
    const res = await request(app).post('/api/pool-rides').set(as('host')).send(offer(body));
    expect(res.status).toBe(201);
    return res.body;
}

describe('POST /api/pool-rides', () => {
    it('stores the host from the token', async () => {
        const ride = await hostRide(makeApp(), { hostId: 'mallory' });
        expect(ride.hostId).toBe('host');
    });

    it('rejects more than 6 seats with 400', async () => {
        const res = await request(makeApp()).post('/api/pool-rides').set(as('host')).send(offer({ totalSeats: 7 }));
        expect(res.status).toBe(400);
    });

    it('rejects a departure more than 24 hours away with 400', async () => {
        const later = new Date(Date.now() + 25 * 3_600_000).toISOString();
        const res = await request(makeApp()).post('/api/pool-rides').set(as('host')).send(offer({ departureTime: later }));
        expect(res.status).toBe(400);
    });
});

describe('GET /api/pool-rides', () => {
    it('filters women-only rides by the ride flag, not vehicle type', async () => {
        await hostRide(makeApp(), { womenOnly: true, vehicleType: 'Car' });
        await hostRide(makeApp(), { womenOnly: false, vehicleType: 'Scooter' });
        const res = await request(makeApp()).get('/api/pool-rides?womenOnly=true');
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
        expect(res.body[0].vehicleType).toBe('Car');
    });
});

describe('POST /api/pool-rides/:id/book', () => {
    it('requires a signed-in user', async () => {
        const ride = await hostRide();
        const res = await request(makeApp()).post(`/api/pool-rides/${ride._id}/book`)
            .send({ userId: 'rider', userName: 'Ravi', userPhone: '9123456789' });
        expect(res.status).toBe(401);
    });

    it('holds a seat for the token user, then notifies rider and host once the payment is verified', async () => {
        const notify = vi.fn().mockResolvedValue(undefined);
        const gateway = fakeGateway();
        const app = makeApp({ notify, payments: gateway });
        const ride = await hostRide(app);
        const res = await request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('rider'))
            .send({ userId: 'mallory', userName: 'Ravi', userPhone: '+91 91234 56789' });
        expect(res.status).toBe(201);
        expect(res.body.ride.riders[0].userId).toBe('rider');
        expect(res.body.ride.riders[0].userPhone).toBe('9123456789');
        expect(res.body.ride.availableSeats).toBe(1);
        expect(notify).not.toHaveBeenCalled();

        const { orderId } = res.body.checkout;
        const paid = await request(app).post('/api/payments/verify').set(as('rider'))
            .send({ orderId, paymentId: 'pay_1', signature: gateway.signCheckout(orderId, 'pay_1') });
        expect(paid.status).toBe(200);
        expect(notify).toHaveBeenCalledTimes(2);
        expect(notify.mock.calls.map((c) => c[0]).sort()).toEqual(['9123456789', '9876543210']);
        // The request id travels on to the WhatsApp bot so one booking can be traced across services.
        for (const call of notify.mock.calls) expect(call[2]).toBe(paid.headers['x-request-id']);
    });

    it('still confirms the seat when WhatsApp delivery fails', async () => {
        const gateway = fakeGateway();
        const app = makeApp({ notify: vi.fn().mockRejectedValue(new Error('bot down')), payments: gateway });
        const ride = await hostRide(app);
        const res = await request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('rider'))
            .send({ userName: 'Ravi', userPhone: '9123456789' });
        const { orderId } = res.body.checkout;
        const paid = await request(app).post('/api/payments/verify').set(as('rider'))
            .send({ orderId, paymentId: 'pay_1', signature: gateway.signCheckout(orderId, 'pay_1') });
        expect(paid.status).toBe(200);
        expect(paid.body.ride.riders[0].status).toBe('confirmed');
    });

    it('does not let the host book their own ride', async () => {
        const ride = await hostRide();
        const res = await request(makeApp()).post(`/api/pool-rides/${ride._id}/book`).set(as('host'))
            .send({ userName: 'Asha', userPhone: '9876543210' });
        expect(res.status).toBe(409);
    });

    it('rejects an invalid phone number with 400', async () => {
        const ride = await hostRide();
        const res = await request(makeApp()).post(`/api/pool-rides/${ride._id}/book`).set(as('rider'))
            .send({ userName: 'Ravi', userPhone: '12345' });
        expect(res.status).toBe(400);
    });

    it('never oversells seats under concurrent bookings', async () => {
        const ride = await hostRide(makeApp(), { totalSeats: 2 });
        const results = await Promise.all(
            Array.from({ length: 8 }, (_, i) =>
                request(makeApp()).post(`/api/pool-rides/${ride._id}/book`).set(as(`rider${i}`))
                    .send({ userName: `Rider ${i}`, userPhone: '9123456789' }),
            ),
        );
        expect(results.filter((r) => r.status === 201)).toHaveLength(2);
        expect(results.filter((r) => r.status === 409)).toHaveLength(6);
        const saved = await PoolRide.findById(ride._id);
        expect(saved!.availableSeats).toBe(0);
        expect(saved!.status).toBe('full');
        expect(saved!.riders).toHaveLength(2);
    });
});
