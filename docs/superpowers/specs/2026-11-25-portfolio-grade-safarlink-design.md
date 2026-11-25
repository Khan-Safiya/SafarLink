# SafarLink → portfolio-grade: design

Date: 2026-11-25 · Status: draft, awaiting owner review

## 1. Intent

SafarLink started as a hackathon project: a Pune mobility app spread across four services (`client/`, `server/`, `chatbot/`, `Whatsapp bot/`, see the root `CLAUDE.md`). Most of it is mocked, hardcoded or unauthenticated. The owner wants to turn it into a **portfolio project for AI / LLM engineer job interviews**, with solid backend engineering underneath.

The audience is interviewers and recruiters. The project succeeds when:

1. a reviewer can open a **live hosted demo** with a guest login and use it without setting up any keys;
2. the repo shows **evidence**, not claims: tests, CI, an eval suite with published scores, traces, and decision notes (ADRs);
3. the owner can tell **3–4 measured stories** in an interview, e.g. "I cut LLM calls per query from 3 to 1 and p50 latency from X s to Y s while extraction accuracy went from A% to B%".

The core story is a transformation: "I inherited a three-agent hackathon prototype, measured it, and rebuilt it into a traced, evaluated, guarded agent." So the **baseline has to be measured before anything changes** (Phase 0).

## 2. Goals, non-goals, anti-goals

**Goals**
- Every user-scoped action is authenticated and authorised, and every input is validated.
- No hardcoded demo data in the code. Demo data comes from a seed script.
- The AI service is one LangGraph workflow that reads the query once, can be traced step by step, is cached, and is scored by an eval suite in CI.
- 3–4 AI features that set the project apart, each with a metric.
- One-command local run (Docker Compose) and a hosted demo on free tiers.

**Non-goals**
- Real money movement. Payments use a provider sandbox (Razorpay test mode).
- Real operator integrations (ONDC, PMPML, Pune Metro ticketing).
- A native mobile app, or multi-city at scale. The code becomes city-agnostic where cheap (weather from trip origin), but data and evals stay Pune-only.
- Kubernetes, microservice splitting, or anything a reviewer would see as over-engineering.

**Anti-goals** (failure even if it "works")
- Features with no metric or test behind them, i.e. flashy demos with nothing to point to.
- The LLM doing arithmetic or ranking. Numbers stay deterministic; the LLM parses and explains.
- A live demo that breaks, burns through the quota, or shows another user's data.
- Building new features on endpoints that still trust a `userId` from the request body.

## 3. Constraints

- Keep the stack: React 19/Vite/Tailwind, Express 5 + Mongoose + Socket.IO, FastAPI + LangGraph, MongoDB, Clerk. Add Redis (cache, rate limits, sessions, LangGraph checkpointer).
- Free tiers only for hosting and LLM (Groq, Atlas M0, Upstash Redis, Vercel, Render/Fly). Google Maps spend must be capped by caching, plus budget alerts.
- The current `/agent` response shape (`client/src/types/chatbotRoute.ts` → `Root`) must keep working until the client moves to v2.
- Secrets that were committed before must be rotated (Clerk, Google, Groq, Mongo).
- UI work follows `docs/DESIGN.md`.

## 4. Approaches considered

