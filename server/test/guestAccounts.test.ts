import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDb, startDb, stopDb } from './helpers';
import { clerkGuestAccounts, deleteUserData, startGuestSweeps, type GuestClerkClient } from '../services/guestAccounts';
import SharedAuto from '../models/SharedAuto';
import PoolRide from '../models/PoolRide';
import Incident from '../models/Incident';
import JourneyFeedback from '../models/JourneyFeedback';
import UserFeedbackStats from '../models/UserFeedbackStats';
import Payment from '../models/Payment';
import Ride from '../models/Ride';
import { User } from '../models/User';
import { fakeGuests } from './fakeGuests';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

type FakeUser = { id: string; createdAt: number; publicMetadata: Record<string, unknown> };

/** A Clerk client stand-in: serves `users` in pages and records every call. */
function fakeClerk(users: FakeUser[], opts: { failDeleteFor?: string[] } = {}) {
    const listCalls: Record<string, unknown>[] = [];
    const deleted: string[] = [];
    const client = {
        users: {
            createUser: vi.fn(),
            async getUserListWithoutCount(params: { offset?: number; limit?: number; createdAtBefore?: number }) {
                listCalls.push({ ...params });
                const matching = users
                    .filter((u) => params.createdAtBefore === undefined || u.createdAt < params.createdAtBefore)
                    .sort((a, b) => a.createdAt - b.createdAt);
                const offset = params.offset ?? 0;
                return { data: matching.slice(offset, offset + (params.limit ?? 10)) };
            },
            async deleteUser(id: string) {
                if (opts.failDeleteFor?.includes(id)) throw new Error('clerk: 403');
                deleted.push(id);
                return { id };
            },
        },
        signInTokens: { createSignInToken: vi.fn() },
    };
    return { client: client as unknown as GuestClerkClient, listCalls, deleted };
}

const quietLog = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const cutoff = new Date('2026-11-25T12:00:00Z');
const old = (i: number) => cutoff.getTime() - 1_000_000 + i;

describe('clerkGuestAccounts.deleteCreatedBefore', () => {
    it('pages through users created before the cutoff and deletes only guests', async () => {
        const users: FakeUser[] = [];
        for (let i = 0; i < 150; i++) users.push({ id: `guest_${i}`, createdAt: old(i), publicMetadata: { guest: true } });
        users.push({ id: 'owner', createdAt: old(200), publicMetadata: {} });
        users.push({ id: 'string_flag', createdAt: old(201), publicMetadata: { guest: 'true' } });
        users.push({ id: 'fresh_guest', createdAt: cutoff.getTime() + 1, publicMetadata: { guest: true } });
        const { client, listCalls, deleted } = fakeClerk(users);

        const result = await clerkGuestAccounts(client, quietLog()).deleteCreatedBefore(cutoff);

        expect(result).toEqual({ deleted: 150, failed: 0 });
        expect(listCalls).toEqual([
            { createdAtBefore: cutoff.getTime(), orderBy: '+created_at', limit: 100, offset: 0 },
            { createdAtBefore: cutoff.getTime(), orderBy: '+created_at', limit: 100, offset: 100 },
        ]);
        expect(deleted).not.toContain('owner');
        expect(deleted).not.toContain('string_flag');
        expect(deleted).not.toContain('fresh_guest');
        expect(deleted).toHaveLength(150);
    });

    it('logs a failed delete and carries on with the rest', async () => {
        const users = ['g1', 'g2', 'g3'].map((id, i) => ({ id, createdAt: old(i), publicMetadata: { guest: true } }));
        const { client, deleted } = fakeClerk(users, { failDeleteFor: ['g2'] });
        const log = quietLog();

        const result = await clerkGuestAccounts(client, log).deleteCreatedBefore(cutoff);

        expect(result).toEqual({ deleted: 2, failed: 1 });
        expect(deleted).toEqual(['g1', 'g3']);
        expect(log.warn).toHaveBeenCalledOnce();
        expect(log.warn.mock.calls[0][0]).toMatchObject({ userId: 'g2' });
    });

    it("deletes the guest's Mongo data before the Clerk user, so a Clerk failure is retried later", async () => {
        await JourneyFeedback.create(feedback('g2'));
        const { client } = fakeClerk([{ id: 'g2', createdAt: old(0), publicMetadata: { guest: true } }], { failDeleteFor: ['g2'] });

        const result = await clerkGuestAccounts(client, quietLog()).deleteCreatedBefore(cutoff);

        expect(result).toEqual({ deleted: 0, failed: 1 });
        expect(await JourneyFeedback.countDocuments({ userId: 'g2' })).toBe(0);
    });
});

