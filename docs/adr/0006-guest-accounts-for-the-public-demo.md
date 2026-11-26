# 0006. Guest accounts for the public demo

Status: Accepted, 2026-11-26

## Context

Every page except the landing page needs a Clerk login, and the AI service accepts only a Clerk JWT or a service token. A reviewer who opens the hosted demo should reach the app in one click, without signing up. The demo also spends real money (about $0.067 of Google calls per planner run) and runs on free tiers, so it must be hard to abuse.

## Decision

When the server runs with `DEMO_MODE=true`, `POST /api/demo/guest` creates a fresh Clerk user per visitor (username `guest_<8 hex>`, `publicMetadata {guest: true}`) and returns a Clerk sign-in ticket. The client, built with `VITE_DEMO_MODE=true`, signs in with strategy `ticket`. With the flag off, the endpoint answers 404 and the button is not rendered.

- Each guest is a real, separate user, so ownership checks, per-user rate limits and `req.userId` work unchanged, and visitors do not see each other's bookings.
- Account creation is limited to 5 per IP per hour (then 429). On Render the server trusts exactly one proxy hop (`TRUST_PROXY=1`), so the limit is per visitor rather than per load balancer.
- Guests older than 24 h are deleted by a sweep that runs at every server start (a free instance wakes from sleep often) and hourly while it is awake. It deletes the guest's MongoDB data first (autos they drive, pool rides they host, incident reports, feedback and coupons, their seats on other people's rides, the phone number on their payment records), then the Clerk user, so a failure leaves the user in place for the next sweep to retry. A failure on one user is logged and the sweep continues. Payment records stay, without the phone number, because a refund may still be in flight.
- The AI service reads a `guest` claim from the session token (Clerk session-token customisation `{"guest": "{{user.public_metadata.guest}}"}`) and applies 5 requests per minute and 20 per UTC day per guest, plus a global budget of `GUEST_DAILY_BUDGET` (default 50) guest requests per UTC day. The daily counts live in Redis (`INCR` plus a 26 h `EXPIRE` on a per-day key) when `REDIS_URL` is set, so they survive the instance sleeping and restarting. That budget is the cost cap: the worst case per day is the budget times about $0.067 (Google list price per planner run), about $3.40 at 50. This holds only with Redis configured; without it the counts are in memory and reset on every restart. When the budget is used up the service answers 429 with a message the client shows.
- Fail closed: while `DEMO_MODE=true`, non-guest web users spend the same global budget, so a missing session-token claim costs the owner some headroom instead of the cost cap.
- If Clerk refuses `createUser`, the endpoint answers 503 "Demo login is unavailable right now" instead of 500.

## Consequences

- Apart from the guest-minting endpoint (`POST /api/demo/guest`, public, rate limited, 404 unless `DEMO_MODE=true`), every route uses the same auth as production.
- What got worse: the demo depends on Clerk's API at login time and on a manual dashboard setting. If the owner forgets the session-token claim, the AI service cannot tell guests from normal users and applies the normal per-user limits (30/min, 200/day each); the global budget still applies (fail closed, above). Mitigations: the AI service logs a warning at startup when `DEMO_MODE=true`, and the deployment runbook has a check step.
- Without `REDIS_URL` the daily counts are in memory per AI-service instance: they reset on every restart (on Render's free plan, after each 15 idle minutes) and are not shared across instances. The real backstops are then Groq's free-tier daily limit and the per-API daily quotas in Google Cloud (see the runbook). The 5-per-minute guest limit stays in memory either way.
- Sign-up bots can still burn the daily budget and lock real visitors out until tomorrow. The per-IP limit slows this but does not stop a distributed attacker.
- Guest users stay in Clerk for at least 24 h, and until the next server start or hourly tick after that. If the server never wakes, nothing is deleted, but nothing new is created either.

## Alternatives considered

- One shared demo account. Visitors would see and disturb each other's rides and bookings, and one visitor could exhaust the shared limits for everyone.
- Clerk's anonymous or test users. Not available for this flow.
- No login for the demo. Would need an unauthenticated path through every route and the AI service, which is the kind of branch that leaks into production.
