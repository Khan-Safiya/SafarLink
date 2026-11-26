import { logger } from '../infra/logger';
import { Response } from 'express';

/** An error that carries its HTTP status. Throw it from services; route handlers pass it to `sendError` or `next`. */
export class HttpError extends Error {
    constructor(public status: number, message: string) {
        super(message);
        this.name = 'HttpError';
    }
}

/**
 * Send a JSON error. `HttpError` keeps its status; bad input (Mongoose validation errors,
 * malformed ObjectIds) becomes 400 with the reason; anything else is a 500.
 */
export function sendError(res: Response, err: any, fallback?: string) {
    if (err instanceof HttpError) {
        return res.status(err.status).json({ error: err.message });
    }
    if (err?.name === 'ValidationError' || err?.name === 'CastError') {
        return res.status(400).json({ error: err.message });
    }
    // Unexpected failure: log the detail, send nothing internal to the client.
    logger.error({ err }, fallback ?? 'Unhandled error');
    return res.status(500).json({ error: fallback ?? 'Internal Server Error' });
}
