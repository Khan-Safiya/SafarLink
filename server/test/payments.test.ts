import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import Payment from '../models/Payment';
import PoolRide from '../models/PoolRide';
import { releaseExpiredHolds, retryPendingRefunds } from '../services/poolBooking';
import { fakeGateway } from './fakeGateway';
import { as, clearDb, makeApp, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const pool = (over: Record<string, unknown> = {}) => PoolRide.create({
    hostId: 'host', hostName: 'Asha', hostPhone: '9876543210', vehicleType: 'Car', vehicleDetails: 'Swift',
    from: 'Kothrud', to: 'Hinjewadi', departureTime: new Date(Date.now() + 3_600_000),
    totalSeats: 2, availableSeats: 2, farePerSeat: 120, paymentDetails: 'asha@upi', ...over,
});
const rider = { userName: 'Ravi', userPhone: '9123456789' };

function setup() {
    const gateway = fakeGateway();
    const notify = vi.fn().mockResolvedValue(undefined);
    const app = makeApp({ payments: gateway, notify });
    return { gateway, notify, app };
}

async function hold(app: ReturnType<typeof makeApp>, rideId: unknown, user = 'rider') {
    const res = await request(app).post(`/api/pool-rides/${rideId}/book`).set(as(user)).send(rider);
    expect(res.status).toBe(201);
    return res.body as { checkout: { orderId: string; amountPaise: number; keyId: string; currency: string }; holdExpiresAt: string };
}

function webhook(app: ReturnType<typeof makeApp>, gateway: ReturnType<typeof fakeGateway>, event: string, orderId: string, paymentId: string) {
    const body = JSON.stringify({ event, payload: { payment: { entity: { id: paymentId, order_id: orderId, amount: 1200, status: event === 'payment.captured' ? 'captured' : 'failed' } } } });
    return request(app).post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Razorpay-Signature', gateway.signWebhook(body))
        .send(body);
}

describe('holding a seat', () => {
    it('holds the seat, opens a test-mode order for the 10% advance, and sends no messages yet', async () => {
        const { app, gateway, notify } = setup();
        const ride = await pool();
        const body = await hold(app, ride._id);
        expect(body.checkout).toEqual({ keyId: 'rzp_test_fake', orderId: expect.stringMatching(/^order_fake_\d+$/), amountPaise: 1200, currency: 'INR' });
        expect(gateway.calls.orders[0].amountPaise).toBe(1200);
        const saved = await PoolRide.findById(ride._id);
        expect(saved!.availableSeats).toBe(1);
        expect(saved!.riders[0]).toMatchObject({ userId: 'rider', status: 'held', advancePaise: 1200 });
        expect((await Payment.findOne({ gatewayOrderId: body.checkout.orderId }))!.status).toBe('created');
        expect(notify).not.toHaveBeenCalled();
    });

    it('answers 503 when payments are not configured', async () => {
        const app = makeApp({ payments: null });
        const ride = await pool();
        const res = await request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('rider')).send(rider);
        expect(res.status).toBe(503);
        expect((await PoolRide.findById(ride._id))!.availableSeats).toBe(2);
    });

    it('gives the seat back if the payment record cannot be saved', async () => {
        const { app } = setup();
        const ride = await pool();
        const spy = vi.spyOn(Payment, 'create').mockRejectedValueOnce(new Error('write failed'));
        const res = await request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('rider')).send(rider);
        spy.mockRestore();
        expect(res.status).toBe(500);
        const saved = await PoolRide.findById(ride._id);
        expect(saved!.riders).toHaveLength(0);
        expect(saved!.availableSeats).toBe(2);
    });

    it('treats held seats as taken', async () => {
        const { app } = setup();
        const ride = await pool();
        await hold(app, ride._id, 'a');
        await hold(app, ride._id, 'b');
        const res = await request(app).post(`/api/pool-rides/${ride._id}/book`).set(as('c')).send(rider);
        expect(res.status).toBe(409);
    });
});

