import express, { Request, Response, Router } from 'express';
import { z } from 'zod';
import Incident from '../models/Incident';
import { requireUser } from '../middleware/auth';
import { latLng, objectId, validate } from '../middleware/validate';
import { HttpError, sendError } from '../utils/httpError';
import type { Emitter } from '../socket/emitter';
import type { IIncident } from '../models/Incident';

/** Confirmations from other riders needed before an incident is escalated to high severity. */
const CONFIRMATIONS_TO_ESCALATE = 2;

const idParams = z.object({ id: objectId });

const reportBody = z.object({
    ...latLng,
    type: z.enum(['road_blocked', 'accident', 'waterlogging', 'police_naka', 'oil_spill', 'other']),
    description: z.string().max(500).optional(),
    routeId: z.string().min(1).max(200).optional(),
    severity: z.enum(['low', 'medium', 'high']).optional(),
});

const listQuery = z.object({
    routeId: z.string().optional(),
    near: z
        .string()
        .regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/, 'Use near=lat,lng')
        .transform((s) => s.split(',').map(Number) as [number, number])
        .refine(([lat, lng]) => Math.abs(lat) <= 90 && Math.abs(lng) <= 180, 'Coordinates out of range')
        .optional(),
    radiusM: z.coerce.number().positive().max(50_000).default(2_000),
});

/** The shape live clients receive in `incident_alert`. */
const toAlert = (i: IIncident) => ({
    id: String(i._id),
    lat: i.lat,
    lng: i.lng,
    type: i.type,
    description: i.description,
    routeId: i.routeId,
    severity: i.severity,
    createdAt: i.createdAt,
});

/** Incidents; changes are pushed to watchers of room `route:<routeId>`. */
export function incidentsRouter({ emit }: { emit: Emitter }): Router {
    const router = express.Router();

    // ── POST /api/incidents: report a new incident ───────────────────────────────
    router.post('/', requireUser, validate({ body: reportBody }), async (req: Request, res: Response) => {
        try {
            const { lat, lng, type, description, routeId, severity } = req.body as z.infer<typeof reportBody>;
            const incident = await Incident.create({
                lat, lng, type,
                description: description ?? '',
                ...(severity && { severity }),
                routeId: routeId || 'global',
                reportedBy: req.userId,
                geo: { type: 'Point', coordinates: [lng, lat] },
            });
            emit(`route:${incident.routeId}`, 'incident_alert', toAlert(incident));
            res.status(201).json(incident);
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── GET /api/incidents?routeId=&near=lat,lng&radiusM=: active incidents (public) ──
    router.get('/', validate({ query: listQuery }), async (_req: Request, res: Response) => {
        try {
            const { routeId, near, radiusM } = res.locals.query as z.infer<typeof listQuery>;
            const filter: Record<string, unknown> = { active: true, expiresAt: { $gt: new Date() } };
            if (routeId) filter.routeId = routeId;
            if (near) {
                const [lat, lng] = near;
                filter.geo = { $near: { $geometry: { type: 'Point', coordinates: [lng, lat] }, $maxDistance: radiusM } };
            }
            const query = Incident.find(filter);
            // $near already sorts by distance; otherwise newest first.
            const incidents = near ? await query : await query.sort({ createdAt: -1 });
            res.json(incidents);
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── POST /api/incidents/:id/confirm: another rider confirms an incident ──────
    router.post('/:id/confirm', requireUser, validate({ params: idParams }), async (req: Request, res: Response) => {
        try {
            const { id } = res.locals.params as z.infer<typeof idParams>;
            const existing = await Incident.findById(id);
            if (!existing) throw new HttpError(404, 'Incident not found');
            if (existing.reportedBy === req.userId) throw new HttpError(409, "You can't confirm your own report");

            const incident = await Incident.findByIdAndUpdate(id, { $addToSet: { confirmedBy: req.userId } }, { new: true });
            if (!incident) throw new HttpError(404, 'Incident not found');
            if (incident.confirmedBy.length >= CONFIRMATIONS_TO_ESCALATE && incident.severity !== 'high') {
                incident.severity = 'high';
                await incident.save();
            }
            emit(`route:${incident.routeId}`, 'incident_confirmed', { incidentId: id, routeId: incident.routeId });
            res.json(incident);
        } catch (err: any) {
            sendError(res, err);
        }
    });

    // ── DELETE /api/incidents/:id: the reporter marks it resolved ────────────────
    router.delete('/:id', requireUser, validate({ params: idParams }), async (req: Request, res: Response) => {
        try {
            const { id } = res.locals.params as z.infer<typeof idParams>;
            const incident = await Incident.findById(id);
            if (!incident) throw new HttpError(404, 'Incident not found');
            if (incident.reportedBy !== req.userId) throw new HttpError(403, 'Forbidden');
            incident.active = false;
            await incident.save();
            emit(`route:${incident.routeId}`, 'incident_resolved', { incidentId: id, routeId: incident.routeId });
            res.json({ ok: true });
        } catch (err: any) {
            sendError(res, err);
        }
    });

    return router;
}
