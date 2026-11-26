import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import UserFeedbackStats from '../models/UserFeedbackStats';
import { as, clearDb, makeApp, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const app = () => makeApp();
const journey = {
    journeyId: 'j1', journeyType: 'metro', origin: 'Vanaz', destination: 'Ramwadi',
    routeAccuracy: 4, comfortRating: 4, waitTimeRating: 3, overallRating: 4,
    journeyTimeMatch: true, fareMatch: true,
};
const submit = (user: string, body: Record<string, unknown> = {}) =>
    request(app()).post('/api/feedback/journey').set(as(user)).send({ ...journey, ...body });

describe('POST /api/feedback/journey', () => {
    it('requires a signed-in user', async () => {
        const res = await request(app()).post('/api/feedback/journey').send({ ...journey, userId: 'alice' });
        expect(res.status).toBe(401);
    });

    it('attributes feedback to the token user, ignoring a body userId', async () => {
        await submit('alice', { userId: 'mallory' });
        const mine = await request(app()).get('/api/feedback/history/me').set(as('alice'));
        expect(mine.body).toHaveLength(1);
        const theirs = await request(app()).get('/api/feedback/history/me').set(as('mallory'));
        expect(theirs.body).toHaveLength(0);
    });

    it('rejects an out-of-range rating with 400', async () => {
        const res = await submit('alice', { overallRating: 9 });
        expect(res.status).toBe(400);
    });
});

describe('stats and history', () => {
    it("returns only the caller's stats", async () => {
        await submit('alice');
        await submit('alice');
        await submit('bob');
        const res = await request(app()).get('/api/feedback/stats/me').set(as('alice'));
        expect(res.status).toBe(200);
        expect(res.body.totalFeedbacks).toBe(2);
    });

    it('no longer serves stats for an arbitrary user id', async () => {
        await submit('alice');
        const res = await request(app()).get('/api/feedback/stats/alice').set(as('bob'));
        expect(res.status).toBe(404);
    });
});

describe('GET /api/feedback/wall', () => {
    it('lists recent feedback without exposing user ids', async () => {
        await submit('alice', { comment: 'Smooth ride' });
        await submit('bob');
        const res = await request(app()).get('/api/feedback/wall').set(as('alice'));
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(2);
        for (const item of res.body) expect(item).not.toHaveProperty('userId');
        expect(res.body.filter((i: { isOwn: boolean }) => i.isOwn)).toHaveLength(1);
    });
});

describe('POST /api/feedback/use-coupon', () => {
    it('redeems a coupon exactly once under concurrent requests', async () => {
        await UserFeedbackStats.create({
            userId: 'alice',
            totalFeedbacks: 25,
            earnedMilestones: [25],
            availableCoupons: [{
                code: 'SAFARLINK25-TEST', discountPct: 25, milestone: 25,
                earned: new Date(), expiresAt: new Date(Date.now() + 86_400_000), used: false,
            }],
        });
        const results = await Promise.all(
            Array.from({ length: 5 }, () =>
                request(app()).post('/api/feedback/use-coupon').set(as('alice')).send({ code: 'SAFARLINK25-TEST' }),
            ),
        );
        expect(results.filter((r) => r.status === 200)).toHaveLength(1);
        const stats = await UserFeedbackStats.findOne({ userId: 'alice' });
        expect(stats!.availableCoupons).toHaveLength(0);
        expect(stats!.usedCoupons).toHaveLength(1);
    });

    it("cannot redeem another user's coupon", async () => {
        await UserFeedbackStats.create({
            userId: 'alice',
            availableCoupons: [{
                code: 'SAFARLINK25-ALICE', discountPct: 25, milestone: 25,
                earned: new Date(), expiresAt: new Date(Date.now() + 86_400_000), used: false,
            }],
        });
        const res = await request(app()).post('/api/feedback/use-coupon').set(as('bob')).send({ code: 'SAFARLINK25-ALICE' });
        expect(res.status).toBe(404);
    });
});