describe('confirming a payment', () => {
    it('confirms the seat after a correctly signed checkout callback and notifies both sides', async () => {
        const { app, gateway, notify } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        const res = await request(app).post('/api/payments/verify').set(as('rider')).send({
            orderId: checkout.orderId, paymentId: 'pay_1', signature: gateway.signCheckout(checkout.orderId, 'pay_1'),
        });
        expect(res.status).toBe(200);
        expect(res.body.payment.status).toBe('paid');
        expect(res.body.ride.riders[0].status).toBe('confirmed');
        expect(notify).toHaveBeenCalledTimes(2);
    });

    it('rejects a tampered checkout signature and leaves the seat held', async () => {
        const { app, gateway } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        const res = await request(app).post('/api/payments/verify').set(as('rider')).send({
            orderId: checkout.orderId, paymentId: 'pay_2', signature: gateway.signCheckout(checkout.orderId, 'pay_1'),
        });
        expect(res.status).toBe(400);
        expect((await PoolRide.findById(ride._id))!.riders[0].status).toBe('held');
    });

    it("does not let another user confirm someone else's order", async () => {
        const { app, gateway } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        const res = await request(app).post('/api/payments/verify').set(as('mallory')).send({
            orderId: checkout.orderId, paymentId: 'pay_1', signature: gateway.signCheckout(checkout.orderId, 'pay_1'),
        });
        expect(res.status).toBe(404);
    });

    it('confirms exactly once when the checkout callback and the webhook race', async () => {
        const { app, gateway, notify } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        const [a, b] = await Promise.all([
            request(app).post('/api/payments/verify').set(as('rider')).send({
                orderId: checkout.orderId, paymentId: 'pay_1', signature: gateway.signCheckout(checkout.orderId, 'pay_1'),
            }),
            webhook(app, gateway, 'payment.captured', checkout.orderId, 'pay_1'),
        ]);
        expect(a.status).toBe(200);
        expect(b.status).toBe(200);
        expect(notify).toHaveBeenCalledTimes(2);
        const payment = await Payment.findOne({ gatewayOrderId: checkout.orderId });
        expect(payment!.status).toBe('paid');
        expect(payment!.events.filter((e) => e.type === 'paid')).toHaveLength(1);
        expect((await PoolRide.findById(ride._id))!.riders.filter((r) => r.status === 'confirmed')).toHaveLength(1);
    });

    it('ignores webhook replays after the first', async () => {
        const { app, gateway, notify } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        for (let i = 0; i < 3; i++) expect((await webhook(app, gateway, 'payment.captured', checkout.orderId, 'pay_1')).status).toBe(200);
        expect(notify).toHaveBeenCalledTimes(2);
    });

    it('rejects a forged webhook', async () => {
        const { app } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_1', order_id: checkout.orderId } } } });
        const res = await request(app).post('/api/payments/webhook').set('Content-Type', 'application/json')
            .set('X-Razorpay-Signature', 'deadbeef').send(body);
        expect(res.status).toBe(400);
        expect((await Payment.findOne({ gatewayOrderId: checkout.orderId }))!.status).toBe('created');
    });

    it('keeps the hold after a declined attempt, so a retry in the same checkout confirms the seat', async () => {
        const { app, gateway, notify } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        await webhook(app, gateway, 'payment.failed', checkout.orderId, 'pay_declined');
        const afterDecline = await PoolRide.findById(ride._id);
        expect(afterDecline!.riders[0].status).toBe('held');
        const payment = await Payment.findOne({ gatewayOrderId: checkout.orderId });
        expect(payment!.status).toBe('created');
        expect(payment!.events.some((e) => e.type === 'attempt_failed')).toBe(true);

        await webhook(app, gateway, 'payment.captured', checkout.orderId, 'pay_ok');
        expect((await PoolRide.findById(ride._id))!.riders[0].status).toBe('confirmed');
        expect(gateway.calls.refunds).toHaveLength(0);
        expect(notify).toHaveBeenCalledTimes(2);
    });

    it('acknowledges webhooks for orders it does not know, so Razorpay stops retrying', async () => {
        const { app, gateway } = setup();
        const res = await webhook(app, gateway, 'payment.captured', 'order_from_another_app', 'pay_x');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ ignored: true });
    });
});

