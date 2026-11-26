import type { Server, Socket } from 'socket.io';
import mongoose from 'mongoose';
import PoolRide from '../models/PoolRide';
import Ride from '../models/Ride';
import SharedAuto from '../models/SharedAuto';
import { logger } from '../infra/logger';

type Verify = (token: string) => Promise<string | null>;

/** True when `userId` drives the ride, pool ride or shared auto with this id. */
async function drives(userId: string, rideId: string): Promise<boolean> {
    if (!mongoose.isValidObjectId(rideId)) return false;
    const [ride, pool, auto] = await Promise.all([
        Ride.exists({ _id: rideId, driverId: userId }),
        PoolRide.exists({ _id: rideId, hostId: userId }),
        SharedAuto.exists({ _id: rideId, driverId: userId }),
    ]);
    return !!(ride || pool || auto);
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

/**
 * Real-time layer. Every socket must present a valid session token in the handshake (`auth.token`).
 * Clients can only join and leave rooms, plus push their own location for a ride they drive.
 * Everything else (seat changes, incidents) is emitted by the REST handlers after a successful write.
 */
export function setupSocket(io: Server, { verify }: { verify: Verify }) {
    io.use(async (socket, next) => {
        const token = socket.handshake.auth?.token;
        const userId = typeof token === 'string' ? await verify(token).catch(() => null) : null;
        if (!userId) return next(new Error('Unauthenticated'));
        socket.data.userId = userId;
        socket.data.drives = new Map<string, boolean>();
        next();
    });

    io.on('connection', (socket: Socket) => {
        const userId: string = socket.data.userId;

        // ── Rooms ───────────────────────────────────────────────────────────
        socket.on('join_ride', (rideId: unknown) => { if (isId(rideId)) socket.join(rideId); });
        socket.on('join_route_watch', (routeId: unknown) => { if (isId(routeId)) socket.join(`route:${routeId}`); });
        socket.on('leave_route_watch', (routeId: unknown) => { if (isId(routeId)) socket.leave(`route:${routeId}`); });
        socket.on('join_auto_room', (autoId: unknown) => { if (isId(autoId)) socket.join(`auto:${autoId}`); });
        socket.on('leave_auto_room', (autoId: unknown) => { if (isId(autoId)) socket.leave(`auto:${autoId}`); });

        // ── Live location: only the ride's own driver may broadcast it ──────
        socket.on('update_location', async (data: { rideId?: unknown; lat?: unknown; lng?: unknown }) => {
            const { rideId, lat, lng } = data ?? {};
            if (!isId(rideId) || typeof lat !== 'number' || typeof lng !== 'number') return;

            const cache: Map<string, boolean> = socket.data.drives;
            if (!cache.has(rideId)) cache.set(rideId, await drives(userId, rideId).catch(() => false));
            if (!cache.get(rideId)) {
                logger.warn({ rideId, userId }, 'Dropped location update from a non-driver');
                return;
            }
            socket.to(rideId).emit('location_update', { rideId, lat, lng });
        });
    });
}
