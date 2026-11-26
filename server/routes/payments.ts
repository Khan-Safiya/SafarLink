import express, { Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';
import Payment from '../models/Payment';
import { requireUser } from '../middleware/auth';
import { validate } from '../middleware/validate';
import type { Notifier } from '../services/notify';
import type { PaymentGateway } from '../services/paymentGateway';
import { confirmPayment, recordFailedAttempt } from '../services/poolBooking';
import { HttpError, sendError } from '../utils/httpError';
import { logger } from '../infra/logger';

type Deps = { payments: PaymentGateway | null; notify: Notifier };

const verifyBody = z.object({
    orderId: z.string().min(1).max(100),
    paymentId: z.string().min(1).max(100),
    signature: z.string().min(1).max(200),
});

const requireGateway = (payments: PaymentGateway | null): PaymentGateway => {
    if (!payments) throw new HttpError(503, 'Payments are not configured');
    return payments;
};

/** Signed-in routes: the checkout callback and the caller's payment history. */
export function paymentsRouter({ payments, notify }: Deps): Router {
    const router = express.Router();

    // ── POST /api/payments/verify: the browser checkout reports a successful payment ──
    router.post('/verify', requireUser, validate({ body: verifyBody }), async (req: Request, res: Response) => {
        try {
            const gateway = requireGateway(payments);
            const { orderId, paymentId, signature } = req.body as z.infer<typeof verifyBody>;
            const owned = await Payment.exists({ gatewayOrderId: orderId, userId: req.userId });
            if (!owned) throw new HttpError(404, 'Payment not found');
            if (!gateway.verifyCheckoutSignature(orderId, paymentId, signature)) {
                throw new HttpError(400, 'Payment signature is invalid');
            }
            res.json(await confirmPayment(orderId, paymentId, { gateway, notify, requestId: String(req.id) }, 'checkout'));
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── GET /api/payments/mine ───────────────────────────────────────────────
    router.get('/mine', requireUser, async (req: Request, res: Response) => {
        try {
            res.json(await Payment.find({ userId: req.userId }).sort({ createdAt: -1 }).limit(50));
        } catch (err: any) {
            sendError(res, err);
        }
    });

    return router;
}

/**
 * Razorpay webhook. Must be mounted before `express.json()`: the signature covers the exact raw bytes.
 * Answers 200 to anything validly signed (including events we ignore) so Razorpay doesn't retry forever.
 */
export function paymentsWebhook({ payments, notify }: Deps): RequestHandler[] {
    return [
        express.raw({ type: 'application/json', limit: '100kb' }),
        async (req: Request, res: Response) => {
            try {
                const gateway = requireGateway(payments);
                const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
                if (!gateway.verifyWebhookSignature(raw, req.get('X-Razorpay-Signature') ?? '')) {
                    throw new HttpError(400, 'Webhook signature is invalid');
                }
                const event = JSON.parse(raw.toString('utf8')) as {
                    event?: string;
                    payload?: { payment?: { entity?: { id?: string; order_id?: string; error_description?: string } } };
                };
                const entity = event.payload?.payment?.entity;
                if (!entity?.order_id || !entity.id) return res.json({ ignored: true });
                // Orders from elsewhere on the same Razorpay account: acknowledge so Razorpay stops retrying.
                if (!(await Payment.exists({ gatewayOrderId: entity.order_id }))) return res.json({ ignored: true });

                if (event.event === 'payment.captured') {
                    await confirmPayment(entity.order_id, entity.id, { gateway, notify, requestId: String(req.id) }, 'webhook');
                    return res.json({ ok: true });
                }
                if (event.event === 'payment.failed') {
                    await recordFailedAttempt(entity.order_id, entity.error_description ?? 'payment attempt failed');
                    return res.json({ ok: true });
                }
                logger.info({ event: event.event }, 'Ignored payment webhook event');
                res.json({ ignored: true });
            } catch (err: any) {
                if (err instanceof SyntaxError) return res.status(400).json({ error: 'Invalid JSON' });
                sendError(res, err);
            }
        },
    ];
}
