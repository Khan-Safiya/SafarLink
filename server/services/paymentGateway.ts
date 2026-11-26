import { createHmac, timingSafeEqual } from 'crypto';

/**
 * The payment provider, behind an interface so tests use a fake and the app never depends on the SDK.
 * Amounts are integers in paise.
 */
export interface PaymentGateway {
    /** Public key id the browser checkout needs. */
    keyId: string;
    createOrder(input: { amountPaise: number; receipt: string; notes?: Record<string, string> }): Promise<{ id: string }>;
    refund(paymentId: string, amountPaise: number): Promise<{ id: string }>;
    /** Checkout callback: HMAC_SHA256(order_id + "|" + payment_id, key secret). */
    verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean;
    /** Webhook: HMAC_SHA256(raw body, webhook secret), from the X-Razorpay-Signature header. */
    verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
}

export const hmacHex = (secret: string, data: string | Buffer) => createHmac('sha256', secret).update(data).digest('hex');

/** Constant-time comparison of two hex strings; false for anything malformed. */
export function safeEqualHex(expected: string, given: string): boolean {
    if (typeof given !== 'string' || given.length !== expected.length || !/^[0-9a-f]+$/i.test(given)) return false;
    return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
}

type RazorpayConfig = {
    keyId: string;
    keySecret: string;
    webhookSecret: string;
    /** Live keys move real money. Refused unless this is explicitly true. */
    allowLive?: boolean;
    fetch?: typeof fetch;
};

const API = 'https://api.razorpay.com/v1';

/** Razorpay over its REST API (no SDK). Test-mode keys only, unless `allowLive`. */
export function razorpayGateway(config: RazorpayConfig): PaymentGateway {
    const { keyId, keySecret, webhookSecret, allowLive = false } = config;
    if (keyId.startsWith('rzp_live_') && !allowLive) {
        throw new Error('Refusing a live Razorpay key: this project runs in test mode. Set PAYMENTS_ALLOW_LIVE=true to override.');
    }
    const http = config.fetch ?? fetch;
    const auth = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

    async function call<T>(path: string, body: unknown): Promise<T> {
        const res = await http(`${API}${path}`, {
            method: 'POST',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = (await res.json().catch(() => ({}))) as any;
        if (!res.ok) throw new Error(`Razorpay ${path} failed (${res.status}): ${data?.error?.description ?? 'unknown error'}`);
        return data as T;
    }

    return {
        keyId,
        createOrder: ({ amountPaise, receipt, notes }) =>
            call<{ id: string }>('/orders', { amount: amountPaise, currency: 'INR', receipt, ...(notes && { notes }) })
                .then(({ id }) => ({ id })),
        refund: (paymentId, amountPaise) =>
            call<{ id: string }>(`/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountPaise })
                .then(({ id }) => ({ id })),
        verifyCheckoutSignature: (orderId, paymentId, signature) =>
            safeEqualHex(hmacHex(keySecret, `${orderId}|${paymentId}`), signature),
        verifyWebhookSignature: (rawBody, signature) => safeEqualHex(hmacHex(webhookSecret, rawBody), signature),
    };
}

/** Builds the gateway from env, or undefined when payments aren't configured (routes then answer 503). */
export function gatewayFromEnv(env = process.env): PaymentGateway | undefined {
    const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET } = env;
    if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET || !RAZORPAY_WEBHOOK_SECRET) return undefined;
    return razorpayGateway({
        keyId: RAZORPAY_KEY_ID,
        keySecret: RAZORPAY_KEY_SECRET,
        webhookSecret: RAZORPAY_WEBHOOK_SECRET,
        allowLive: env.PAYMENTS_ALLOW_LIVE === 'true',
    });
}
