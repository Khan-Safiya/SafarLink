import type { RequestHandler } from 'express';
import { z, type ZodType } from 'zod';

type Schemas = { body?: ZodType; query?: ZodType; params?: ZodType };

/**
 * Validates and parses request input. On failure responds 400 with the offending fields.
 * On success: `req.body` is replaced with the parsed body (unknown keys stripped);
 * parsed query and params go to `res.locals.query` / `res.locals.params` (Express 5's `req.query` is read-only).
 */
export function validate(schemas: Schemas): RequestHandler {
    return (req, res, next) => {
        const issues: { path: string; message: string }[] = [];
        const parsed: Record<string, unknown> = {};

        for (const part of ['params', 'query', 'body'] as const) {
            const schema = schemas[part];
            if (!schema) continue;
            const result = schema.safeParse(req[part] ?? {});
            if (result.success) parsed[part] = result.data;
            else issues.push(...result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
        }

        if (issues.length) {
            res.status(400).json({ error: 'Invalid request', issues });
            return;
        }
        if ('body' in parsed) req.body = parsed.body;
        if ('query' in parsed) res.locals.query = parsed.query;
        if ('params' in parsed) res.locals.params = parsed.params;
        next();
    };
}

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const latLng = {
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
};

/** Indian mobile number in any common format → its 10 digits. */
export const indianMobile = z
    .string()
    .transform((raw) => raw.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''))
    .pipe(z.string().regex(/^[6-9]\d{9}$/, 'Enter a valid Indian mobile number'));
