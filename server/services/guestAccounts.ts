import { randomBytes } from 'crypto';
import { clerkClient } from '@clerk/express';
import type { ClerkClient } from '@clerk/backend';
import { User } from '../models/User';
import SharedAuto from '../models/SharedAuto';
import PoolRide from '../models/PoolRide';
import Incident from '../models/Incident';
import JourneyFeedback from '../models/JourneyFeedback';
import UserFeedbackStats from '../models/UserFeedbackStats';
import Payment from '../models/Payment';
import Ride from '../models/Ride';
import { logger } from '../infra/logger';

export type SweepResult = { deleted: number; failed: number };

export interface GuestAccounts {
    /** Creates a Clerk user: username `guest_<8 hex>`, firstName "Guest", publicMetadata { guest: true }. */
    create(): Promise<{ userId: string }>;
    /** A one-time Clerk sign-in ticket for that user, valid 300 s. */
    signInTicket(userId: string): Promise<string>;
    /**
     * Deletes guest users created before `cutoff`: first their data in MongoDB, then the Clerk user.
     * A failure on one user is logged and counted, and the rest carry on.
     */
    deleteCreatedBefore(cutoff: Date): Promise<SweepResult>;
}

/** The part of the Clerk backend client the guest accounts use (lets tests pass a fake). */
export type GuestClerkClient = {
    users: Pick<ClerkClient['users'], 'createUser' | 'getUserListWithoutCount' | 'deleteUser'>;
    signInTokens: Pick<ClerkClient['signInTokens'], 'createSignInToken'>;
};

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };

const PAGE = 100;
const OPEN_AUTO = ['waiting', 'full'];
const OPEN_POOL = ['active', 'full'];

/**
 * Removes everything a user created or appears in: their profile, the shared autos they drive, the pool rides
 * they host, their incident reports and feedback. They are taken off other people's autos and rides (open ones
 * get the seat back) and off incident confirmations. Payment records stay, because a refund may still be in
 * flight, but lose the contact phone number. Safe to run twice.
 */
export async function deleteUserData(userId: string): Promise<void> {
    await SharedAuto.deleteMany({ driverId: userId });
    await SharedAuto.updateMany(
        { 'passengers.userId': userId, status: { $in: OPEN_AUTO } },
        { $pull: { passengers: { userId } }, $inc: { availableSeats: 1 }, $set: { status: 'waiting' } },
    );
    await SharedAuto.updateMany({ 'passengers.userId': userId }, { $pull: { passengers: { userId } } });

    await PoolRide.deleteMany({ hostId: userId });
    await PoolRide.updateMany(
        { 'riders.userId': userId, status: { $in: OPEN_POOL } },
        { $pull: { riders: { userId } }, $inc: { availableSeats: 1 }, $set: { status: 'active' } },
    );
    await PoolRide.updateMany({ 'riders.userId': userId }, { $pull: { riders: { userId } } });

    await Ride.deleteMany({ driverId: userId });
    await Ride.updateMany({ riders: userId }, { $pull: { riders: userId } });

    await Incident.deleteMany({ reportedBy: userId });
    await Incident.updateMany({ confirmedBy: userId }, { $pull: { confirmedBy: userId } });

    await JourneyFeedback.deleteMany({ userId });
    await UserFeedbackStats.deleteMany({ userId });
    await Payment.updateMany({ userId }, { $unset: { contactPhone: 1 } });
    await User.deleteOne({ clerkId: userId });
}

export function clerkGuestAccounts(client: GuestClerkClient = clerkClient, log: Log = logger): GuestAccounts {
    return {
        async create() {
            const user = await client.users.createUser({
                username: `guest_${randomBytes(4).toString('hex')}`,
                firstName: 'Guest',
                publicMetadata: { guest: true },
                skipPasswordRequirement: true,
            });
            return { userId: user.id };
        },
        async signInTicket(userId) {
            const token = await client.signInTokens.createSignInToken({ userId, expiresInSeconds: 300 });
            return token.token;
        },
        async deleteCreatedBefore(cutoff) {
            // Clerk filters by age; collect every page first (oldest first) so deleting can't shift the offsets.
            const stale: string[] = [];
            for (let offset = 0; ; offset += PAGE) {
                const { data } = await client.users.getUserListWithoutCount({
                    createdAtBefore: cutoff.getTime(), orderBy: '+created_at', limit: PAGE, offset,
                });
                // Only accounts this server minted carry guest: true (publicMetadata is backend-only).
                for (const u of data) {
                    if (u.publicMetadata?.guest === true && u.createdAt < cutoff.getTime()) stale.push(u.id);
                }
                if (data.length < PAGE) break;
            }
            const result: SweepResult = { deleted: 0, failed: 0 };
            for (const id of stale) {
                try {
                    // Mongo first: if Clerk then fails, the user still exists and the next sweep retries both.
                    await deleteUserData(id);
                    await client.users.deleteUser(id);
                    result.deleted++;
                } catch (err) {
                    result.failed++;
                    log.warn({ err, userId: id }, 'Deleting guest failed; the next sweep retries');
                }
            }
            return result;
        },
    };
}

export function guestAccountsFromEnv(): GuestAccounts | null {
    return process.env.DEMO_MODE === 'true' ? clerkGuestAccounts() : null;
}

const DAY_MS = 24 * 3_600_000;
const HOUR_MS = 3_600_000;

/** Deletes guests older than 24 h. Never throws: a failure is logged and the next sweep tries again. */
export async function sweepGuests(guests: GuestAccounts, now: Date, log: Log): Promise<SweepResult> {
    try {
        const result = await guests.deleteCreatedBefore(new Date(now.getTime() - DAY_MS));
        if (result.failed) log.warn(result, 'Some expired guest accounts could not be deleted');
        else if (result.deleted) log.info(result, 'Deleted expired guest accounts');
        return result;
    } catch (err) {
        log.error({ err }, 'Guest account sweep failed');
        return { deleted: 0, failed: 0 };
    }
}

/**
 * Sweeps once now and then hourly. A free hosting instance sleeps after a few idle minutes and may never reach
 * an hourly tick, so the start-up sweep is what makes cleanup happen there. Call it once the database is up.
 */
export function startGuestSweeps(guests: GuestAccounts, log: Log, isReady: () => boolean = () => true): NodeJS.Timeout {
    const run = () => {
        if (isReady()) void sweepGuests(guests, new Date(), log);
    };
    run();
    const timer = setInterval(run, HOUR_MS);
    timer.unref();
    return timer;
}
