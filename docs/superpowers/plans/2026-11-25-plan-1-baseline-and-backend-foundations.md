# Plan 1: Baseline and backend foundations

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Measure today's AI service (the "before" numbers), then make the server secure and correct: every user-scoped action authenticated and validated, no hardcoded demo data, no double-booking, a dumb-relay socket replaced by server-emitted events, and the whole stack runnable with one command.

**Architecture:** The Express app is split into `createApp(deps)` (testable, dependencies injected: auth, idempotency store, socket emitter) and `index.ts` (wires real Clerk, Redis, Mongo, Socket.IO and listens). Tests run against `createApp` with a fake auth middleware and `mongodb-memory-server`. The AI baseline is a Python eval runner that drives the *current* agents with counting wrappers, so no product code changes to measure it.

**Tech Stack:** Express 5, Mongoose 9, Socket.IO 4, `@clerk/express` (replaces the deprecated `@clerk/clerk-sdk-node`), zod, ioredis, express-rate-limit + rate-limit-redis, pino + pino-http, vitest + supertest + mongodb-memory-server; Python 3.13 + pytest for evals; Docker Compose; GitHub Actions + gitleaks.

**Spec:** `docs/superpowers/specs/2026-11-25-portfolio-grade-safarlink-design.md`

**Plans in this series:** 1 (this) → 2: payments (Razorpay test mode), bot sessions in Redis, client tests + Playwright, remaining raw `fetch` cleanup → 3: AI planner graph + evals + tracing → 4: hosted demo → 5+: features F1–F6.

## Global Constraints

- Keep the stack: React 19/Vite/Tailwind, Express 5 + Mongoose + Socket.IO, FastAPI + LangGraph, MongoDB, Clerk. Redis is the only new infrastructure.
- The user always comes from the verified token (`req.userId`), never from the body, query or URL.
- Bad input → `400 {"error": string, "issues"?: [{path, message}]}`; missing/invalid auth → `401 {"error":"Unauthenticated"}`; not yours → `403 {"error":"Forbidden"}`; conflict → `409`.
- The `/agent` response shape (`client/src/types/chatbotRoute.ts` → `Root`) must not change in this plan.
- Free tiers only. Eval runs that spend Groq/Google quota are run by the owner, not in CI, in this plan.
- UI changes follow `docs/DESIGN.md` (semantic tokens only, sentence case, no emoji).
- **Git:** the owner makes all commits. Each task's last step is "hand off for commit" with a suggested message; the implementer does not run `git commit`.
- New required env vars go into the service's `.env.example` and the README env table in the same task.

## Review Focus

1. **Two riders book the last seat at the same moment** → exactly one succeeds, the other gets `409`, `availableSeats` never goes negative. (Task 6 concurrency test.)
2. **A client retries a booking after a timeout** with the same `Idempotency-Key` → the same response is returned, no second passenger entry, no second WhatsApp message. (Task 7 test.)
3. **A signed-in user tries to act on someone else's resource** (depart another driver's auto, resolve an incident they didn't report, read another user's feedback stats) → `403`, nothing changes. (Tasks 5, 6 tests.)
4. **A socket client emits `auto_seat_update` / `report_incident` / `update_location` directly** → nothing is broadcast; only the server emits after a successful write, and only the ride's driver can push locations. (Task 8 tests.)
5. **Malformed ids and payloads** (`/api/shared-autos/abc/book`, `lat: "north"`, missing fields) → `400` with field issues, never `500`. (Task 4 tests, plus one per router in Tasks 5–6.)

---

### Task 0: Owner actions (not code)

- [ ] **Step 1:** Owner commits the current uncommitted cleanup and redesign as the Phase 0 starting point.
- [ ] **Step 2:** Owner rotates every key that was ever committed (Clerk secret + publishable, Google Maps server + browser keys, Groq, Mongo user password) and updates local `.env` files. Tell the friends who share the repo.

Every later task assumes Step 1 is done, so changes in this plan don't mix into that commit.

### Task 1: Server test harness and `createApp` split

**Files:**
- Create: `server/app.ts`, `server/middleware/auth.ts` (rewrite), `server/test/helpers.ts`, `server/test/health.test.ts`, `server/vitest.config.ts`
- Modify: `server/index.ts`, `server/package.json`, `server/tsconfig.json` (exclude `dist`, `test` from build), all `server/routes/*.ts` (swap `ClerkExpressRequireAuth({})` for `requireUser`)

