import { describe, expect, it, vi } from 'vitest';
import { notifierFromEnv } from '../services/notify';

describe('notifierFromEnv', () => {
    it('is a silent no-op in production when WA_BOT_URL is not set', async () => {
        const log = { info: vi.fn() };
        const post = vi.fn();
        const notify = notifierFromEnv({ NODE_ENV: 'production' }, log, post);
        await expect(notify('9876543210', 'hi')).resolves.toBeUndefined();
        expect(post).not.toHaveBeenCalled();
        expect(log.info).toHaveBeenCalledOnce();
    });

    it('posts to the bot when WA_BOT_URL is set', async () => {
        const post = vi.fn().mockResolvedValue({});
        const notify = notifierFromEnv({ NODE_ENV: 'production', WA_BOT_URL: 'http://bot.test', NOTIFY_TOKEN: 't' }, { info: vi.fn() }, post);
        await notify('9876543210', 'hi', 'req-1');
        expect(post).toHaveBeenCalledWith('http://bot.test/notify', { phone: '9876543210', message: 'hi' },
            expect.objectContaining({ headers: { 'x-notify-token': 't', 'x-request-id': 'req-1' } }));
    });

    it('defaults to the local bot outside production', async () => {
        const post = vi.fn().mockResolvedValue({});
        await notifierFromEnv({}, { info: vi.fn() }, post)('9876543210', 'hi');
        expect(post.mock.calls[0][0]).toBe('http://localhost:3001/notify');
    });
});
