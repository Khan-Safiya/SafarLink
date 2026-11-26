import type { RequestHandler } from 'express';
import { clerkMiddleware, getAuth } from '@clerk/express';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** The verified user id. Set only by the app's `authenticate` middleware, never from client input. */
      userId?: string;
    }
  }
}

/**
 * Production authentication: verifies the Clerk session token and sets `req.userId`. Never rejects on its own.
 * `authorizedParties` (the browser origins, as for CORS) makes Clerk ignore tokens minted for other sites.
 */
export function clerkAuthenticate(authorizedParties: string[]): RequestHandler[] {
  return [
    clerkMiddleware({ authorizedParties }),
    (req, _res, next) => {
      const { userId } = getAuth(req);
      if (userId) req.userId = userId;
      next();
    },
  ];
}

/** Rejects the request with 401 unless an authenticated user is present. */
export const requireUser: RequestHandler = (req, res, next) => {
  if (!req.userId) {
    res.status(401).json({ error: 'Unauthenticated' });
    return;
  }
  next();
};
