# SafarLink: agent notes

AI-assisted last-mile mobility app for Pune (metro, PMPML bus, shared auto, car pool), started as a hackathon project (Feb–Mar 2026). Full docs live in `docs/`; this file is the short version plus the things the docs don't say.

| Read this | For |
|---|---|
| `README.md` | features, setup, env vars, endpoint tables |
| `docs/ARCHITECTURE.md` | service map, flows, data model, **known-limitations table** |
| `docs/API.md` | every endpoint, socket event and Mongo schema |
| `docs/DESIGN.md` | **UI rules for the client** (semantic colour tokens only, no gradients/emoji/glow, type scale, `<Screen>` + `<PageHeader>`) |
| `docs/DEVELOPMENT.md` | conventions, "how to add an endpoint/agent/page", quality checks |

## Four services, no shared code

| Folder | Stack | Port | Entry |
|---|---|---|---|
| `client/` | React 19 + Vite 7 + Tailwind 4 + Clerk + Google Maps | 5173 | `src/App.tsx`, URLs from `src/config.ts` |
| `server/` | Express 5 + Mongoose 9 + Socket.IO 4 (TypeScript, pnpm) | 5000 | `index.ts`, routers in `routes/`, sockets in `socket/index.ts` |
| `chatbot/` | FastAPI + LangChain/LangGraph + Groq (Python 3.13) | 8000 | `main.py`, agents in `agents/` |
| `Whatsapp bot/` | Node CommonJS, whatsapp-web.js + PDFKit | 3001 | `index.js` (folder name has a space: quote it) |

Call graph: client → server (REST with Clerk bearer token + Socket.IO) and client → chatbot (REST, no auth). WhatsApp bot → chatbot `/agent`, `/book`, `/route/export`. Server → WhatsApp bot `POST /notify` (pool-ride confirmations). Only the server touches MongoDB.

## How the AI service actually works

- **Trip planner** (`chatbot/planner/`): one LangGraph graph: parse (1 LLM call → `TripRequest`) → resolve_places (Places text search biased to Pune, bounding-box filtered; ambiguous or unknown → clarify question) → fetch_candidates (Directions per mode with **coordinates**, in parallel, cached; routes labelled by the vehicle they really use) → enrich (fares, CO₂, weather at origin) → rank (deterministic) → explain (1 LLM call + numbers guard, 1 retry, else template). Off-topic/injection → refuse (no Google calls); places questions → Maps-tools ReAct agent.
- `planner/ports.py` defines the interfaces; `planner/runtime.py` the real Google/Groq/weather/cache; tests use `tests/planner_tests/fakes.py`. `/v2/plan` returns the planner's own shape; `/agent`, `/route`, `/fare`, `/buddy` use `planner/adapters.py` + `planner/legacy_models.py` and keep their exact old shapes (plus an optional `planner` key). Consumers show `buddy.answer` when `buddy.type != "route"` (clarify / refusal).
- One LLM factory: `agents/llm.py` (`get_llm(temperature, reasoning_effort)`, `structured`). Model from `GROQ_MODEL`, default `openai/gpt-oss-120b`; the planner uses `reasoning_effort="low"` (`PLANNER_REASONING_EFFORT`). Structured output **must** use `method="json_schema"` (tool-calling mode fails on gpt-oss). Groq's free tier has a daily token limit: big eval runs can hit it.
- The original route/fare/buddy agents live only in `chatbot/evals/legacy_agents/` (for the baseline). The owner's Google key has Directions + Places, **not Geocoding** (`evals/locate.py` falls back to Places).
- Booking (`booking_agent.py`) is fully mocked (random PNR). `bot.py` is the Meta Cloud API webhook (HMAC-signed, planner-backed via `reply_for`).
- `main.py` fails fast if `GROQ_API_KEY` or `GOOGLE_MAPS_API_KEY` is missing; every unhandled exception becomes a `502 {"detail": "Upstream service error: <Type>"}`.
- Auth (`chatbot/auth.py`): every route except `/health`, `/` and the `/whatsapp` webhook needs a Clerk JWT (verified via `CLERK_JWKS_URL`) or `X-Service-Token` (the WhatsApp bot). Rate limits: users 30/min + 200/day, service callers 600/min + 20k/day (in memory).
- **Streaming + types:** `POST /v2/plan/stream` sends SSE `progress` per node, then one `result` (PlanResponse + `legacy` /agent body) or one `error`; the web planner (`AiRoutePlanner.tsx` via `client/src/api/planStream.ts`) uses it. Client API types are generated: `chatbot/openapi.json` (`python -m scripts.dump_openapi`) → `pnpm -C client gen:types` → `client/src/types/generated/chatbot.ts`; CI fails on drift.
- **App assistant** (`chatbot/assistant/`): BM25 over `docs/ARCHITECTURE.md` + `assistant/faq.md`, answers must cite `[n]`, invalid citations stripped, off-topic gets a fixed refusal. Docker mounts `./docs:/docs:ro` for it.
- **Observability:** `GET /metrics` (Prometheus, planner runs/node latency/LLM+Google calls/errors); optional Langfuse via `LANGFUSE_*` (prompts redacted unless `LANGFUSE_CAPTURE_INPUT=true`); `docker compose --profile observability up` adds Prometheus + Grafana (localhost only).
- Evals (`chatbot/evals/`, `docs/eval/README.md`): 60-query golden set; `run_baseline` (legacy agents) and `run_planner` score extraction, end-to-end resolution, clarify, scope, latency, calls and cost; `compare` builds the before/after table. They spend real quota; the owner has authorised eval runs.