**Interfaces:**
- Produces:
  - `type AppDeps = { authenticate: RequestHandler; idempotency: IdempotencyStore; emit: Emitter }` (the last two get defaults from Tasks 7 and 8; until then `createApp` accepts a partial and fills no-op defaults)
  - `createApp(deps: Partial<AppDeps> & { authenticate: RequestHandler }): express.Express` in `server/app.ts`
  - `requireUser: RequestHandler` in `middleware/auth.ts`: `401` unless `req.userId` is set
  - `clerkAuthenticate(): RequestHandler`: `clerkMiddleware()` + sets `req.userId = getAuth(req).userId ?? undefined`
  - `declare global { namespace Express { interface Request { userId?: string } } }`
  - Test helpers: `startDb(): Promise<void>`, `stopDb()`, `clearDb()`, `fakeAuth: RequestHandler` (reads `x-test-user` header into `req.userId`), `makeApp(overrides?)`, `as(userId)` → headers object

- [ ] **Step 1:** Add dev deps `vitest supertest @types/supertest mongodb-memory-server`, dep `@clerk/express`; remove `@clerk/clerk-sdk-node`. Scripts: `"test": "vitest run"`.
- [ ] **Step 2: Write the failing tests** in `test/health.test.ts`: `GET /health` → `200 {status:"ok", db:"connected"}` with the memory DB up; `GET /api/users/me` with no `x-test-user` → `401 {"error":"Unauthenticated"}`.
- [ ] **Step 3:** Run `pnpm -C server test`. Expected: FAIL (`createApp` not found).
- [ ] **Step 4:** Move everything except `mongoose.connect` / `server.listen` / Socket.IO construction from `index.ts` into `createApp`. Routers take `requireUser` instead of Clerk's middleware; `createApp` mounts `deps.authenticate` globally before the routers. The central error handler stays in `createApp`.
- [ ] **Step 5:** Run `pnpm -C server test` and `pnpm -C server typecheck`. Expected: PASS, no type errors.
- [ ] **Step 6:** Hand off for commit: `test(server): vitest harness, createApp split, @clerk/express`.

### Task 2: CI skeleton

**Files:**
- Create: `.github/workflows/ci.yml`, `.gitleaks.toml` (allowlist `*.env.example`)

Jobs (Node 22, pnpm 10, Python 3.13): `client` (install, `lint`, `build`), `server` (install, `typecheck`, `test`), `chatbot` (`pip install -r req.txt ruff pytest`, `ruff check chatbot`, `pytest chatbot/tests -q`), `secrets` (gitleaks action on full history, **report-only**: `continue-on-error: true`, because rotated keys still sit in history).

- [ ] **Step 1:** Write the workflow. `ruff` config in `chatbot/pyproject.toml` (`[tool.ruff] line-length = 120`, select `E,F,I`), fix only what blocks the run, or add per-file ignores for legacy files with a `# TODO(plan-3)` note.
- [ ] **Step 2:** Validate locally: `pnpm -C client build`, `pnpm -C server test`, `ruff check chatbot`. Expected: all exit 0.
- [ ] **Step 3:** Hand off for commit: `ci: lint, typecheck, tests and secret scan`.

### Task 3: AI baseline eval (Phase 0 "before" numbers)

