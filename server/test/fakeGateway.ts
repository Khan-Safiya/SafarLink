import { hmacHex, safeEqualHex, type PaymentGateway } from '../services/paymentGateway';

const KEY_SECRET = 'fake_key_secret';
const WEBHOOK_SECRET = 'fake_webhook_secret';
/** Shared across instances so ids stay unique like real Razorpay ids, even when tests build several apps. */
let orderSeq = 0;

/** In-memory stand-in for Razorpay: same signature scheme, deterministic ids, recorded calls. */
export function fakeGateway(opts: { failRefunds?: number; refundTimesOutAfterProcessing?: boolean } = {}) {
    let refunds = 0;
    let failuresLeft = opts.failRefunds ?? 0;
    const refundedPayments = new Set<string>();
    const calls = {
        orders: [] as { amountPaise: number; receipt: string }[],
        refunds: [] as { paymentId: string; amountPaise: number }[],
    };

    const gateway: PaymentGateway = {
        keyId: 'rzp_test_fake',
        async createOrder({ amountPaise, receipt }) {
            calls.orders.push({ amountPaise, receipt });
            return { id: `order_fake_${++orderSeq}` };
        },
        async refund(paymentId, amountPaise) {
            if (failuresLeft > 0) {
                failuresLeft--;
                throw new Error('Razorpay refund failed (502): gateway unavailable');
            }
            if (refundedPayments.has(paymentId)) {
                throw new Error('Razorpay /payments/x/refund failed (400): The payment has been fully refunded already');
            }
            refundedPayments.add(paymentId);
            calls.refunds.push({ paymentId, amountPaise });
            if (opts.refundTimesOutAfterProcessing) throw new Error('Razorpay request timed out');
            return { id: `rfnd_fake_${++refunds}` };
        },
        verifyCheckoutSignature: (orderId, paymentId, signature) =>
            safeEqualHex(hmacHex(KEY_SECRET, `${orderId}|${paymentId}`), signature),
        verifyWebhookSignature: (rawBody, signature) => safeEqualHex(hmacHex(WEBHOOK_SECRET, rawBody), signature),
    };

    return {
        ...gateway,
        calls,
        signCheckout: (orderId: string, paymentId: string) => hmacHex(KEY_SECRET, `${orderId}|${paymentId}`),
        signWebhook: (rawBody: Buffer | string) => hmacHex(WEBHOOK_SECRET, rawBody),
    };
}