| # | Approach | Trade-off | Decision |
|---|---|---|---|
| 1 | Fix in place, add features inside the current agent files | Lowest risk, but keeps three agents that each read the query separately (~3 LLM + ~9 Directions calls per query, no shared state); hard to trace or evaluate | Rejected |
| 2 | Fix server/client foundations; **rebuild the AI service as one LangGraph trip planner** with evals and tracing | More work; gives the strongest AI-engineering story, and new features plug in as graph nodes | **Chosen by owner** |
| 3 | Option 2 plus a typed monorepo (shared contracts, one workspace) | Cleanest, but much of the effort goes into setup interviewers rarely look at | Rejected; only the useful part (types generated from the AI service's OpenAPI) is folded into 2 |
| — | Full rewrite on a new stack | Most cost, and it erases the transformation story | Dropped |

## 5. Design

Five phases. Phases 0–2 are required; Phase 3 is a menu in priority order; Phase 4 packages everything for reviewers.

### Phase 0: baseline and safety net
- Rotate all previously committed keys. Add `gitleaks` to CI.
- Write the first **golden query set** (see 5.3) and run it against the *current* `/agent`. Record extraction accuracy, LLM calls, Google calls, tokens, p50/p95 latency and cost per query in `docs/eval/baseline.md`. This is the "before" number for every later story.
- CI skeleton (GitHub Actions): client build + lint, server typecheck + tests, Python lint (ruff) + type check (mypy or pyright, builder's call) + tests.

### Phase 1: backend foundations (server, client, bot)

| Problem today | Fix |
|---|---|
| Shared-autos v2, incidents, feedback and pool booking read `userId` from the body | Clerk auth on every user-scoped route; the user always comes from `req.auth.userId`. Ownership checks (only the host can depart or cancel their ride, etc.) |
| Seat booking is read-modify-write (`findById` → push → `save`), so two riders can take the last seat | Atomic conditional update (`findOneAndUpdate({_id, availableSeats: {$gt: 0}, 'passengers.userId': {$ne: uid}}, {$inc, $push})`) plus a concurrency test that fires N parallel bookings |
| Retried booking requests can double-book or double-notify | `Idempotency-Key` header on booking/payment endpoints, stored in Redis |
| "Ramesh" demo driver hardcoded and re-created on every `GET /available`; `/reset-ramesh` endpoint | Delete both. `scripts/seed.ts` creates drivers, autos, pools and incidents; real driver flow in `DriverDashboard` creates autos |
| Fake safety score (hash of polyline) | Remove it. Phase 2 replaces it with incident density from real `Incident` records near the route (or shows "—") |
| Socket.IO: no auth, clients broadcast to any room | Socket middleware verifies the Clerk token; clients only *join* rooms; the **server** emits after a successful REST write (booking, incident, location from the assigned driver only) |
| Bad input → 500 | zod schemas per route → 400 with field errors; schemas also generate the Swagger docs |
| CORS `*`, open `/notify`, AI service open, `GET /config` leaks the Maps key | CORS allow-list; mandatory `NOTIFY_TOKEN`; AI service verifies Clerk JWTs for user calls and a service token for bot→AI calls; delete `/config` |
| No limits | Per-user and per-IP rate limits (Redis) on server and AI service; daily per-user LLM budget |
| Payments mocked | Razorpay test-mode order → webhook (signature-verified) → booking confirmed. A `Payment` model with states (`created → paid → refunded`); the flow is idempotent |
| WhatsApp bot state in memory | Session state in Redis with TTL |
| Logs are `console.log` | pino structured logs with request IDs passed server → AI service → bot; `/health` and `/ready` per service |
| No tests | Server: vitest + supertest + mongodb-memory-server. Client: vitest + Testing Library for key flows, plus one Playwright smoke test of booking. Python: pytest |
| Hand-written client types for AI responses | Generate TS types from the FastAPI OpenAPI schema (`openapi-typescript`) in CI; the build fails on drift |
| Many raw `fetch` calls in pages | All server calls go through `src/api/` clients |

### Phase 2: the AI service rebuild

**One graph** (`chatbot/planner/`), replacing the separate `route.py` / `fare.py` / `buddy.py` pipelines:

```
parse ─► resolve_places ─► fetch_candidates ─► enrich ─► rank ─► explain ─► guard ─► respond
  │            │ (ambiguous)                                                   │
  │            └──► clarify (asks the user, ends turn)                          └─► fallback: return ranked data without the explanation
  └──► (off-topic / general places question) ─► places_agent (existing ReAct + tools)
```

- **parse**: one structured LLM call → `TripRequest {origin, destination, depart_at?, arrive_by?, preferences {optimise: cost|time|comfort|balanced, max_walk_m?, avoid_modes[], women_safety: bool}, language}`. Replaces three separate location extractions.
- **resolve_places**: Places/Geocoding, biased to the city bounds. Low-confidence or multiple matches → `clarify` node ("Which Shivajinagar: Pune or Mumbai?"). This is a real agent behaviour with a test case.
- **fetch_candidates**: async, parallel Directions per mode. Redis cache keyed by (normalised origin, destination, mode, 15-minute time bucket). Recorded responses (VCR-style cassettes) for tests and evals.
- **enrich**: fare model (`fare_model.py`, deterministic and calibratable, see feature F4), CO₂, weather **at the origin coordinates**, incident density along the route (fetched from the server's incidents API).
- **rank**: deterministic weighted scoring from preferences plus the user's profile (F3). Each option carries a `reasons[]` list of machine-readable facts.
- **explain**: an LLM writes a short recommendation using only the `reasons[]` and numbers it was given.
- **guard**: checks every number and place name in the explanation against the ranked data; on a mismatch it retries once, then falls back to a template. This is where the "no hallucinated fares" claim gets proven.
- **API**: `POST /v2/plan` streams graph progress (server-sent events) so the UI shows "Understanding your trip → Finding routes → Ranking…". The old `/agent` stays as an adapter over the new graph until the client switches, then is removed.
- **App assistant**: replace the giant system prompt with retrieval over `docs/` + an FAQ file, answering with citations. Its refusal behaviour is covered by the eval set.

#### 5.3 Evaluation (the centrepiece)
- `chatbot/evals/golden.jsonl`: ~80–120 Pune queries: English, Hinglish and Marathi-in-Latin-script, typos, ambiguous places, time constraints, preference phrasing, off-topic and prompt-injection attempts.
- Each case has labels per stage: expected origin/destination (scored by geocoded distance ≤ 300 m), expected preferences, expected clarify-or-not, expected ranking winner under a rule oracle, and explanation faithfulness (the `guard` check plus an LLM-judge rubric on a sample).
- `make eval` prints a per-stage scorecard and writes `docs/eval/latest.md`. CI runs it on PRs that touch `chatbot/` using cassettes for Google (no Maps spend); LLM calls are live and small, and PRs fail if a score drops by more than a set threshold.
- Model comparison: the same suite runs against 2–3 Groq models, giving a measured cost/latency/quality table for the README.

#### 5.4 Observability
- Langfuse (self-hostable, free) tracing for every graph run: node timings, tokens, cost, cache hit/miss.
- A small `/metrics` endpoint (Prometheus format) on each service; a Grafana board in Docker Compose for local use, plus screenshots in the README.

### Phase 3: differentiating features (priority order)

Each feature lists the metric that makes it interview material.

| # | Feature | What it is | Metric / evidence |
|---|---|---|---|
| F1 | **Conversational multi-turn planning** | "make it cheaper", "leave at 6 instead", "no autos": follow-ups edit the stored `TripRequest` and re-run only the affected nodes. LangGraph checkpointer in Redis, one thread shared across web and WhatsApp | Multi-turn eval cases (follow-up applied correctly %); latency of a re-plan vs a fresh plan |
| F2 | **Hinglish / Marathi + WhatsApp voice notes** | Voice note → Groq Whisper → same graph; replies in the user's language | Eval split per language; word error rate on a small recorded set |
| F3 | **Personal commute profile** | Learns preferences from bookings and feedback (e.g. prefers metro, walks ≤ 800 m) → ranking weights. Explanations cite it ("Metro first because you usually avoid long walks"). User can view and reset it | Offline replay: how often the option the user actually booked is ranked first, with vs without the profile |
| F4 | **Fare and ETA calibration from feedback** | `JourneyFeedback` already stores estimated vs actual fare and time. A nightly job fits per-mode correction factors; the fare model uses them | Fare/ETA error (MAPE) before vs after on a held-out set (seeded with synthetic data for the demo, labelled as such) |
| F5 | **Proactive disruption alerts** | For saved commutes, a scheduled job checks weather and new incidents before departure and sends a WhatsApp heads-up with a re-planned option | Job runs are traced; alerts carry the evidence that triggered them |
| F6 | **Safety-aware routing (women-safety mode)** | Ranks by incident density, time of day and walk exposure, using the real incident data from Phase 1 | Eval cases where the safety ranking must differ from the cost ranking |

Recommended core: **F1, F2, F3, F4**. F5 and F6 if time allows.

### Phase 4: showcase
- Hosted demo: client on Vercel; server and AI service on Render or Fly; Atlas M0; Upstash Redis. **Guest demo login** (pre-seeded user), with per-guest rate and budget limits.
- WhatsApp in the hosted demo: whatsapp-web.js needs a linked personal phone and breaks WhatsApp's terms, so the hosted demo uses the **Meta Cloud API test number** (the webhook in `bot.py` already exists); whatsapp-web.js stays for local use only. Interviewers see WhatsApp in the demo video. *(Confirmed by owner.)*
- README rewrite around the story: architecture diagram, before/after metrics table, eval scorecard, trace screenshot, 2-minute demo video.
- `docs/adr/`: one short ADR per major decision (single graph vs agents, deterministic ranking, guard design, cassette-based evals, Redis checkpointer, atomic booking).
- A case-study page for the owner's portfolio site (built through the portfolio's own case-study pipeline).

## 6. Left to the builder
Library choices within the stack (zod vs alternatives, mypy vs pyright, Langfuse vs LangSmith if Langfuse self-hosting is a problem), folder layout inside `chatbot/planner/`, exact eval thresholds, cache TTLs, the seed data contents, and the order of fixes within Phase 1 (auth and atomic booking first).

### Calls made by the designer (owner to check)
- **Hosted demo goes up straight after Phase 2**, before the Phase 3 features. A live link early de-risks deployment and lets each new feature ship to it.
- **Leaked keys are rotated, not scrubbed from history.** The repo is shared with friends, and rewriting history (`git filter-repo`) would break their clones. Rotated keys make the old ones worthless anyway.
- **Shared-autos v1 (`/api/shared-autos`, `RideRequest`) merges into v2.** One shared-auto model and router; `Ride` stays for driver-offered rides.
- **Groq stays the only LLM provider** (free tier). The model comparison runs across Groq-hosted models.
- **Synthetic data is labelled as such** wherever a metric depends on it (F3 replay, F4 calibration).

## 7. Owner decisions (2026-11-25)
- **Timeline:** no deadline. Full scope: Phases 0–4, all four core features (F1–F4), then F5 and F6.
- **Repo:** shared with friends; the owner has full freedom to change anything, including heavy rewrites. Friends need a heads-up when keys rotate and when `.env.example` files gain new variables.
- **Git workflow:** the owner handles commits and pushes. The current uncommitted cleanup and redesign is committed by the owner as the Phase 0 starting point before the baseline is measured.
- **WhatsApp in the hosted demo:** Meta Cloud API test number (up to 5 registered recipients), so interviewers see it in the demo video. whatsapp-web.js stays for local use.
