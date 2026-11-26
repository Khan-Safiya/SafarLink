import { randomUUID } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import pino from 'pino';
import pinoHttp from 'pino-http';

/** Structured JSON logs. Quiet under tests; level from LOG_LEVEL otherwise. */
export const logger = pino({
    level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
    redact: ['req.headers.authorization', 'req.headers.cookie'],
});

/**
 * Logs every request with a request id. The id comes from an incoming `x-request-id` (so a trace can span
 * the client, server, AI service and WhatsApp bot) or is generated, and is echoed back on the response.
 */
export const httpLogger = pinoHttp({
    logger,
    genReqId: (req: IncomingMessage, res: ServerResponse) => {
        const incoming = req.headers['x-request-id'];
        const id = typeof incoming === 'string' && incoming.length <= 200 ? incoming : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
    },
    customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
});