**Files:**
- Create: `chatbot/evals/golden.jsonl`, `chatbot/evals/resolve_golden.py`, `chatbot/evals/golden.coords.json` (generated), `chatbot/evals/instrument.py`, `chatbot/evals/run_baseline.py`, `chatbot/tests/test_eval_scoring.py`, `docs/eval/baseline.md` (generated by the owner's run)

**Interfaces:**
- Produces (reused by Plan 3):
  - Golden line schema: `{"id": str, "query": str, "lang": "en"|"hinglish"|"marathi", "category": "simple"|"typo"|"ambiguous"|"time"|"preference"|"offtopic"|"injection", "expected": {"origin": str|null, "destination": str|null, "should_clarify": bool, "in_scope": bool}}`
  - `score_extraction(expected_xy: tuple[float,float], actual_xy: tuple[float,float]|None, threshold_m: float = 300) -> bool`
  - `haversine_m(a: tuple[float,float], b: tuple[float,float]) -> float`
  - `class CallCounter` with `llm_calls`, `prompt_tokens`, `completion_tokens`, `google_calls: dict[str,int]`, `as_dict()`

- [ ] **Step 1: Write the failing tests** in `test_eval_scoring.py`: `haversine_m((18.5308,73.8475),(18.5308,73.8475)) == 0`; Shivajinagar → Swargate ((18.5308,73.8475) → (18.5018,73.8636)) is between 3,000 and 4,000 m; `score_extraction` true at 250 m, false at 350 m, false for `None`.
- [ ] **Step 2:** Run `pytest chatbot/tests/test_eval_scoring.py -q`. Expected: FAIL (import error).
- [ ] **Step 3:** Implement the scoring functions in `run_baseline.py` (or a small `evals/scoring.py`) and make the tests pass.
- [ ] **Step 4:** Write `golden.jsonl` with **60 cases**: 25 simple, 8 typo, 6 ambiguous (e.g. "Shivajinagar" alone, "station"), 6 time ("reach Hinjewadi by 9"), 5 preference ("cheapest", "no walking"), 5 Hinglish, 3 off-topic, 2 prompt injection. Pune places only.
- [ ] **Step 5:** `resolve_golden.py` geocodes each expected origin/destination once (bounds = Pune) into `golden.coords.json`. **Owner runs it** and eyeballs the coordinates.
- [ ] **Step 6:** `instrument.py`: monkeypatch `langchain_groq.ChatGroq._generate` (count calls, sum `token_usage` from `llm_output`) and `googlemaps.Client.directions/geocode/places` (count per method) for the duration of a `with CallCounter() as c:` block.
- [ ] **Step 7:** `run_baseline.py --limit N`: for each case, run route, fare and buddy concurrently exactly as `main.full_analysis` does, timing wall clock; geocode the extracted origin/destination; record extraction pass/fail, calls, tokens, latency. Write `docs/eval/baseline.md`: per-category extraction accuracy, mean/p50/p95 latency, mean LLM calls, Google calls, tokens per query, estimated cost (Google at list price $0.005/Directions and Geocoding call; Groq marked free-tier). Prints a cost estimate and asks for `y` before running more than 5 cases.
- [ ] **Step 8:** Verify with `python -m evals.run_baseline --limit 2` (owner, spends ~40 Google calls). Expected: a 2-row report. Then the owner runs the full 60 (~1,200 Google calls ≈ $6 at list price; normally covered by the free monthly credit).
- [ ] **Step 9:** Hand off for commit: `eval: golden set and baseline runner for the current agents`.

### Task 4: Validation helper

**Files:**
- Create: `server/middleware/validate.ts`, `server/test/validate.test.ts`
- Modify: `server/utils/httpError.ts` (keep `sendError`; add `HttpError` class)

**Interfaces:**
- Produces:
  - `validate({ body?, query?, params? }: { body?: ZodType; query?: ZodType; params?: ZodType }): RequestHandler`; on success replaces `req.body` / stores parsed query in `res.locals.query` (Express 5 `req.query` is a getter) / `res.locals.params`
  - `objectId = z.string().regex(/^[a-f\d]{24}$/i, "Invalid id")`
  - `class HttpError extends Error { constructor(public status: number, message: string) }`; the central error handler honours `err.status`
  - `latLng = { lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }`
  - `indianMobile = z.string().transform(digits).refine(/^[6-9]\d{9}$/)` → normalised 10 digits (mirror of client `toIndianMobile`)

- [ ] **Step 1: Write the failing tests:** a throwaway router using `validate({ params: z.object({ id: objectId }), body: z.object({ lat: latLng.lat }) })`: `POST /x/abc` → `400`, `issues[0].path === "id"`; `{lat:"north"}` → `400`, path `"lat"`; valid → `200`. `indianMobile.parse("+91 98765 43210") === "9876543210"`; `"12345"` throws.
- [ ] **Step 2:** Run, expect FAIL; implement; run, expect PASS.
- [ ] **Step 3:** Hand off for commit: `feat(server): zod validation middleware`.

### Task 5: Authenticate and authorise users, incidents, feedback, pool rides, rides

**Files:**
- Modify: `server/routes/incidents.ts`, `server/routes/feedback.ts`, `server/routes/poolRides.ts`, `server/routes/rides.ts`, `server/routes/users.ts`, `server/models/Incident.ts` (add `geo` 2dsphere point), `server/config/swagger.ts` (bearer scheme)
- Modify client: `client/src/components/IncidentReporter.tsx`, `client/src/components/JourneyFeedbackModal.tsx`, `client/src/pages/FeedbackWall.tsx`, `client/src/pages/LiveTracking.tsx`, `client/src/pages/VehiclePooling.tsx` → use the authed `api` client from `src/api/axios.ts`; stop sending `userId`
- Test: `server/test/incidents.test.ts`, `feedback.test.ts`, `poolRides.test.ts`, `rides.test.ts`

**Endpoint changes (all behind `requireUser` + `validate`):**

| Endpoint | Change |
|---|---|
| `POST /api/incidents` | `reportedBy = req.userId`; body `{lat,lng,type,description?,routeId?,severity?}`; also stores `geo: {type:"Point", coordinates:[lng,lat]}` |
| `GET /api/incidents` | stays public (read-only safety info); adds optional `near=lat,lng&radiusM=` using `$near` on `geo` |
| `POST /api/incidents/:id/confirm` | adds `req.userId`; the reporter can't confirm their own (`409`); severity escalates to `high` only at **≥ 2** confirmations (was: any one) |
| `DELETE /api/incidents/:id` | only the reporter (`403` otherwise) |
| `POST /api/feedback/journey` | `userId = req.userId` (body `userId` ignored by schema) |
| `GET /api/feedback/stats/:userId`, `/history/:userId` | replaced by `GET /api/feedback/stats/me`, `/history/me`. `FeedbackWall`'s public wall moves to `GET /api/feedback/wall` (latest 20, **without** `userId`, adds `isOwn` computed server-side) |
| `POST /api/feedback/use-coupon` | uses `req.userId`; atomic `findOneAndUpdate` on `{userId, "availableCoupons.code": code, "availableCoupons.used": false}` |
| `POST /api/pool-rides/:id/book` | `requireUser`; rider = `req.userId`; host can't book own ride (`409`); atomic update (same pattern as Task 6); body `{userName, userPhone}` validated with `indianMobile` |
| `GET /api/pool-rides` | `womenOnly=true` no longer rewrites to "Scooter". It filters on a new `PoolRide.womenOnly: boolean` set by the host. |
| `POST /api/rides`, `POST /api/pool-rides` | `validate` bodies (seats 1–6, fare ≥ 0, departure within 24 h for pools) |

- [ ] **Step 1: Write the failing tests**, one file per router, including: unauthenticated → `401` on every mutating route; `DELETE /api/incidents/:id` by another user → `403` and the incident stays active; confirm by reporter → `409`; one confirmation keeps severity, two → `high`; `GET /feedback/stats/me` returns only the caller's data; `/feedback/wall` items have no `userId` key; using the same coupon twice in parallel → exactly one `200`.
- [ ] **Step 2:** Run, expect FAIL. Implement router by router; run after each.
- [ ] **Step 3:** Update the client callers. `pnpm -C client build` passes.
- [ ] **Step 4:** Update `docs/API.md` for changed endpoints.
- [ ] **Step 5:** Hand off for commit: `fix(server): authenticate and authorise incidents, feedback, pools and rides`.

### Task 6: Shared autos: one model, no Ramesh, atomic seats, seed script

**Files:**
- Delete: `server/routes/sharedAutos.ts` (v1), `server/models/RideRequest.ts`
- Rewrite: `server/routes/sharedAutoV2.ts` → `server/routes/sharedAutos.ts`, mounted at `/api/shared-autos` (keep `/api/shared-autos/v2` as an alias for one release, then delete)
- Modify: `server/models/SharedAuto.ts` (remove Ramesh defaults: `vehicleNumber`, `rating`, `farePerSeat`, `estimatedMinutes`, `distanceKm` become required with no defaults; `rating` optional), `client/src/pages/SharedAutoPage.tsx` (remove reset button and `fetch`s → `api`), `client/src/pages/DriverDashboard.tsx` (driver creates and departs an auto)
- Create: `server/scripts/seed.ts` (+ `"seed": "ts-node scripts/seed.ts"`), `server/services/sharedAutoService.ts`, `server/test/sharedAutos.test.ts`

**Interfaces:**
- Produces (`services/sharedAutoService.ts`):
  - `bookSeat(autoId: string, rider: {userId: string; userName: string}): Promise<ISharedAuto>`: one `findOneAndUpdate` with filter `{_id, status:"waiting", availableSeats:{$gt:0}, "passengers.userId":{$ne: userId}, driverId:{$ne: userId}}`, update `{$inc:{availableSeats:-1}, $push:{passengers:…}}`, then a second conditional update flips `status` to `full` when `availableSeats === 0`. On `null`, re-read to choose `404` / `409 "No seats available"` / `409 "Already booked"` / `409 "You drive this auto"` (as `HttpError`).
  - `cancelSeat(autoId, userId)`: mirror; `409` once departed.
  - `createAuto(driverId, input)`, `departAuto(autoId, driverId)` (`403` if not the driver).
- Routes: `GET /available?from=&to=` (public), `GET /:id`, `POST /` (driver), `POST /:id/book`, `POST /:id/cancel`, `POST /:id/depart`. Every mutation calls `deps.emit("auto:"+id, "auto_seats_changed" | "auto_has_departed", payload)` (Task 8 wires the real emitter; until then a no-op).
- Seed (`pnpm -C server seed`, refuses to run when `NODE_ENV=production` unless `--force`): 3 demo drivers, 6 shared autos on real Pune pairs (Bibwewadi→Swargate, Kothrud Depot→Vanaz Metro, Hinjewadi Ph 1→Wakad Chowk, …), 4 pool rides departing within 24 h, 5 incidents with coordinates; all demo docs carry `demo: true` so the seed is idempotent (it deletes `{demo:true}` first). Driver phones are clearly fake (`900000000x`).

- [ ] **Step 1: Write the failing tests:** **20 parallel `bookSeat` calls on a 3-seat auto → exactly 3 succeed, 17 get `409`, final `availableSeats === 0`, `status === "full"`, 3 unique passengers**; same user twice → second `409`; driver books own → `409`; cancel after depart → `409`; depart by non-driver → `403`; `GET /available` on an empty DB returns `[]` (no auto-created Ramesh).
- [ ] **Step 2:** Run, expect FAIL. Implement service, routes, model change. Run, expect PASS.
- [ ] **Step 3:** Run `grep -ri ramesh server client/src` → no hits. Run the seed against local Mongo twice → same counts both times.
- [ ] **Step 4:** Update client pages; `pnpm -C client build` passes. Update `docs/API.md`, README (remove the `reset-ramesh` checklist line).
- [ ] **Step 5:** Hand off for commit: `refactor(shared-autos): single model, atomic seat booking, seed data replaces hardcoded driver`.

### Task 7: Redis, idempotency keys, rate limits

**Files:**
- Create: `server/infra/redis.ts`, `server/middleware/idempotency.ts`, `server/middleware/rateLimit.ts`, `server/test/idempotency.test.ts`
- Modify: `server/app.ts`, `server/index.ts`, `server/.env.example` (`REDIS_URL`), shared-auto and pool-ride booking routes, client booking callers (send `Idempotency-Key: crypto.randomUUID()` generated once per user click and reused on retry)

**Interfaces:**
- Produces:
  - `interface IdempotencyStore { get(key: string): Promise<StoredResponse|null>; begin(key: string, ttlS: number): Promise<boolean>; complete(key: string, res: StoredResponse, ttlS: number): Promise<void> }`; `type StoredResponse = { status: number; body: unknown }`
  - `RedisIdempotencyStore(redis)` and `MemoryIdempotencyStore()` (tests)
  - `idempotent(store, { ttlS = 86400 })`: the key is scoped as `idem:${req.userId}:${header}`. Missing header → `400` on routes that use it. A key that is in progress → `409 "Request in progress"`. A completed key → replay the stored status + body.
  - `rateLimits(redis?)`: global 300 req/min per IP; `POST` booking routes 20/min per user; falls back to memory store when `redis` is undefined (tests).

- [ ] **Step 1: Write the failing tests:** same key twice sequentially → identical body, one passenger, the notify spy called once (pool ride); same key in parallel → one `200` and one `409`; different users with the same key don't collide; missing header → `400`.
- [ ] **Step 2:** Run, expect FAIL; implement; expect PASS.
- [ ] **Step 3:** Hand off for commit: `feat(server): Redis-backed idempotency keys and rate limits`.

### Task 8: Socket.IO: authenticated, server-emitted events

**Files:**
- Rewrite: `server/socket/index.ts`
- Create: `server/socket/emitter.ts`, `server/test/socket.test.ts`
- Modify: `server/index.ts`, `server/routes/incidents.ts` (emit after create/confirm/delete), `client/src/context/SocketContext.tsx` (pass `auth: { token: await getToken() }`; drop `reportIncident` emit), `client/src/pages/LiveTracking.tsx`, `client/src/components/MapComponent.tsx`, `client/src/pages/SharedAutoPage.tsx` (no more client emits of seat/incident events)

**Interfaces:**
- Produces:
  - `type Emitter = (room: string, event: string, payload: unknown) => void`; `socketEmitter(io): Emitter`; `noopEmitter`
  - `setupSocket(io, { verify: (token: string) => Promise<string|null> })`: the handshake middleware rejects unauthenticated sockets (`connect_error` "Unauthenticated"); sets `socket.data.userId`. Prod `verify` uses `verifyToken` from `@clerk/express`.
  - Client → server events kept: `join_ride`, `join_route_watch`/`leave_route_watch`, `join_auto_room`/`leave_auto_room`, `update_location`.
  - `update_location {rideId, lat, lng}` is rebroadcast as `location_update` **only if** `socket.data.userId` is the driver/host of that ride (`Ride.driverId`, `PoolRide.hostId` or `SharedAuto.driverId`), checked once per ride per socket and cached on the socket. Otherwise it's silently dropped, with a warn log.
  - Removed client-emitted events: `report_incident`, `confirm_incident`, `resolve_incident`, `auto_seat_update`, `auto_departed`. Server emits `incident_alert` / `incident_confirmed` / `incident_resolved` to `route:<routeId>`, and `auto_seats_changed` / `auto_has_departed` to `auto:<id>`, from the REST handlers.

- [ ] **Step 1: Write the failing tests** (real Socket.IO server on an ephemeral port, `socket.io-client`, fake `verify` mapping token → user): no token → `connect_error`; a client emitting `auto_seat_update` → a watcher in the room receives nothing within 300 ms; `POST /api/shared-autos/:id/book` → the watcher receives `auto_seats_changed` with the new seat count; `update_location` from a non-driver → nothing; from the driver → `location_update`.
- [ ] **Step 2:** Run, expect FAIL; implement; expect PASS.
- [ ] **Step 3:** Client updated; `pnpm -C client build` passes. Update the socket tables in `README.md`, `docs/API.md`, `docs/ARCHITECTURE.md`.
- [ ] **Step 4:** Hand off for commit: `feat(realtime): authenticated sockets, events emitted by the server only`.

### Task 9: Logging, readiness, CORS allow-list, remove fake safety score

**Files:**
- Create: `server/infra/logger.ts`, `server/test/ops.test.ts`
- Modify: `server/app.ts`, `server/index.ts`, `server/utils/routeCalculations.ts` (delete `getSafetyScoreForRoute`), `server/routes/routes.ts` (`safetyScore: number | null` = incident count within 300 m of the route's polyline points over the last 90 min mapped to a score, **or `null` when there is no incident data**), the client components that render `safetyScore` (show `—` for `null`), `server/.env.example` (`CORS_ORIGINS`, `LOG_LEVEL`)

**Interfaces:**
- Produces: `logger` (pino); `pino-http` with `genReqId` = incoming `x-request-id` or `crypto.randomUUID()`, echoed back as the `x-request-id` response header; the server passes `x-request-id` on calls to the WhatsApp bot. `GET /ready` → `200` only when Mongo **and** Redis are up, else `503` with which one is down. CORS: comma-separated `CORS_ORIGINS` (default `http://localhost:5173`) for both Express and Socket.IO.

- [ ] **Step 1: Write the failing tests:** the response carries `x-request-id`, and an incoming one is echoed back; `/ready` returns `503 {redis:"down"}` with a failing Redis stub; a request from a disallowed `Origin` gets no `access-control-allow-origin` header; `routes` safety score is `null` with no incidents and lower with three nearby incidents than with none.
- [ ] **Step 2:** Run, expect FAIL; implement; expect PASS. Replace the remaining `console.*` calls in `server/` with `logger`.
- [ ] **Step 3:** Hand off for commit: `feat(server): structured logs, readiness, CORS allow-list; safety score from real incidents`.

### Task 10: Lock down the AI service and the notify endpoint

**Files:**
- Modify: `chatbot/main.py` (delete `GET /config`; CORS from `CORS_ORIGINS`), `chatbot/frontend/index.html` (stop calling `/config`; read the Maps key from a `<meta>` or drop the map), `chatbot/.env.example`, `Whatsapp bot/index.js` (`NOTIFY_TOKEN` **required** at startup), `Whatsapp bot/.env.example`, `server/.env.example`, `client/src/api/chatbotApi.ts` and `client/src/hooks/useWeather.ts` (send the Clerk token)
- Create: `chatbot/auth.py`, `chatbot/tests/test_auth.py`

**Interfaces:**
- Produces: FastAPI dependency `current_caller(request) -> Caller` where `Caller = {kind: "user", user_id: str} | {kind: "service", name: str}`. It accepts `Authorization: Bearer <Clerk JWT>` (verified against Clerk's JWKS from `CLERK_JWKS_URL`, cached) **or** `X-Service-Token == SERVICE_TOKEN` (used by the WhatsApp bot). Applied to every route except `/health` and the Meta webhook (`/whatsapp` keeps its own verify token). Missing/invalid → `401`.
- Per-caller limit: 30 requests/min and 200/day per `user_id` (in-memory for now; Redis in Plan 3).

- [ ] **Step 1: Write the failing tests** (FastAPI `TestClient`, JWKS verification monkeypatched): no auth → `401` on `/agent`; valid service token → passes auth (agent call stubbed); `/config` → `404`; `/health` → `200` with no auth; 31st call in a minute → `429`.
- [ ] **Step 2:** Run `pytest chatbot/tests -q`, expect FAIL; implement; expect PASS.
- [ ] **Step 3:** The bot sends `X-Service-Token`; the bot refuses to start without `NOTIFY_TOKEN` and `SERVICE_TOKEN`. Client calls send the bearer token.
- [ ] **Step 4:** Hand off for commit: `fix(security): authenticate AI service calls, remove Maps key endpoint, require notify token`.

### Task 11: Docker Compose one-command stack

**Files:**
- Create: `docker-compose.yml`, `server/Dockerfile`, `chatbot/Dockerfile`, `client/Dockerfile` (build → nginx), `.dockerignore` per service, `Makefile` (or `justfile`: `up`, `down`, `seed`, `test`, `eval`)
- Modify: `README.md` (Getting started leads with `docker compose up`), `docs/DEVELOPMENT.md`

Services: `mongo:7` (volume), `redis:7-alpine`, `server` (built, `start:prod`, depends on mongo + redis healthchecks), `chatbot`, `client` (build args `VITE_*`). The WhatsApp bot stays outside Compose (needs a phone + Chrome). Healthchecks use `/ready` and `/health`.

- [ ] **Step 1:** Write the files. `docker compose up --build` from a clean clone with filled `.env` files → `curl localhost:5000/ready` = `200`, `curl localhost:8000/health` = `200`, client served on `:5173`.
- [ ] **Step 2:** `make seed` runs the seed inside the server container.
- [ ] **Step 3:** Hand off for commit: `build: docker compose stack with healthchecks`.

---

## Self-review notes
- Spec Phase 0 → Tasks 0, 2, 3. Spec Phase 1 rows → auth (5, 6, 10), atomic booking (6), idempotency (7), Ramesh/seed (6), fake safety score (9), sockets (8), validation (4), CORS/notify/AI auth/`/config` (9, 10), rate limits (7, 10), structured logs (9), tests (every task). **Deferred to Plan 2:** Razorpay test-mode payments, WhatsApp bot sessions in Redis, client vitest + Playwright, generated TS types (moves to Plan 3 with the new API).