describe('expired holds', () => {
    it('frees the seat and expires the payment after 10 minutes', async () => {
        const { app } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        await releaseExpiredHolds(new Date(Date.now() + 11 * 60_000));
        const saved = await PoolRide.findById(ride._id);
        expect(saved!.riders).toHaveLength(0);
        expect(saved!.availableSeats).toBe(2);
        expect((await Payment.findOne({ gatewayOrderId: checkout.orderId }))!.status).toBe('expired');
    });

    it('refunds a payment that arrives after its hold was released, without double-booking', async () => {
        const { app, gateway, notify } = setup();
        const ride = await pool({ totalSeats: 1, availableSeats: 1 });
        const { checkout } = await hold(app, ride._id, 'slow');
        await releaseExpiredHolds(new Date(Date.now() + 11 * 60_000));
        await hold(app, ride._id, 'fast'); // someone else takes the freed seat

        const res = await webhook(app, gateway, 'payment.captured', checkout.orderId, 'pay_late');
        expect(res.status).toBe(200);
        expect(gateway.calls.refunds).toEqual([{ paymentId: 'pay_late', amountPaise: 1200 }]);
        expect((await Payment.findOne({ gatewayOrderId: checkout.orderId }))!.status).toBe('refunded');
        const saved = await PoolRide.findById(ride._id);
        expect(saved!.riders.map((r) => r.userId)).toEqual(['fast']);
        expect(saved!.availableSeats).toBe(0);
        expect(notify).toHaveBeenCalledTimes(1); // the slow rider hears their money is coming back
        expect(notify.mock.calls[0][0]).toBe('9123456789');
    });
});

describe('refunds that fail or time out', () => {
    it('retries a failed late-payment refund until it goes through', async () => {
        const gateway = fakeGateway({ failRefunds: 1 });
        const app = makeApp({ payments: gateway, notify: vi.fn().mockResolvedValue(undefined) });
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        await releaseExpiredHolds(new Date(Date.now() + 11 * 60_000));

        await webhook(app, gateway, 'payment.captured', checkout.orderId, 'pay_late');
        expect((await Payment.findOne({ gatewayOrderId: checkout.orderId }))!.status).toBe('refunding');

        await retryPendingRefunds(gateway, new Date(Date.now() + 5 * 60_000));
        const payment = await Payment.findOne({ gatewayOrderId: checkout.orderId });
        expect(payment!.status).toBe('refunded');
        expect(payment!.refundId).toBeTruthy();
        expect(gateway.calls.refunds).toHaveLength(1);
    });

    it('treats "already refunded" from Razorpay as done after a timed-out refund', async () => {
        const gateway = fakeGateway({ refundTimesOutAfterProcessing: true });
        const app = makeApp({ payments: gateway, notify: vi.fn().mockResolvedValue(undefined) });
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        await request(app).post('/api/payments/verify').set(as('rider')).send({
            orderId: checkout.orderId, paymentId: 'pay_1', signature: gateway.signCheckout(checkout.orderId, 'pay_1'),
        });
        await request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('rider'));
        expect((await Payment.findOne({ gatewayOrderId: checkout.orderId }))!.status).toBe('refunding');

        await retryPendingRefunds(gateway, new Date(Date.now() + 5 * 60_000));
        expect((await Payment.findOne({ gatewayOrderId: checkout.orderId }))!.status).toBe('refunded');
        expect(gateway.calls.refunds).toHaveLength(1); // the money moved once
    });
});

describe('GET /api/payments/mine', () => {
    it("lists only the caller's payments", async () => {
        const { app } = setup();
        const ride = await pool();
        await hold(app, ride._id, 'rider');
        await hold(app, ride._id, 'other');
        const res = await request(app).get('/api/payments/mine').set(as('rider'));
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
        expect(res.body[0]).toMatchObject({ status: 'created', amountPaise: 1200 });
    });
});

