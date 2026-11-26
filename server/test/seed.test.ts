import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import Incident from '../models/Incident';
import PoolRide from '../models/PoolRide';
import SharedAuto from '../models/SharedAuto';
import { seed } from '../scripts/seed';
import { clearDb, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

async function counts() {
    return {
        autos: await SharedAuto.countDocuments({ demo: true }),
        pools: await PoolRide.countDocuments({ demo: true }),
        incidents: await Incident.countDocuments({ demo: true }),
    };
}

describe('seed', () => {
    it('creates demo autos, pool rides and incidents', async () => {
        await seed();
        expect(await counts()).toEqual({ autos: 6, pools: 4, incidents: 5 });
    });

    it('is idempotent', async () => {
        await seed();
        await seed();
        expect(await counts()).toEqual({ autos: 6, pools: 4, incidents: 5 });
    });

    it('leaves real records alone', async () => {
        await SharedAuto.create({
            driverId: 'real_driver', driverName: 'Real', driverPhone: '9876543210', vehicleNumber: 'MH 12 ZZ 9999',
            from: 'A', to: 'B', farePerSeat: 20, estimatedMinutes: 10, distanceKm: 2, totalSeats: 3, availableSeats: 3,
        });
        await seed();
        expect(await SharedAuto.countDocuments({ driverId: 'real_driver' })).toBe(1);
    });

    it('creates pool rides that depart within the next 24 hours', async () => {
        await seed();
        const rides = await PoolRide.find({ demo: true });
        const now = Date.now();
        for (const r of rides) {
            const ms = r.departureTime.getTime() - now;
            expect(ms).toBeGreaterThan(0);
            expect(ms).toBeLessThanOrEqual(24 * 3_600_000);
        }
    });
});
