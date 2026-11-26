# Plan 4: hosted demo and showcase — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make SafarLink deployable as a public demo (Vercel + Render + Atlas + Upstash) that a reviewer can try in one click without draining the owner's quotas, and package the story (runbook, ADRs, README, portfolio case study).

**Architecture:** A one-click **guest login**: the server mints a fresh Clerk user per visitor (`publicMetadata.guest = true`) and returns a Clerk sign-in ticket; the client signs in with `strategy: "ticket"`. Each guest is a real, separate user, so all existing ownership checks and per-user limits apply unchanged. The AI service reads a `guest` claim from the session JWT and applies a tighter per-guest limit plus a global daily guest budget (the Groq/Google cost cap). Guests older than 24 h are deleted by an hourly sweep. Deployment is config + a runbook; account setup stays with the owner.

**Tech Stack:** Express 5 + `@clerk/express` (backend `signInTokens`, `users`), express-rate-limit (+ Redis store), FastAPI + PyJWT, React 19 + `@clerk/clerk-react` `useSignIn`, Render blueprint, Vercel.

**Spec:** `docs/superpowers/specs/2026-11-25-portfolio-grade-safarlink-design.md` §5 Phase 4.

## Global Constraints

- Hosting: client on **Vercel**; server and AI service on **Render** (Docker); **MongoDB Atlas M0**; **Upstash Redis** (`rediss://` URL).
- WhatsApp in the hosted demo: **Meta Cloud API test number** (`chatbot/bot.py` webhook); whatsapp-web.js stays local only.
- Demo login is off unless `DEMO_MODE=true` (server) and `VITE_DEMO_MODE=true` (client). Off → the endpoint answers **404** and the button is not rendered.
- The user always comes from `req.userId` (server) / the verified JWT (AI service), never from body/query.
- Keys and `.env` files are never printed or committed. The owner makes all commits.
- Client UI follows `docs/DESIGN.md` (semantic colour tokens, no gradients/emoji/glow, `<Screen>`/`<PageHeader>` conventions).
- Existing quality gates stay green: server vitest + typecheck, client vitest + build (`tsc -b` strict unused), `ruff check chatbot` + `pytest chatbot/tests`, bot `node --test`.

## Review Focus

1. **Owner forgets the Clerk session-token claim** → guests would get normal user limits. The AI service must log one warning at startup when `DEMO_MODE=true` is set there, and the runbook's checklist must include a verification step (Task 2, Task 4).
2. **Clerk rejects `createUser`** (username disabled / email required in the instance) → the endpoint must answer **503** `{error:"Demo login is unavailable right now"}`, not 500, and the button shows that message (Task 1, Task 3).
3. **Many guests from one IP / bot hammering the endpoint** → 5 guest accounts per IP per hour, then 429 (Task 1).
4. **Global guest budget exhausted** → the AI service answers **429** `{"detail": "The demo's daily AI budget is used up. Try again tomorrow or run it locally."}`; the client already shows 429 detail text (Task 2).
5. **Cleanup sweep fails mid-way** (Clerk API error on one user) → it logs and continues with the rest; one failure never stops the server's sweep loop (Task 1).

---

### Task 1: Server — guest accounts endpoint and cleanup sweep

**Files:**
- Create: `server/services/guestAccounts.ts`, `server/routes/demo.ts`, `server/test/fakeGuests.ts`, `server/test/demo.test.ts`
- Modify: `server/app.ts` (new dep + mount), `server/middleware/rateLimit.ts` (guest limiter), `server/index.ts` (wire Clerk impl + hourly sweep), `server/.env.example` (`DEMO_MODE`)

