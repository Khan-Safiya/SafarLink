# Plan 2: Sandbox payments, bot sessions, client tests

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish Phase 1. The pool-ride advance is paid through Razorpay **test mode** (no real money) with a proper seat hold → pay → confirm flow, signed webhooks and refunds. The WhatsApp bot keeps conversations in Redis. The client gets its first automated tests plus one end-to-end booking test.

**Architecture:**
- **Payments:** an injectable `PaymentGateway` (real Razorpay REST client, fake in tests) plus a `Payment` model with explicit states. Booking a pool seat **holds** it for 10 minutes and creates a Razorpay order. The seat is **confirmed** only after a verified payment, from either the checkout callback or the webhook, whichever arrives first; both paths are idempotent. Expired holds release their seat. A payment that arrives after its hold expired is refunded automatically.
- **Bot sessions:** the bot's per-user session state moves behind a small store interface: Redis when `REDIS_URL` is set, in-memory otherwise.
- **Client tests:** vitest + Testing Library + jsdom, with the API modules mocked.
- **End-to-end test:** Playwright with Clerk's testing tokens. It runs only when E2E credentials are present.

**Tech Stack:** Express 5, Mongoose, zod, Razorpay Orders/Refunds REST API (basic auth, no SDK), Razorpay Checkout.js; Node `node:test` + ioredis for the bot; vitest, @testing-library/react, jsdom; Playwright + @clerk/testing.

**Spec:** `docs/superpowers/specs/2026-11-25-portfolio-grade-safarlink-design.md` (Phase 1 rows: "Payments mocked", "WhatsApp bot state in memory", "No tests", "Many raw fetch calls").

## Global Constraints

- Real money never moves. Test-mode keys only (`rzp_test_…`). The server refuses to start payments with a live key (`rzp_live_…`) unless `PAYMENTS_ALLOW_LIVE=true`.
- Amounts are integers in **paise** end to end; the advance is `Math.round(farePerSeat * 100 * 0.10)`.
- Signatures are compared in constant time (`crypto.timingSafeEqual`).
  - Checkout: `HMAC_SHA256(order_id + "|" + payment_id, RAZORPAY_KEY_SECRET)`.
  - Webhook: `HMAC_SHA256(rawBody, RAZORPAY_WEBHOOK_SECRET)` from the `X-Razorpay-Signature` header.
- Users come from `req.userId` only (Plan 1 rule). Errors follow the Plan 1 format.
- The owner makes all commits. Each task ends with "hand off for commit".
- New env vars go in `.env.example` and the README env table in the same task.

## Review Focus

1. **The checkout callback and the webhook both confirm the same payment at the same moment** → the payment ends `paid` once, the rider is `confirmed` once, and WhatsApp messages are sent once. (Task 2 test.)
2. **The payment is captured after the 10-minute hold expired and the seat went to someone else** → no double-booking: the payment is refunded and recorded `refunded`, and the rider is told. (Task 2 test.)
3. **A forged webhook or a tampered checkout signature** → `400`, nothing changes. (Task 2 tests.)
4. **A rider cancels a confirmed booking** → the seat comes back, the advance is refunded exactly once (even on retry), and cancelling after departure is refused. (Task 3 test.)
5. **The bot restarts mid-conversation** → the user's next "PAY" still finds their selected route. (Task 4 test, against the Redis store.)

---

### Task 1: Payment model and Razorpay gateway

**Files:**
- Create: `server/models/Payment.ts`, `server/services/paymentGateway.ts`, `server/test/paymentGateway.test.ts`
- Modify: `server/.env.example` (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `PAYMENTS_ALLOW_LIVE`), README server env table

**Interfaces (produced):**
- `Payment` model:
  - `userId`, `purpose: 'pool_advance'`, `refId` (pool ride id), `amountPaise`, `currency: 'INR'`;
  - `status: 'created' | 'paid' | 'failed' | 'expired' | 'refunded'`;
  - `gatewayOrderId` (unique), `gatewayPaymentId?`, `refundId?`;
  - `events: [{ type, at, detail }]` (audit log), timestamps.
