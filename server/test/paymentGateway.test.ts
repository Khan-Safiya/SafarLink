import { createHmac } from 'crypto';
import { describe, expect, it, vi } from 'vitest';
import { razorpayGateway } from '../services/paymentGateway';
import { fakeGateway } from './fakeGateway';

const KEYS = { keyId: 'rzp_test_abc', keySecret: 'test_secret', webhookSecret: 'hook_secret' };
const hmac = (secret: string, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex');

describe('razorpayGateway signatures', () => {
    const gw = razorpayGateway(KEYS);

    it('accepts a correct checkout signature and rejects a tampered one', () => {
        const good = hmac('test_secret', 'order_1|pay_1');
        expect(gw.verifyCheckoutSignature('order_1', 'pay_1', good)).toBe(true);
        const tampered = (good[0] === 'a' ? 'b' : 'a') + good.slice(1);
        expect(gw.verifyCheckoutSignature('order_1', 'pay_1', tampered)).toBe(false);
        expect(gw.verifyCheckoutSignature('order_1', 'pay_2', good)).toBe(false);
        expect(gw.verifyCheckoutSignature('order_1', 'pay_1', 'short')).toBe(false);
    });

    it('verifies webhooks over the exact raw bytes', () => {
        const body = Buffer.from('{"event":"payment.captured","amount":1000}');
        const sig = hmac('hook_secret', body);
        expect(gw.verifyWebhookSignature(body, sig)).toBe(true);
        const changed = Buffer.from('{"event":"payment.captured","amount":1001}');
        expect(gw.verifyWebhookSignature(changed, sig)).toBe(false);
    });
});

describe('razorpayGateway safety', () => {
    it('refuses a live key unless explicitly allowed', () => {
        expect(() => razorpayGateway({ ...KEYS, keyId: 'rzp_live_abc' })).toThrow(/live/i);
        expect(() => razorpayGateway({ ...KEYS, keyId: 'rzp_live_abc', allowLive: true })).not.toThrow();
    });
});

describe('razorpayGateway API calls', () => {
    it('creates an order in paise with basic auth', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'order_9' }), { status: 200 }));
        const gw = razorpayGateway({ ...KEYS, fetch: fetchMock });
        const order = await gw.createOrder({ amountPaise: 1200, receipt: 'pool_r1_u1', notes: { rideId: 'r1' } });
        expect(order).toEqual({ id: 'order_9' });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.razorpay.com/v1/orders');
        expect(JSON.parse(init.body)).toEqual({ amount: 1200, currency: 'INR', receipt: 'pool_r1_u1', notes: { rideId: 'r1' } });
        expect(init.headers.Authorization).toBe(`Basic ${Buffer.from('rzp_test_abc:test_secret').toString('base64')}`);
    });

    it('throws with the gateway message when Razorpay rejects a call', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { description: 'Bad amount' } }), { status: 400 }));
        const gw = razorpayGateway({ ...KEYS, fetch: fetchMock });
        await expect(gw.refund('pay_1', 100)).rejects.toThrow(/Bad amount/);
        expect(fetchMock.mock.calls[0][0]).toBe('https://api.razorpay.com/v1/payments/pay_1/refund');
    });
});

describe('fakeGateway', () => {
    it('signs and verifies like the real one and records calls', async () => {
        const gw = fakeGateway();
        const { id } = await gw.createOrder({ amountPaise: 500, receipt: 'r' });
        expect(gw.verifyCheckoutSignature(id, 'pay_x', gw.signCheckout(id, 'pay_x'))).toBe(true);
        const body = Buffer.from('{}');
        expect(gw.verifyWebhookSignature(body, gw.signWebhook(body))).toBe(true);
        await gw.refund('pay_x', 500);
        expect(gw.calls.refunds).toEqual([{ paymentId: 'pay_x', amountPaise: 500 }]);
    });
});
