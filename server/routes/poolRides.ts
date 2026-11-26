import express, { Request, Response, Router } from 'express';
import { z } from 'zod';
import PoolRide from '../models/PoolRide';
import { requireUser } from '../middleware/auth';
import { indianMobile, objectId, validate } from '../middleware/validate';
import type { Notifier } from '../services/notify';
import type { PaymentGateway } from '../services/paymentGateway';
import { cancelBooking, holdSeat, releaseExpiredHolds } from '../services/poolBooking';
import { idempotent, type IdempotencyStore } from '../middleware/idempotency';
import { sendError } from '../utils/httpError';
import { escapeRegex } from '../utils/text';

const MAX_ADVANCE_BOOKING_MS = 24 * 60 * 60 * 1000;


const listQuery = z.object({
    from: z.string().max(200).optional(),
    to: z.string().max(200).optional(),
    vehicleType: z.enum(['All', 'Bike', 'Car', 'Scooter']).optional(),
    womenOnly: z.enum(['true', 'false']).optional(),
});

const offerBody = z.object({
    hostName: z.string().min(1).max(100),
    hostPhone: indianMobile,
    vehicleType: z.enum(['Bike', 'Car', 'Scooter']),
    vehicleDetails: z.string().min(1).max(200),
    from: z.string().min(1).max(200),
    to: z.string().min(1).max(200),
    departureTime: z.coerce.date().refine((d) => {
        const ms = d.getTime() - Date.now();
        return ms > 0 && ms <= MAX_ADVANCE_BOOKING_MS;
    }, 'Departure time must be between now and 24 hours in the future.'),
    totalSeats: z.coerce.number().int().min(1).max(6),
    farePerSeat: z.coerce.number().min(0).max(10_000),
    paymentDetails: z.string().min(1).max(200),
    womenOnly: z.boolean().default(false),
});

const idParams = z.object({ id: objectId });

const bookBody = z.object({
    userName: z.string().min(1).max(100),
    userPhone: indianMobile,
});

export function poolRidesRouter({ notify, idempotency, payments }: {
    notify: Notifier;
    idempotency: IdempotencyStore;
    payments: PaymentGateway | null;
}): Router {
    const router = express.Router();

    // ── GET /api/pool-rides: search upcoming rides with free seats ───────────
    router.get('/', validate({ query: listQuery }), async (_req: Request, res: Response) => {
        try {
            await releaseExpiredHolds(); // unpaid holds shouldn't hide seats
            const { from, to, vehicleType, womenOnly } = res.locals.query as z.infer<typeof listQuery>;
            const query: Record<string, unknown> = {
                status: 'active',
                availableSeats: { $gt: 0 },
                departureTime: { $gt: new Date() },
            };
            if (from) query.from = { $regex: escapeRegex(from), $options: 'i' };
            if (to) query.to = { $regex: escapeRegex(to), $options: 'i' };
            if (vehicleType && vehicleType !== 'All') query.vehicleType = vehicleType;
            if (womenOnly === 'true') query.womenOnly = true;

            res.json(await PoolRide.find(query).sort({ departureTime: 1 }));
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── POST /api/pool-rides: host a ride ────────────────────────────────────
    router.post('/', requireUser, validate({ body: offerBody }), async (req: Request, res: Response) => {
        try {
            const offer = req.body as z.infer<typeof offerBody>;
            const ride = await PoolRide.create({
                ...offer,
                hostId: req.userId,
                availableSeats: offer.totalSeats,
            });
            res.status(201).json(ride);
        } catch (err: any) {
            sendError(res, err, 'Failed to create pool ride');
        }
    });

    // ── POST /api/pool-rides/:id/book: hold a seat and open the advance payment ──
    // The seat is confirmed (and WhatsApp messages sent) only once the payment is verified: see routes/payments.ts.
    router.post(
        '/:id/book',
        requireUser,
        idempotent(idempotency),
        validate({ params: idParams, body: bookBody }),
        async (req: Request, res: Response) => {
            try {
                const { id } = res.locals.params as { id: string };
                const { userName, userPhone } = req.body as z.infer<typeof bookBody>;
                const result = await holdSeat(id, { userId: req.userId!, userName, userPhone }, {
                    gateway: payments, notify, requestId: String(req.id),
                });
                res.status(201).json(result);
            } catch (err: any) {
                sendError(res, err);
            }
        },
    );

    // ── POST /api/pool-rides/:id/cancel: give the seat back; a paid advance is refunded ──
    router.post('/:id/cancel', requireUser, validate({ params: idParams }), async (req: Request, res: Response) => {
        try {
            const { id } = res.locals.params as { id: string };
            res.json(await cancelBooking(id, req.userId!, { gateway: payments, notify, requestId: String(req.id) }));
        } catch (err: any) {
            sendError(res, err);
        }
    });

    return router;
}
