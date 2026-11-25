import { Response } from 'express';

/**
 * Send a JSON error. Bad input (Mongoose validation errors, malformed ObjectIds)
 * becomes 400 with the reason; anything else is a 500.
 */
export function sendError(res: Response, err: any, fallback?: string) {
    if (err?.name === 'ValidationError' || err?.name === 'CastError') {
        return res.status(400).json({ error: err.message });
    }
    return res.status(500).json({ error: fallback ?? err?.message ?? 'Internal Server Error' });
}