- `interface PaymentGateway`:
  - `keyId: string`
  - `createOrder({ amountPaise, receipt, notes }): Promise<{ id: string }>`
  - `refund(paymentId: string, amountPaise: number): Promise<{ id: string }>`
  - `verifyCheckoutSignature(orderId, paymentId, signature): boolean`
  - `verifyWebhookSignature(rawBody: Buffer, signature: string): boolean`
- `razorpayGateway({ keyId, keySecret, webhookSecret, allowLive })`: uses `fetch` to `https://api.razorpay.com/v1/orders` and `/payments/:id/refund` with basic auth. Throws at construction on a `rzp_live_` key unless `allowLive`.
- `fakeGateway()` (tests): records calls, deterministic ids, signs with a fixed secret, and exports `signCheckout` / `signWebhook` helpers for tests.
- `AppDeps.payments?: PaymentGateway`. With no gateway configured, payment routes return `503 {"error":"Payments are not configured"}`.

- [ ] **Step 1:** Write failing tests:
  - a correct checkout signature verifies, and a tampered one (one character changed) does not;
  - a correct webhook signature verifies over the raw bytes, and changing one body byte fails;
  - a live key throws unless allowed;
  - `createOrder` sends paise, `INR`, `receipt` and basic auth (`fetch` stubbed).
- [ ] **Step 2:** Run, expect FAIL. Implement. Run, expect PASS.
- [ ] **Step 3:** Hand off for commit: `feat(payments): Payment model and Razorpay test-mode gateway`.

### Task 2: Hold → pay → confirm for pool rides

**Files:**
- Modify: `server/models/PoolRide.ts`
  - each rider gets `status: 'held' | 'confirmed'`, `holdExpiresAt?` and `paymentId?`;
  - `advancePaid` becomes `advancePaise`.
- Modify: `server/routes/poolRides.ts`, `server/app.ts`.
- Create: `server/services/poolBooking.ts`, `server/routes/payments.ts`, `server/test/payments.test.ts`.

**Behaviour:**

`POST /api/pool-rides/:id/book` (idempotent, as before):
- Atomically takes a seat as `held` (`holdExpiresAt = now + 10 min`).
- Creates a Razorpay order and a `Payment(created)`.
- Returns `201 { ride, holdExpiresAt, checkout: { keyId, orderId, amountPaise, currency } }`.
- Sends **no** WhatsApp messages yet.

`POST /api/payments/verify` (`requireUser`, body `{ orderId, paymentId, signature }`):
- A bad signature returns `400`.
- Otherwise calls `confirmPayment` and returns `200 { payment, ride }`.

`POST /api/payments/webhook`:
- Takes the raw body, mounted **before** `express.json`, with no Clerk auth.
- A bad signature returns `400`.
- `payment.captured` → `confirmPayment`.
- `payment.failed` → `failPayment`, which releases the held seat.
- Unknown events → `200 { ignored: true }`.

`confirmPayment(orderId, paymentId)` (shared by both paths):
1. `Payment` moves `created → paid` with one conditional `findOneAndUpdate`. If it was already `paid`, return the current state with no side effects.
2. The rider moves `held → confirmed` with one conditional update on the rider's array entry.
3. On success, send both WhatsApp messages, as Plan 1 did on booking. Demo rides still never send.
4. If the hold is gone (it expired and the seat was released), refund the full amount: `Payment` becomes `refunded`, and the rider is told by WhatsApp that the seat was lost and the money is on its way back.

`releaseExpiredHolds(now)`:
- For each expired held rider: conditionally pull them and `$inc availableSeats +1` (status back to `active`), and mark their `Payment` `expired`.
- Runs at the start of `book` and `GET /api/pool-rides`, and every 60 s from `index.ts` (not in tests).

`GET /api/payments/mine` lists the caller's payments, newest first.

**Interfaces (produced):** `holdSeat`, `confirmPayment`, `failPayment`, `releaseExpiredHolds`, `cancelBooking` (Task 3) in `services/poolBooking.ts`. Each throws `HttpError` and takes `{ gateway, notify }`.