describe('deleteUserData', () => {
    it("removes everything the user owns and takes them off other people's rides", async () => {
        const guest = 'user_guest';
        const other = 'user_other';

        await User.create({ clerkId: guest, email: 'g@example.com' });
        await User.create({ clerkId: other, email: 'o@example.com' });
        await SharedAuto.create(auto(guest, { passengers: [] }));
        const othersAuto = await SharedAuto.create(auto(other, {
            totalSeats: 2, availableSeats: 0, status: 'full',
            passengers: [{ userId: guest, userName: 'Guest' }, { userId: 'user_3', userName: 'Three' }],
        }));
        const departedAuto = await SharedAuto.create(auto(other, {
            totalSeats: 2, availableSeats: 1, status: 'departed', passengers: [{ userId: guest, userName: 'Guest' }],
        }));
        await PoolRide.create(pool(guest, { riders: [] }));
        const othersRide = await PoolRide.create(pool(other, {
            totalSeats: 1, availableSeats: 0, status: 'full',
            riders: [{ userId: guest, userName: 'Guest', userPhone: '9876543210', advancePaise: 0 }],
        }));
        await Incident.create(incident(guest));
        const othersIncident = await Incident.create({ ...incident(other), confirmedBy: [guest, 'user_3'] });
        await JourneyFeedback.create(feedback(guest));
        await JourneyFeedback.create(feedback(other));
        await UserFeedbackStats.create({ userId: guest });
        await Ride.create(legacyRide(guest, []));
        const othersLegacy = await Ride.create(legacyRide(other, [guest]));
        await Payment.create({ userId: guest, purpose: 'pool_advance', refId: 'r1', contactPhone: '9876543210', amountPaise: 500, gatewayOrderId: 'order_1', status: 'refunded' });

        await deleteUserData(guest);

        expect(await User.countDocuments({ clerkId: guest })).toBe(0);
        expect(await User.countDocuments({ clerkId: other })).toBe(1);
        expect(await SharedAuto.countDocuments({ driverId: guest })).toBe(0);
        const a = (await SharedAuto.findById(othersAuto._id))!;
        expect(a.passengers.map((p) => p.userId)).toEqual(['user_3']);
        expect(a.availableSeats).toBe(1);
        expect(a.status).toBe('waiting');
        const d = (await SharedAuto.findById(departedAuto._id))!;
        expect(d.passengers).toHaveLength(0);
        expect(d.availableSeats).toBe(1); // a departed auto's seats are not given back
        expect(d.status).toBe('departed');
        expect(await PoolRide.countDocuments({ hostId: guest })).toBe(0);
        const r = (await PoolRide.findById(othersRide._id))!;
        expect(r.riders).toHaveLength(0);
        expect(r.availableSeats).toBe(1);
        expect(r.status).toBe('active');
        expect(await Incident.countDocuments({ reportedBy: guest })).toBe(0);
        expect((await Incident.findById(othersIncident._id))!.confirmedBy).toEqual(['user_3']);
        expect(await JourneyFeedback.countDocuments({ userId: guest })).toBe(0);
        expect(await JourneyFeedback.countDocuments({ userId: other })).toBe(1);
        expect(await UserFeedbackStats.countDocuments({ userId: guest })).toBe(0);
        expect(await Ride.countDocuments({ driverId: guest })).toBe(0);
        expect((await Ride.findById(othersLegacy._id))!.riders).toEqual([]);
        // The payment ledger stays (refunds may still be in flight) but loses the phone number.
        const pay = (await Payment.findOne({ userId: guest }).lean())!;
        expect(pay.status).toBe('refunded');
        expect(pay.contactPhone).toBeUndefined();
    });
});

describe('startGuestSweeps', () => {
    afterEach(() => vi.useRealTimers());

    it('sweeps once straight away and then every hour', async () => {
        vi.useFakeTimers();
        const guests = fakeGuests();
        const timer = startGuestSweeps(guests, quietLog());
        await vi.advanceTimersByTimeAsync(0);
        expect(guests.calls.deleted).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(guests.calls.deleted).toHaveLength(2);
        clearInterval(timer);
    });
});

function auto(driverId: string, extra: Record<string, unknown>) {
    return {
        driverId, driverName: 'D', driverPhone: '9876543210', vehicleNumber: 'MH12AB1234',
        from: 'A', to: 'B', farePerSeat: 20, estimatedMinutes: 10, distanceKm: 3,
        totalSeats: 3, availableSeats: 3, ...extra,
    };
}

function pool(hostId: string, extra: Record<string, unknown>) {
    return {
        hostId, hostName: 'H', hostPhone: '9876543210', vehicleType: 'Car', vehicleDetails: 'Swift',
        from: 'A', to: 'B', departureTime: new Date(Date.now() + 3_600_000), totalSeats: 2, availableSeats: 2,
        farePerSeat: 50, paymentDetails: 'upi@x', ...extra,
    };
}

function incident(reportedBy: string) {
    return {
        lat: 18.52, lng: 73.85, type: 'accident', description: 'x', routeId: 'r', reportedBy,
        geo: { type: 'Point', coordinates: [73.85, 18.52] }, expiresAt: new Date(Date.now() + 3_600_000),
    };
}

function feedback(userId: string) {
    return { userId, ...FEEDBACK_REQUIRED };
}

const FEEDBACK_REQUIRED = {
    journeyId: 'j1', journeyType: 'bus', origin: 'A', destination: 'B', routeAccuracy: 4, comfortRating: 4,
    waitTimeRating: 4, journeyTimeMatch: true, fareMatch: true, overallRating: 4,
};

function legacyRide(driverId: string, riders: string[]) {
    return {
        driverId, driverName: 'D', vehicleType: 'car', from: 'A', to: 'B',
        departureTime: new Date(), availableSeats: 2, riders,
    };
}