**Interfaces:**
- Produces:
  ```ts
  // services/guestAccounts.ts
  export interface GuestAccounts {
    /** Creates a Clerk user: username `guest_<8 hex>`, firstName "Guest", publicMetadata { guest: true }. */
    create(): Promise<{ userId: string }>;
    /** A one-time Clerk sign-in ticket for that user, valid 300 s. */
    signInTicket(userId: string): Promise<string>;
    /** Deletes guest users created before `cutoff`; returns how many were deleted. Continues past per-user errors. */
    deleteCreatedBefore(cutoff: Date): Promise<number>;
  }
  export function clerkGuestAccounts(): GuestAccounts;     // uses clerkClient from @clerk/express
  export function guestAccountsFromEnv(): GuestAccounts | null; // DEMO_MODE === 'true' ? clerkGuestAccounts() : null
  ```
  `AppDeps.guests?: GuestAccounts | null` (undefined → `guestAccountsFromEnv()`, null → demo off).
  HTTP: `POST /api/demo/guest` (no auth) → `201 { ticket: string }`; `404 {error:"Not found"}` when demo off; `503 {error:"Demo login is unavailable right now"}` when Clerk fails; `429` after 5 per IP per hour.
- `deleteCreatedBefore` also deletes the Mongo `User` documents whose `clerkId` matches the deleted ids (check `models/User.ts` for the field name).

- [ ] **Step 1: Write failing tests in `server/test/demo.test.ts`** (build the app with `makeApp`, passing `guests: fakeGuests()`; `fakeGuests` records calls and can be told to throw):
  - `returns 404 when demo mode is off` (guests: null)
  - `creates a guest and returns a sign-in ticket` → 201, body `{ ticket: 'ticket-for-<id>' }`, `create` called once
  - `does not require authentication` (no `as(user)`)
  - `answers 503 when Clerk fails` (fake `create` throws) → body `{ error: 'Demo login is unavailable right now' }`
  - `limits each IP to 5 guest accounts per hour` → 6th request 429
  - `sweep deletes guests older than 24h and keeps going after an error` — unit test of an exported `sweepGuests(guests, now, log)` in `services/guestAccounts.ts` calling `deleteCreatedBefore(now - 24h)`; a throwing fake is logged, not rethrown.
- [ ] **Step 2: Run `pnpm -C server test -- demo`**; expect failures (module not found).
- [ ] **Step 3: Implement** `services/guestAccounts.ts` (Clerk: `clerkClient.users.createUser({ username, firstName: 'Guest', publicMetadata: { guest: true }, skipPasswordRequirement: true })`, `clerkClient.signInTokens.createSignInToken({ userId, expiresInSeconds: 300 })`, `deleteCreatedBefore` pages `users.getUserList({ usernameQuery: 'guest_', limit: 100, orderBy: 'created_at' })` filtering `publicMetadata.guest === true && createdAt < cutoff`), `routes/demo.ts`, a `guest` limiter in `rateLimits()` (`windowMs: 3_600_000, limit: 5`, key = IP, Redis prefix `rl:guest:`), mount `app.post('/api/demo/guest', limits.global, limits.guest, ...)` before `app.use('/api', deps.authenticate)`. In `index.ts`, run `sweepGuests` hourly when guests are on (pattern: the existing per-minute sweep).
- [ ] **Step 4: Run `pnpm -C server test` and `pnpm -C server typecheck`**; all pass.
- [ ] **Step 5: Add an `/api/demo/guest` row to `docs/API.md`** (request, responses above).

### Task 2: AI service — guest claim, guest limits and daily guest budget

**Files:**
- Modify: `chatbot/auth.py`, `chatbot/main.py` (startup warning), `chatbot/.env.example`
- Test: `chatbot/tests/test_auth.py` (extend; check the existing file name with `ls chatbot/tests`)

