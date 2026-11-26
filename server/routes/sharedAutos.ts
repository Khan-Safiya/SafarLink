import express, { Request, Response, Router } from 'express';
import { z } from 'zod';
import SharedAuto, { type ISharedAuto } from '../models/SharedAuto';
import { requireUser } from '../middleware/auth';
import { indianMobile, objectId, validate } from '../middleware/validate';
import { bookSeat, cancelSeat, createAuto, departAuto } from '../services/sharedAutoService';
import type { Emitter } from '../socket/emitter';
import { idempotent, type IdempotencyStore } from '../middleware/idempotency';
import { HttpError, sendError } from '../utils/httpError';
import { escapeRegex } from '../utils/text';


const idParams = z.object({ id: objectId });

const availableQuery = z.object({
    from: z.string().max(200).optional(),
    to: z.string().max(200).optional(),
});

const autoBody = z.object({
    driverName: z.string().min(1).max(100),
    driverPhone: indianMobile,
    vehicleNumber: z.string().min(4).max(20),
    from: z.string().min(1).max(200),
    to: z.string().min(1).max(200),
    farePerSeat: z.coerce.number().min(0).max(1_000),
    estimatedMinutes: z.coerce.number().int().min(1).max(240),
    distanceKm: z.coerce.number().min(0).max(200),
    totalSeats: z.coerce.number().int().min(1).max(6),
});

const bookBody = z.object({ userName: z.string().min(1).max(100) });

const seatsPayload = (auto: ISharedAuto) => ({
    autoId: String(auto._id),
    availableSeats: auto.availableSeats,
    status: auto.status,
    passengers: auto.passengers,
});

/** Shared autos: drivers fill seats, riders book them; seat changes are pushed to room `auto:<id>`. */
export function sharedAutosRouter({ emit, idempotency }: { emit: Emitter; idempotency: IdempotencyStore }): Router {
    const router = express.Router();

    // ── GET /available?from=&to=: open autos on a route (public) ─────────────
    router.get('/available', validate({ query: availableQuery }), async (_req: Request, res: Response) => {
        try {
            const { from, to } = res.locals.query as z.infer<typeof availableQuery>;
            const filter: Record<string, unknown> = { status: { $in: ['waiting', 'full'] } };
            if (from) filter.from = { $regex: escapeRegex(from), $options: 'i' };
            if (to) filter.to = { $regex: escapeRegex(to), $options: 'i' };
            res.json(await SharedAuto.find(filter).sort({ createdAt: -1 }));
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── GET /mine: the signed-in driver's open auto, or null ─────────────────
    router.get('/mine', requireUser, async (req: Request, res: Response) => {
        try {
            res.json(await SharedAuto.findOne({ driverId: req.userId, status: { $in: ['waiting', 'full'] } }));
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── GET /:id ─────────────────────────────────────────────────────────────
    router.get('/:id', validate({ params: idParams }), async (_req: Request, res: Response) => {
        try {
            const auto = await SharedAuto.findById((res.locals.params as { id: string }).id);
            if (!auto) throw new HttpError(404, 'Auto not found');
            res.json(auto);
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── POST /: a driver starts filling an auto ──────────────────────────────
    router.post('/', requireUser, validate({ body: autoBody }), async (req: Request, res: Response) => {
        try {
            res.status(201).json(await createAuto(req.userId!, req.body as z.infer<typeof autoBody>));
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── POST /:id/book ───────────────────────────────────────────────────────
    router.post('/:id/book', requireUser, idempotent(idempotency), validate({ params: idParams, body: bookBody }), async (req: Request, res: Response) => {
        try {
            const { id } = res.locals.params as { id: string };
            const auto = await bookSeat(id, { userId: req.userId!, userName: (req.body as { userName: string }).userName });
            emit(`auto:${id}`, 'auto_seats_changed', seatsPayload(auto));
            res.json(auto);
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── POST /:id/cancel ─────────────────────────────────────────────────────
    router.post('/:id/cancel', requireUser, validate({ params: idParams }), async (req: Request, res: Response) => {
        try {
            const { id } = res.locals.params as { id: string };
            const auto = await cancelSeat(id, req.userId!);
            emit(`auto:${id}`, 'auto_seats_changed', seatsPayload(auto));
            res.json(auto);
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── POST /:id/depart: the driver leaves ──────────────────────────────────
    router.post('/:id/depart', requireUser, validate({ params: idParams }), async (req: Request, res: Response) => {
        try {
            const { id } = res.locals.params as { id: string };
            const auto = await departAuto(id, req.userId!);
            emit(`auto:${id}`, 'auto_has_departed', { autoId: id });
            res.json(auto);
        } catch (err: any) {
            sendError(res, err);
        }
    });

    return router;
}
