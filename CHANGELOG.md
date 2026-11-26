# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security and correctness (Plan 1: backend foundations)
- **server:** every user-scoped route takes the user from the verified Clerk token (`@clerk/express`), never from the request; ownership checks return `403`. Inputs are validated with zod (`400` with field issues).
- **server:** seat booking (shared autos, pool rides), coupon redemption and feedback stats are single atomic updates: 20 parallel bookings on 3 seats → exactly 3 succeed. Bookings take an `Idempotency-Key` (Redis), and writes are rate-limited.
- **server:** removed the hardcoded "Ramesh" driver and its reset endpoint; demo data comes from an idempotent seed script (`pnpm -C server seed`). Shared autos v1 and v2 merged into one API; drivers can start and depart autos from the Driver screen.
- **server:** Socket.IO requires a Clerk token; only the server emits seat and incident events, and only a ride's driver can broadcast its location.
- **server:** the fake polyline-hash safety score is replaced by one computed from reported incidents near the route (`—` when there is no data).
- **server:** structured logs with request ids, `/ready` (Mongo + Redis), CORS allow-list, no internal error text in 5xx responses.
- **chatbot:** every endpoint needs a Clerk JWT or the bot's service token, with per-caller rate limits; `GET /config` (which exposed the Maps key) is gone; the Meta webhook verifies `X-Hub-Signature-256`.
- **WhatsApp bot:** `/notify` requires `NOTIFY_TOKEN`; calls to the AI service send `SERVICE_TOKEN`.

### Payments and resilience (Plan 2)
- **server:** pool-ride advances are paid through Razorpay **test mode**: a seat is held for 10 minutes, confirmed only by a signed checkout callback or webhook (whichever arrives first, applied once), released if unpaid, and refunded if the payment arrives after the hold expired. Cancelling refunds exactly once; failed or interrupted refunds are retried every minute until Razorpay confirms.
- **WhatsApp bot:** conversation state lives in Redis, so a restart doesn't lose a rider's selected route.
- **client:** Razorpay Checkout for pool seats; every server call goes through the authenticated API client; first automated UI tests (vitest + Testing Library); Playwright end-to-end test for shared-auto booking.

### Added
- Test suites: server (vitest + in-memory MongoDB, 100+ tests), AI service (pytest). CI on every push: lint, typecheck, tests, secret scan.
- `chatbot/evals/`: 60-query Pune golden set and a runner that measures the current agents (accuracy, LLM/Google calls, latency, cost).
- `docker compose up --build` runs MongoDB, Redis, server, AI service and client with healthchecks.

### Fixed
- **client:** `BookingPage` crashed at runtime because the `Star` icon was used but not imported.
- **client:** production build (`tsc -b`) failed on unused imports and variables in `Landing`, `BookingPage`, `SharedAutoPage`, `VehiclePooling` and `Dock`.
- **server:** `axios` was imported by `routes/poolRides.ts` but missing from `package.json`, so a fresh install crashed on startup.
- **server:** unauthenticated requests to protected routes returned `500`. They now return `401 {"error":"Unauthenticated"}`.
- **server:** `.env` overrode real environment variables (`dotenv` `override: true`), which broke platform-injected `PORT` and secrets.
- **chatbot:** `/route/export` built the PDF filename from raw user input, which allowed path traversal. The filename is now sanitised.
- **chatbot:** the WhatsApp webhook raised `NameError` on malformed payloads.
- **chatbot:** a missing API key crashed import with a cryptic `googlemaps` error. Startup now names the missing variables.

### Added
- `client/src/config.ts`: backend URLs configurable via `VITE_SERVER_URL` and `VITE_CHATBOT_URL` (replaced 10 hardcoded `localhost` URLs).
- `GET /health` on the server, with a MongoDB status check (`200` or `503`).
- Central JSON error handler in the server, and a JSON `502` handler for upstream failures in the AI service.
- Server `build`, `start:prod` and `typecheck` scripts. The compiled build starts in under a second, versus about a minute with ts-node.
- `.env.example` for every service and a root `.gitignore`.
- Documentation: README, `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/DEVELOPMENT.md`, `docs/DEPLOYMENT.md`, `CONTRIBUTING.md`, `SECURITY.md`.

### Removed
- Committed `server/node_modules/` (about 17,400 files), `.env` files, the WhatsApp Web cache and the nodemon restart marker from version control.