- [ ] **Step 1:** Write failing tests (fake gateway, fake notifier, injected clock):
  - book → `201` with a checkout order, seat `held`, no notifications;
  - verify with a valid signature → `confirmed`, `paid`, two notifications;
  - verify with a tampered signature → `400`, still `held`;
  - **verify and webhook in parallel for the same payment → one `paid`, one `confirmed`, two notifications total**;
  - the webhook replayed 3 times → no change after the first;
  - a forged webhook → `400`;
  - `payment.failed` → seat released, payment `failed`;
  - a hold past 10 min → `releaseExpiredHolds` frees the seat and expires the payment;
  - **a payment captured after its hold was released → refund called once, payment `refunded`, rider not added, seats unchanged**;
  - the ride full of held seats → the next booking gets `409`;
  - all Plan 1 pool tests updated to the new response shape still pass.
- [ ] **Step 2:** Run, expect FAIL. Implement. Run the whole server suite, expect PASS.
- [ ] **Step 3:** Update `docs/API.md` (pool booking, payments section, `Payment` model) and `docs/ARCHITECTURE.md` (a payment flow sequence diagram).
- [ ] **Step 4:** Hand off for commit: `feat(payments): seat hold, verified payment confirmation, webhook, late-payment refund`.

### Task 3: Cancel a pool booking with refund

**Files:**
- Modify: `server/services/poolBooking.ts`, `server/routes/poolRides.ts`.
- Test: `server/test/payments.test.ts`.

`POST /api/pool-rides/:id/cancel` (`requireUser`, idempotent):
- **Held rider:** release the seat, payment `expired`.
- **Confirmed rider before departure:** pull the rider, seat `+1`, refund the advance through the gateway, payment `refunded`, then notify the rider and the host.
- **After departure:** `409`.
- **Not booked:** `404`.
- Refunds happen once: the payment moves `paid → refunded` conditionally before the gateway is called. If the gateway fails, it rolls back to `paid` and the request returns `502`, so a retry can refund.

- [ ] **Step 1:** Write failing tests:
  - cancelling a confirmed booking refunds once, even when the same request is sent twice in parallel;
  - cancelling a held booking issues no refund;
  - after departure → `409`;
  - a gateway refund failure → `502`, payment still `paid`, and a retry succeeds.
- [ ] **Step 2:** Run, expect FAIL. Implement. Expect PASS.
- [ ] **Step 3:** Hand off for commit: `feat(payments): cancel pool booking with exactly-once refund`.

### Task 4: WhatsApp bot sessions in Redis (independent; parallel)

**Files:**
- Create: `Whatsapp bot/sessions.js`, `Whatsapp bot/test/sessions.test.js`.
- Modify: `Whatsapp bot/index.js` (all `userSessions[...]` reads and writes go through the store; the handler awaits them), `Whatsapp bot/package.json` (`ioredis`; `"test": "node --test"`), `Whatsapp bot/.env.example` (`REDIS_URL`), README bot env table.

**Interfaces:**
- `createSessionStore({ redis?, ttlS = 1800 })` returns `{ get(userId): Promise<Session>, set(userId, session): Promise<void>, clear(userId) }`.
- Keys look like `wa:session:<userId>`; `get` of a missing key returns `{ phase: 'idle' }`.
- Memory store when there's no `redis`.

- [ ] **Step 1:** Write failing tests with `node:test`:
  - memory store: set/get round trip; a missing key returns `idle`; entries expire after the TTL (injected clock);
  - **a second store built on the same Redis (simulating a restart) reads the first store's session**. This test runs only when `REDIS_TEST_URL` is set.
- [ ] **Step 2:** Run, expect FAIL. Implement and wire into `index.js` (`node --check index.js` passes). Expect PASS. Run the Redis test against `docker compose up -d redis`.
- [ ] **Step 3:** Add a `whatsapp-bot` CI job (install, `node --check index.js`, `node --test`, plus a redis service).
- [ ] **Step 4:** Hand off for commit: `feat(bot): conversation state in Redis survives restarts`.

### Task 5: Client payment UI and the last raw fetches

**Files:**
- Create: `client/src/lib/razorpay.ts` (loads `https://checkout.razorpay.com/v1/checkout.js` once and opens checkout as a promise).
- Modify:
  - `client/src/pages/VehiclePooling.tsx`: all calls through `api`, and booking = book → open checkout → `POST /payments/verify`. Dismissing checkout calls `/cancel` to release the hold. Toast copy: "Seat confirmed. You paid ₹X (test mode)…";
  - `client/src/pages/LiveTracking.tsx`: incidents via `api`;
  - `client/index.html`: if a CSP exists, allow `checkout.razorpay.com`.