## Server specifics

- `app.ts` exports `createApp(deps)`; `index.ts` wires real deps (Clerk, Redis, Socket.IO emitter, WhatsApp notifier). Deps: `authenticate`, `notify`, `emit`, `idempotency`, `redis`, `corsOrigins`. Tests build the app with fakes (`test/helpers.ts`: `makeApp`, `as(user)`, in-memory MongoDB).
- Auth: `@clerk/express`. `authenticate` sets `req.userId`; `requireUser` returns 401. **The user always comes from `req.userId`, never from body/query/path.** Ownership checks return 403.
- Validation: zod via `middleware/validate.ts` → 400 `{error:"Invalid request", issues:[{path,message}]}`. Parsed query/params live in `res.locals`. Services throw `HttpError(status, msg)`; routers call `sendError`.
- Concurrency: seat booking (shared autos, pool rides), coupon redemption and feedback stats use single conditional `findOneAndUpdate`s. Booking routes require an `Idempotency-Key` header (Redis store; in-memory without `REDIS_URL`). Writes under `/api/shared-autos` and `/api/pool-rides` are rate-limited 20/min/user; whole API 300/min/IP.
- Shared autos: one router at `/api/shared-autos` (alias `/v2` for one release); one open auto per driver; `GET /mine` for the driver panel. Demo data only from `pnpm -C server seed` (`demo: true`, idempotent). No hardcoded drivers.
- Socket.IO: handshake must carry a Clerk token (`auth.token`). Clients only join/leave rooms and send `update_location` (relayed only if they drive that ride). REST handlers emit `auto_seats_changed`, `auto_has_departed`, `incident_alert`, `incident_confirmed`, `incident_resolved` via the injected `Emitter`.
- Safety score (`services/safety.ts`): 100 − 15 × reported incidents within 300 m of the route; `null` (UI shows "—") when the area has no reports.
- Ops: pino logs with `x-request-id` (passed on to the WhatsApp bot), `GET /health` (Mongo) and `GET /ready` (Mongo + Redis; Docker healthcheck), CORS from `CORS_ORIGINS`.
- Pool booking = hold → pay → confirm (`services/poolBooking.ts`, Razorpay **test mode** via `services/paymentGateway.ts`, no SDK). A seat is `held` for 10 min with a Razorpay order; the checkout callback (`/api/payments/verify`) or the signed webhook (`/api/payments/webhook`, mounted before `express.json`) confirms it. `Payment` statuses: created → paid → refunding → refunded (or expired). A per-minute sweep in `index.ts` releases expired holds and retries stuck refunds. Late payments are refunded, never double-booked. WhatsApp messages go out on confirmation only, never for `demo` rides. Tests use `test/fakeGateway.ts`.
- Feedback rewards: milestones in `models/UserFeedbackStats.ts` mint `SAFARLINK<n>-XXXX` coupons with 3-month expiry, at most once per milestone.

