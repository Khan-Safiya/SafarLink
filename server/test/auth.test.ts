import { describe, expect, it, vi } from 'vitest';

const clerk = vi.hoisted(() => ({ clerkMiddleware: vi.fn(() => 'clerk-mw') }));
vi.mock('@clerk/express', () => ({ clerkMiddleware: clerk.clerkMiddleware, getAuth: vi.fn() }));

import { clerkAuthenticate } from '../middleware/auth';

describe('clerkAuthenticate', () => {
    it('only accepts session tokens minted for the allowed origins', () => {
        clerkAuthenticate(['https://safarlink.example']);
        expect(clerk.clerkMiddleware).toHaveBeenCalledWith({ authorizedParties: ['https://safarlink.example'] });
    });
});
