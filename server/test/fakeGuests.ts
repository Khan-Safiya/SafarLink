import type { GuestAccounts } from '../services/guestAccounts';

/** In-memory stand-in for the Clerk guest accounts: records calls and can be told to throw. */
export function fakeGuests(opts: { failCreate?: boolean; failDelete?: boolean; partialFailures?: number } = {}) {
    let seq = 0;
    const calls = {
        created: [] as string[],
        tickets: [] as string[],
        deleted: [] as Date[],
    };
    const guests: GuestAccounts & { calls: typeof calls } = {
        calls,
        async create() {
            if (opts.failCreate) throw new Error('clerk: username not enabled');
            const userId = `user_guest${++seq}`;
            calls.created.push(userId);
            return { userId };
        },
        async signInTicket(userId) {
            calls.tickets.push(userId);
            return `ticket-for-${userId}`;
        },
        async deleteCreatedBefore(cutoff) {
            calls.deleted.push(cutoff);
            if (opts.failDelete) throw new Error('clerk: boom');
            return { deleted: 3, failed: opts.partialFailures ?? 0 };
        },
    };
    return guests;
}