## Client specifics

- All pages except `/`, `/sign-in`, `/sign-up` are wrapped in Clerk `<SignedIn>`. `AppAssistantChat` floats on every signed-in page.
- Theming: `ThemeContext` (light/dark) + `VibeSync` in `hooks/useWomenOnly.ts` sets `html[data-vibe]` to `women` (pink) or `driver` (yellow) from localStorage; `?theme=&vibe=` previews. Colours are CSS vars in `src/index.css`.
- Server calls go through `src/api/axios.ts` (Clerk token; falls back to `window.Clerk` before `SyncUser` mounts). `VehiclePooling` and `LiveTracking` still have some raw `fetch` calls (Plan 2). AI calls go through `chatbotAxios` in `src/api/chatbotApi.ts` (also sends the token); response types in `src/types/` mirror the pydantic models by hand.
- `SyncUser` mounts on every signed-in page; `DriverDashboard` has a `DriverAutoPanel` to start, watch and depart a shared auto.
- `client/.taste-skill/` holds screenshot/report output from the design-taste redesign pass (before/after/v3 light/dark/women). Not app code.

## Repo state (as of 2026-11-25)

- Remote: `github.com/yashas-salian/SafarLink`, shared with friends. Commit as **Yashas Salian <yashassalian69@gmail.com>** (set repo-locally; the laptop's global git identity is a work account). The owner makes all commits.
- Portfolio goal and plans: spec `docs/superpowers/specs/2026-11-25-portfolio-grade-safarlink-design.md`; Plan 1 (foundations) and Plan 2 (payments, bot sessions, client + e2e tests) in `docs/superpowers/plans/`, both done on branch `plan-1-foundations` (progress ledgers in `.superpowers/sdd/…/progress.md`, git-ignored). Plan 3a (one LangGraph trip planner in `chatbot/planner/`, adapters for the legacy endpoints, before/after eval) is done too. Plan 3b (streaming, generated types, grounded assistant, observability, cassettes + CI eval + model comparison) is done too. Next: Phase 4 (hosted demo) and Phase 3 features F1–F6 from the spec.
- **Assume keys in old git history are leaked**; they must be rotated (owner).
- Local `.env` files exist in service folders; don't print or commit them.
- Quality gates (all in CI, `.github/workflows/ci.yml`; `make test` runs the four suites): server vitest + typecheck, client vitest + build, WhatsApp bot `node --test`, `ruff check chatbot` + `pytest chatbot/tests`. `e2e/` (Playwright, npm) runs only with Clerk test-user secrets. Client lint has 28 pre-existing errors (report-only in CI).
- WhatsApp bot conversation state is in Redis (`Whatsapp bot/sessions.js`, memory fallback without `REDIS_URL`).
- One command: `docker compose up --build` (mongo, redis, server, chatbot, client). `make seed` loads demo data.

## Gotchas

- Shell is Windows; quote `"Whatsapp bot"`.
- pnpm 10 blocks install scripts: `pnpm approve-builds` in `client/` if esbuild/Clerk complain. A local pnpm 11 may fail `pnpm -C client build` on `client/pnpm-workspace.yaml` placeholders; run `node_modules/.bin/tsc -b && node_modules/.bin/vite build` inside `client/`.
- Server tests download MongoDB 7.0.14 once (pinned in `server/package.json` → `config.mongodbMemoryServer`). `REDIS_TEST_URL=redis://127.0.0.1:6379` enables the real-Redis tests.
- Client build runs `tsc -b` with strict unused checks, so an unused import fails the build.
- The WhatsApp bot needs a local Chrome/Edge and a linked phone (QR); session in `.wwebjs_auth/`, user state in memory (lost on restart).
