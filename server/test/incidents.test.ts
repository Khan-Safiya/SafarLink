import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import Incident from '../models/Incident';
import { as, clearDb, makeApp, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

const app = () => makeApp();
const report = (user: string, body: Record<string, unknown> = {}) =>
    request(app()).post('/api/incidents').set(as(user)).send({
        lat: 18.5308, lng: 73.8475, type: 'accident', routeId: 'shivajinagar-swargate', ...body,
    });

describe('POST /api/incidents', () => {
    it('requires a signed-in user', async () => {
        const res = await request(app()).post('/api/incidents').send({ lat: 18.5, lng: 73.8, type: 'accident' });
        expect(res.status).toBe(401);
    });

    it('records the reporter from the token, not the body', async () => {
        const res = await report('alice', { reportedBy: 'mallory' });
        expect(res.status).toBe(201);
        expect(res.body.reportedBy).toBe('alice');
        expect(res.body.geo).toEqual({ type: 'Point', coordinates: [73.8475, 18.5308] });
    });

    it('rejects a non-numeric latitude with 400', async () => {
        const res = await report('alice', { lat: 'north' });
        expect(res.status).toBe(400);
        expect(res.body.issues[0].path).toBe('lat');
    });

    it('rejects an unknown incident type with 400', async () => {
        const res = await report('alice', { type: 'alien_landing' });
        expect(res.status).toBe(400);
    });
});

describe('GET /api/incidents', () => {
    it('is public and lists active incidents for a route', async () => {
        await report('alice');
        const res = await request(app()).get('/api/incidents?routeId=shivajinagar-swargate');
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
    });

    it('filters by distance when near is given', async () => {
        await report('alice'); // Shivajinagar
        await report('bob', { lat: 18.5913, lng: 73.7389 }); // Hinjewadi, ~13 km away
        const res = await request(app()).get('/api/incidents?near=18.5310,73.8470&radiusM=1000');
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(1);
        expect(res.body[0].reportedBy).toBe('alice');
    });
});

describe('POST /api/incidents/:id/confirm', () => {
    it('does not let the reporter confirm their own report', async () => {
        const { body } = await report('alice');
        const res = await request(app()).post(`/api/incidents/${body._id}/confirm`).set(as('alice'));
        expect(res.status).toBe(409);
    });

    it('escalates severity to high only after two confirmations', async () => {
        const { body } = await report('alice');
        const one = await request(app()).post(`/api/incidents/${body._id}/confirm`).set(as('bob'));
        expect(one.status).toBe(200);
        expect(one.body.severity).toBe('medium');
        const again = await request(app()).post(`/api/incidents/${body._id}/confirm`).set(as('bob'));
        expect(again.body.confirmedBy).toEqual(['bob']);
        expect(again.body.severity).toBe('medium');
        const two = await request(app()).post(`/api/incidents/${body._id}/confirm`).set(as('carol'));
        expect(two.body.severity).toBe('high');
    });

    it('rejects a malformed id with 400', async () => {
        const res = await request(app()).post('/api/incidents/not-an-id/confirm').set(as('bob'));
        expect(res.status).toBe(400);
    });
});

describe('DELETE /api/incidents/:id', () => {
    it("forbids resolving someone else's report", async () => {
        const { body } = await report('alice');
        const res = await request(app()).delete(`/api/incidents/${body._id}`).set(as('bob'));
        expect(res.status).toBe(403);
        expect((await Incident.findById(body._id))!.active).toBe(true);
    });

    it('lets the reporter resolve their own report', async () => {
        const { body } = await report('alice');
        const res = await request(app()).delete(`/api/incidents/${body._id}`).set(as('alice'));
        expect(res.status).toBe(200);
        expect((await Incident.findById(body._id))!.active).toBe(false);
    });
});