**Interfaces:** `openRazorpayCheckout({ keyId, orderId, amountPaise, name, description, prefill }): Promise<{ razorpay_payment_id; razorpay_order_id; razorpay_signature } | 'dismissed'>`.

- [ ] **Step 1:** Implement. Verify with `node_modules/.bin/tsc -b && node_modules/.bin/vite build` in `client/`.
- [ ] **Step 2:** `grep -rn "fetch(" client/src` → only `lib/razorpay.ts` script loading, if anything.
- [ ] **Step 3:** Hand off for commit: `feat(client): Razorpay test checkout for pool seats; all server calls via api client`.

### Task 6: Client test harness and tests

**Files:**
- Create: `client/vitest.config.ts` (jsdom, `src/test/setup.ts`), `client/src/test/setup.ts` (jest-dom matchers, `crypto.randomUUID` polyfill if missing), and `client/src/**/__tests__/*.test.tsx` as listed below.
- Modify: `client/package.json` (`vitest`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `jsdom`; `"test": "vitest run"`), CI client job (`pnpm test`).

**Tests** (mock `@clerk/clerk-react`, `../api/axios`, `../context/SocketContext` with `vi.mock`):
- `KPIMetricsGrid`: `safetyScore=null` renders "—"; `85` renders "85/100".
- `SharedAutoPage`:
  - **a failed booking retried uses the same `Idempotency-Key`**;
  - a successful booking clears it, so the next booking gets a new key;
  - a `409 "Already booked"` shows "You already have a seat";
  - there is no "Reset demo auto" button.
- `DriverAutoPanel`: with no auto it shows the form; submitting posts the parsed numbers and shows the auto; "Depart now" posts depart and returns to the form; an API error shows the server's message.
- `VehiclePooling` (after Task 5): book → checkout → verify shows the confirmed toast; a dismissed checkout calls cancel; a verify failure shows an error.

- [ ] **Step 1:** Write the tests and watch them fail where behaviour is missing. For tests of existing behaviour, prove each one can fail by temporarily breaking the code it covers, then restore it.
- [ ] **Step 2:** `pnpm -C client test` (or `node_modules/.bin/vitest run` in `client/`) → all pass.
- [ ] **Step 3:** Hand off for commit: `test(client): vitest + Testing Library for booking, driver and safety UI`.

### Task 7: Playwright end-to-end smoke test (shared-auto booking)

**Files:**
- Create: `e2e/package.json`, `e2e/playwright.config.ts`, `e2e/tests/shared-auto-booking.spec.ts`, `e2e/global-setup.ts` (`@clerk/testing` `clerkSetup()`), `e2e/README.md`.
- Modify: CI (an `e2e` job that runs only when the `E2E_CLERK_USER_USERNAME` secret exists).

Flow:
1. Start from `docker compose up` + `make seed`.
2. Sign in as the test user with `@clerk/testing` (`setupClerkTestingToken`).
3. Open `/shared-auto`, search Bibwewadi → Swargate, book a seat.
4. Assert the toast, then assert the seat count dropped. Use a second browser context to assert the live seat update arrived.
5. Cancel the seat, so the test leaves data as it found it.

- [ ] **Step 1:** Write the test and config. `npx playwright test --list` shows the test. The spec skips with a clear message when `E2E_CLERK_USER_USERNAME`/`E2E_CLERK_USER_PASSWORD`/`CLERK_SECRET_KEY` are unset.
- [ ] **Step 2:** The owner runs it once locally with a Clerk dev test user (instructions in `e2e/README.md`).
- [ ] **Step 3:** Hand off for commit: `test(e2e): Playwright smoke test for shared-auto booking`.

## Parallelism

- Task 4 (bot) is independent: run it in parallel from the start.
- Task 6's harness and its non-pool tests can start in parallel with Tasks 1–3; its `VehiclePooling` tests wait for Task 5.
- Task 7 waits for Task 5.
- Tasks 1 → 2 → 3 → 5 are sequential (same files).