**Interfaces:**
- `verify_session_token(token) -> tuple[str, bool]` (user id, is_guest). Guest when the claim `guest` is `True` or the string `"true"`. Update all callers/tests.
- `UserCaller(user_id: str, guest: bool = False)`.
- Limits: `guest_limiter = RateLimiter(per_minute=5, per_day=int(os.getenv("GUEST_DAILY_LIMIT", "20")))`, `guest_budget = RateLimiter(per_minute=60, per_day=int(os.getenv("GUEST_DAILY_BUDGET", "150")))` keyed `"guests"`. In `current_caller`, guests go through `guest_limiter` (429 `"Too many requests"`) then `guest_budget` (429 with the Review Focus #4 text).
- `main.py`: when `DEMO_MODE=true`, log once at startup: `"DEMO_MODE is on: guests are limited only if the Clerk session token carries the 'guest' claim (docs/DEPLOYMENT.md)."`

- [ ] **Step 1: Failing tests:** `test_guest_claim_true_marks_caller_as_guest`, `test_guest_claim_string_true_counts`, `test_missing_guest_claim_is_a_normal_user`, `test_guest_is_limited_to_daily_guest_limit` (limit 20 → 21st is 429), `test_global_guest_budget_returns_budget_message` (monkeypatch a small budget; second guest blocked with the exact detail), `test_normal_users_do_not_spend_the_guest_budget`. Use the existing JWT test helpers (RSA key + monkeypatched JWKS client) in the auth tests.
- [ ] **Step 2: Run `cd chatbot && .venv/Scripts/python -m pytest tests -q -k guest`**; expect failures.
- [ ] **Step 3: Implement** as above. Document `GUEST_DAILY_LIMIT`, `GUEST_DAILY_BUDGET`, `DEMO_MODE` in `chatbot/.env.example`.
- [ ] **Step 4: Run the full chatbot suite + `ruff check .`**; all pass. Regenerate `openapi.json` only if it changed (`python -m scripts.dump_openapi`) and then `pnpm -C client gen:types`.

### Task 3: Client — "Try the demo" button and guest banner

**Files:**
- Create: `client/src/components/DemoLoginButton.tsx`, `client/src/api/demo.ts`, `client/src/components/__tests__/DemoLoginButton.test.tsx` (follow the existing test folder convention)
- Modify: `client/src/pages/Landing.tsx`, `client/src/pages/AuthPage.tsx`, `client/src/config.ts` (`DEMO_MODE`), one signed-in layout spot for the banner (pick where `AppAssistantChat` is mounted in `App.tsx`), `client/.env.example`

**Interfaces:**
- Consumes: `POST {SERVER_URL}/api/demo/guest` → `{ ticket }` (Task 1). Plain `fetch` (no token: the visitor isn't signed in), not the authed axios instance.
- `export const DEMO_MODE: boolean = import.meta.env.VITE_DEMO_MODE === "true";`
- `export async function requestGuestTicket(): Promise<string>` — throws `Error(body.error ?? "Demo login failed")` on non-2xx.
- `DemoLoginButton`: uses `useSignIn()`; on click → `requestGuestTicket()` → `signIn.create({ strategy: "ticket", ticket })` → `setActive({ session: res.createdSessionId })` → `navigate("/dashboard")`. Disabled + "Signing you in…" while pending; shows the error text below on failure. Renders nothing when `!DEMO_MODE`.
- Banner: when `user.publicMetadata.guest === true`, a one-line notice "Demo account: your data is deleted after 24 hours." using existing semantic tokens.

- [ ] **Step 1: Failing tests:** renders nothing when demo mode is off; happy path calls `signIn.create` with `{strategy:"ticket", ticket:"t1"}` then `setActive` and navigates to `/dashboard`; shows the server's 503 message on failure. Mock `@clerk/clerk-react` and `fetch`; toggle `DEMO_MODE` via `vi.mock("../../config")` (match existing test patterns in `src/**/__tests__`).
- [ ] **Step 2: Run `pnpm -C client test`**; expect failures.
- [ ] **Step 3: Implement**; place the button next to the existing primary call-to-action on Landing and under the Clerk form on AuthPage.
- [ ] **Step 4: Run client tests and the build** (`cd client && node_modules/.bin/tsc -b && node_modules/.bin/vite build`); both pass.

### Task 4: Deployment config and runbook

**Files:**
- Create: `render.yaml` (repo root), `client/vercel.json`
- Modify: `chatbot/Dockerfile` (listen on `${PORT:-8000}`, healthcheck too), `server/Dockerfile` only if it doesn't honour `PORT` (check `index.ts`), `docs/DEPLOYMENT.md` (rewrite)

**Interfaces:**
- `render.yaml`: two `type: web`, `runtime: docker` services, `safarlink-server` (`rootDir: server`, `healthCheckPath: /ready`) and `safarlink-ai` (`rootDir: chatbot`, `healthCheckPath: /health`), `plan: free`, region `singapore`; every secret as `sync: false`; non-secrets with values (`DEMO_MODE: "true"`, `NODE_ENV: production`). Env names must match the `.env.example` files exactly.
- `client/vercel.json`: SPA rewrite to `/index.html`; `buildCommand` `pnpm build`; `outputDirectory` `dist`.

- [ ] **Step 1: Write `render.yaml` and `vercel.json`**; validate: `python -c "import yaml,sys; yaml.safe_load(open('render.yaml'))"` and `node -e "JSON.parse(require('fs').readFileSync('client/vercel.json','utf8'))"`.
- [ ] **Step 2: Cross-check env names**: a short script listing keys in `render.yaml` that are not in `server/.env.example` / `chatbot/.env.example`; expect none.
- [ ] **Step 3: Fix `chatbot/Dockerfile` PORT**; if Docker is available run `docker build chatbot` (skip and say so if not).
- [ ] **Step 4: Rewrite `docs/DEPLOYMENT.md`** as the owner's runbook, in order: Atlas (M0, user, network) → Upstash (Redis URL) → Clerk (enable **username**, email not required; session token customisation `{"guest": "{{user.public_metadata.guest}}"}`; production domain) → Render blueprint (env table per service) → seed Atlas (`MONGO_URI=… pnpm -C server seed`) → Vercel (root `client`, build-time env incl. `VITE_DEMO_MODE`) → CORS/authorized parties update → Meta Cloud API test number (webhook `https://<ai>/whatsapp`, verify token, app secret, up to 5 recipients) → Razorpay test keys + webhook → **verification checklist** (both `/ready`/`/health`, guest button signs in, `GET /metrics`, a guest's 21st AI call is 429, a decoded guest session token shows `"guest": true`). Drop the stale hardening checklist items that are already done (CORS, AI auth, notify secret); keep free-tier notes (Render free sleeps after 15 min idle → first request ~30–60 s).

### Task 5: ADRs and README showcase

**Files:**
- Create: `docs/adr/README.md` (index), `docs/adr/0001-one-planner-graph-instead-of-three-agents.md`, `0002-deterministic-ranking.md`, `0003-numbers-guard-on-explanations.md`, `0004-cassette-based-evals.md`, `0005-atomic-conditional-updates-for-booking.md`, `0006-guest-accounts-for-the-public-demo.md`
- Modify: `README.md` (a "Live demo" section near the top with a placeholder link + "Try the demo" one-liner, an "Engineering decisions" section linking the ADRs; placeholders marked `<!-- owner: … -->` for the video and trace screenshot)

Each ADR: Status (Accepted, 2026-11-26), Context, Decision, Consequences (including what got worse), Alternatives considered — under one page, facts from the code and `docs/eval/`. Note on 0004: the spec mentions a "Redis checkpointer" ADR, but the planner has no checkpointer (one-shot runs, clarify ends the turn); don't write that ADR — mention it as a non-decision in the index.

- [ ] **Step 1: Write the ADRs and index** from the code (read `chatbot/planner/`, `server/services/poolBooking.ts`, `server/services/sharedAutoService.ts`, `chatbot/evals/cassette.py`, `docs/eval/compare.md`).
- [ ] **Step 2: Update README**; check every relative link resolves (`grep -o '](docs/[^)]*)' README.md` → each path exists).

### Task 6: Portfolio case study refresh (other repo)

**Files:** `C:\Users\nonst\Personal-projects\Yashas-portfolio\tools\case-studies\safarlink.json` (or the existing SafarLink slug), then `python tools/build_case_studies.py <slug>`.

- [ ] **Step 1:** Update the JSON (never the HTML): Problem/Deep dive around the planner graph, Metrics from `docs/eval/compare.md`, Testing (suite counts, eval + cassettes in CI), Architecture text, Links (demo link placeholder). No git writes in that repo.
- [ ] **Step 2:** Rebuild and report the manual steps the builder prints.
