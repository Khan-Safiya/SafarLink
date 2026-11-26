import axios from 'axios';

/** Sends a WhatsApp message to an Indian mobile number (10 digits). Rejects on delivery failure. */
export type Notifier = (phone: string, message: string, requestId?: string) => Promise<void>;

/** Delivers through the WhatsApp bot's `POST /notify`, authenticated with the shared `NOTIFY_TOKEN`. */
export function whatsappNotifier(
    baseUrl = process.env.WA_BOT_URL || 'http://localhost:3001',
    token = process.env.NOTIFY_TOKEN,
): Notifier {
    return async (phone, message, requestId) => {
        await axios.post(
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
