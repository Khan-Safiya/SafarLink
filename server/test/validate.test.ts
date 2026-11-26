import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { z } from 'zod';
import { indianMobile, latLng, objectId, validate } from '../middleware/validate';
import { HttpError } from '../utils/httpError';

function probeApp() {
    const app = express();
    app.use(express.json());
    app.post(
        '/x/:id',
        validate({
            params: z.object({ id: objectId }),
            body: z.object({ lat: latLng.lat }),
            query: z.object({ limit: z.coerce.number().int().positive().optional() }),
        }),
        (req, res) => res.json({ body: req.body, params: res.locals.params, query: res.locals.query }),
    );
    app.get('/boom', () => {
        throw new HttpError(418, 'Short and stout');
    });
    app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        res.status(err.status ?? 500).json({ error: err.message });
    });
    return app;
}

const VALID_ID = '507f1f77bcf86cd799439011';

describe('validate', () => {
    it('rejects a malformed id with 400 and names the field', async () => {
        const res = await request(probeApp()).post('/x/abc').send({ lat: 18.5 });
        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Invalid request');
        expect(res.body.issues[0]).toEqual({ path: 'id', message: 'Invalid id' });
    });

    it('rejects a non-numeric latitude with 400 and names the field', async () => {
        const res = await request(probeApp()).post(`/x/${VALID_ID}`).send({ lat: 'north' });
        expect(res.status).toBe(400);
        expect(res.body.issues[0].path).toBe('lat');
    });

    it('rejects an out-of-range latitude', async () => {
        const res = await request(probeApp()).post(`/x/${VALID_ID}`).send({ lat: 91 });
        expect(res.status).toBe(400);
    });

    it('passes parsed values through on success', async () => {
        const res = await request(probeApp()).post(`/x/${VALID_ID}?limit=5`).send({ lat: 18.5, extra: 'dropped' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ body: { lat: 18.5 }, params: { id: VALID_ID }, query: { limit: 5 } });
    });

    it('lets HttpError choose the status code', async () => {
        const res = await request(probeApp()).get('/boom');
        expect(res.status).toBe(418);
        expect(res.body).toEqual({ error: 'Short and stout' });
    });
});

describe('indianMobile', () => {
    it('normalises a formatted number to ten digits', () => {
        expect(indianMobile.parse('+91 98765 43210')).toBe('9876543210');
        expect(indianMobile.parse('09876543210')).toBe('9876543210');
    });

    it('rejects numbers that are not Indian mobiles', () => {
        expect(() => indianMobile.parse('12345')).toThrow();
        expect(() => indianMobile.parse('5876543210')).toThrow();
    });
});
