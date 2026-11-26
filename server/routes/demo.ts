import type { RequestHandler } from 'express';
import type { GuestAccounts } from '../services/guestAccounts';
import { logger } from '../infra/logger';

/**
 * `POST /api/demo/guest`, one-click guest login: creates a throwaway Clerk user and hands back a one-time
 * sign-in ticket. Mounted on its own (not as a router) so only this method and path count against the guest limit.
 */
export function demoGuestHandler(guests: GuestAccounts | null): RequestHandler {
    return async (_req, res) => {
        if (!guests) {
            res.status(404).json({ error: 'Not found' });
            return;
        }
        try {
            const { userId } = await guests.create();
            const ticket = await guests.signInTicket(userId);
            res.status(201).json({ ticket });
        } catch (err) {
            logger.error({ err }, 'Guest login failed');
            res.status(503).json({ error: 'Demo login is unavailable right now' });
        }
    };
}