describe('cancelling a booking', () => {
    async function paidBooking(over: { gateway?: ReturnType<typeof fakeGateway> } = {}) {
        const gateway = over.gateway ?? fakeGateway();
        const notify = vi.fn().mockResolvedValue(undefined);
        const app = makeApp({ payments: gateway, notify });
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        await request(app).post('/api/payments/verify').set(as('rider')).send({
            orderId: checkout.orderId, paymentId: 'pay_1', signature: gateway.signCheckout(checkout.orderId, 'pay_1'),
        });
        notify.mockClear();
        return { app, gateway, notify, ride, orderId: checkout.orderId };
    }

    it('refunds a confirmed booking exactly once, even when cancel is sent twice at once', async () => {
        const { app, gateway, notify, ride, orderId } = await paidBooking();
        const [a, b] = await Promise.all([
            request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('rider')),
            request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('rider')),
        ]);
        // A repeated cancel is idempotent: both succeed, but the money and the messages move once.
        expect([a.status, b.status]).toEqual([200, 200]);
        expect(notify).toHaveBeenCalledTimes(2); // rider + host, once
        expect(gateway.calls.refunds).toEqual([{ paymentId: 'pay_1', amountPaise: 1200 }]);
        expect((await Payment.findOne({ gatewayOrderId: orderId }))!.status).toBe('refunded');
        const saved = await PoolRide.findById(ride._id);
        expect(saved!.riders).toHaveLength(0);
        expect(saved!.availableSeats).toBe(2);
    });

    it('tells the rider and the host', async () => {
        const { app, notify, ride } = await paidBooking();
        await request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('rider'));
        expect(notify.mock.calls.map((c) => c[0]).sort()).toEqual(['9123456789', '9876543210']);
    });

    it('releases a held seat without any refund', async () => {
        const { app, gateway } = setup();
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        const res = await request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('rider'));
        expect(res.status).toBe(200);
        expect(res.body.refund).toBe('none');
        expect(gateway.calls.refunds).toHaveLength(0);
        expect((await Payment.findOne({ gatewayOrderId: checkout.orderId }))!.status).toBe('expired');
        expect((await PoolRide.findById(ride._id))!.availableSeats).toBe(2);
    });

    it('refuses to cancel after departure', async () => {
        const { app, ride } = await paidBooking();
        await PoolRide.updateOne({ _id: ride._id }, { $set: { departureTime: new Date(Date.now() - 60_000) } });
        const res = await request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('rider'));
        expect(res.status).toBe(409);
    });

    it('cancels even when the refund call fails, and the sweep completes the refund later', async () => {
        const { app, gateway, ride, orderId } = await paidBooking({ gateway: fakeGateway({ failRefunds: 1 }) });
        const res = await request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('rider'));
        expect(res.status).toBe(200);
        expect(res.body.refund).toBe('pending');
        expect((await PoolRide.findById(ride._id))!.riders).toHaveLength(0);
        expect((await Payment.findOne({ gatewayOrderId: orderId }))!.status).toBe('refunding');

        await retryPendingRefunds(gateway, new Date(Date.now() + 5 * 60_000));
        expect((await Payment.findOne({ gatewayOrderId: orderId }))!.status).toBe('refunded');
        expect(gateway.calls.refunds).toHaveLength(1);
    });

    it('notices a payment that confirmed while the cancel was in flight, and refunds it', async () => {
        const gateway = fakeGateway();
        const app = makeApp({ payments: gateway, notify: vi.fn().mockResolvedValue(undefined) });
        const ride = await pool();
        const { checkout } = await hold(app, ride._id);
        const stale = await PoolRide.findById(ride._id); // cancel reads the rider while still held…
        await request(app).post('/api/payments/verify').set(as('rider')).send({
            orderId: checkout.orderId, paymentId: 'pay_1', signature: gateway.signCheckout(checkout.orderId, 'pay_1'),
        }); // …and the payment confirms before cancel acts
        const spy = vi.spyOn(PoolRide, 'findById').mockResolvedValueOnce(stale as any);
        const res = await request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('rider'));
        spy.mockRestore();
        expect(res.status).toBe(200);
        expect(res.body.refund).toBe('done');
        expect(gateway.calls.refunds).toHaveLength(1);
        expect((await PoolRide.findById(ride._id))!.riders).toHaveLength(0);
    });

    it('returns 404 when the user has no booking', async () => {
        const { app } = setup();
        const ride = await pool();
        const res = await request(app).post(`/api/pool-rides/${ride._id}/cancel`).set(as('nobody'));
        expect(res.status).toBe(404);
    });
});
