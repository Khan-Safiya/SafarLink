import axios from 'axios';
import { logger } from '../infra/logger';

/** Sends a WhatsApp message to an Indian mobile number (10 digits). Rejects on delivery failure. */
export type Notifier = (phone: string, message: string, requestId?: string) => Promise<void>;

type Post = (url: string, body: unknown, config: { timeout: number; headers: Record<string, string> }) => Promise<unknown>;

/** Delivers through the WhatsApp bot's `POST /notify`, authenticated with the shared `NOTIFY_TOKEN`. */
export function whatsappNotifier(
    baseUrl = process.env.WA_BOT_URL || 'http://localhost:3001',
    token = process.env.NOTIFY_TOKEN,
    post: Post = (url, body, config) => axios.post(url, body, config),
): Notifier {
    return async (phone, message, requestId) => {
        await post(
            `${baseUrl}/notify`,
            { phone, message },
            {
                timeout: 10_000,
                headers: {
                    ...(token && { 'x-notify-token': token }),
                    ...(requestId && { 'x-request-id': requestId }),
                },
            },
        );
    };
}

/**
 * The WhatsApp bot when `WA_BOT_URL` is set (or locally, at localhost:3001). In production without a bot
 * (the hosted demo), a no-op, so confirmed bookings don't log a connection error each time.
 */
export function notifierFromEnv(
    env: Record<string, string | undefined> = process.env,
    log: { info: (m: string) => void } = logger,
    post?: Post,
): Notifier {
    if (!env.WA_BOT_URL && env.NODE_ENV === 'production') {
        log.info('WA_BOT_URL not set: WhatsApp booking confirmations are off');
        return async () => {};
    }
    return whatsappNotifier(env.WA_BOT_URL || 'http://localhost:3001', env.NOTIFY_TOKEN, post);
}
