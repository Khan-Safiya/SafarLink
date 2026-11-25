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

- LLM is used only for **location extraction** (`route.py`, `fare.py`) and **intent classification** (`buddy.py`) plus the help bot (`app_assistant.py`) and buddy's general Q&A (LangGraph ReAct over `agents/tools.py`). Routes, fares and rankings are deterministic over Google Directions.
- One LLM factory: `agents/llm.py` (`get_llm`, `structured`). Model from `GROQ_MODEL`, default `openai/gpt-oss-120b`. Structured output **must** use `method="json_schema"` — tool-calling mode fails on gpt-oss.
- Modes are hard-coded as bus / subway / driving (`_TRANSIT_MODES`). Fallback fare table in `fare.py`: bus 10+0.8/km, metro 10+1.5/km, auto 15+8.3/km. Best value = lowest ₹/min.
- `/agent` runs route + fare + buddy in a thread pool, so **one query = 3+ separate LLM extractions and ~9 Directions calls**. Expensive; worth knowing before load-testing.
- Weather is Open-Meteo for **fixed Pune coordinates**; heavy rain moves Metro first and tags walks > 100 m.
- Booking (`booking_agent.py`) is fully mocked (random PNR). `bot.py` is the optional Meta Cloud API webhook; `send_whatsapp_message` is used by `/book`.
- `agents/map.py` is dead code (an older copy of `tools.py`, imported nowhere).
- `main.py` fails fast if `GROQ_API_KEY` or `GOOGLE_MAPS_API_KEY` is missing; every unhandled exception becomes a `502 {"detail": "Upstream service error: <Type>"}`.

## Server specifics

- Auth: `ClerkExpressRequireAuth` only on users (`/sync`, `/me`), routes `GET /`, rides, shared-autos v1, and pool-ride **create**. Shared-autos v2, incidents, feedback and pool-ride **booking** trust `userId` from the body.
- Errors: routers call `sendError` (`utils/httpError.ts`: Mongoose `ValidationError`/`CastError` → 400, else 500). Central handler in `index.ts` maps Clerk's "Unauthenticated" to 401.
- Shared-autos v2 is seeded with a hard-coded demo driver "Ramesh" (`ensureRameshAuto` runs on every `GET /available`); `POST /reset-ramesh` is called from `SharedAutoPage.tsx`. Demo-only.
- Pool booking takes a 10% "advance" (not real payment) and pushes two WhatsApp messages via `/notify` (best-effort; optional `NOTIFY_TOKEN` shared secret on both sides).
- Socket.IO is a dumb relay: clients emit and the server rebroadcasts to `<rideId>`, `route:<id>`, `auto:<id>` rooms. No auth, no persistence.
- `utils/routeCalculations.ts`: Pune auto/metro/bus fare formulas, CO₂ factors, and a **fake** safety score (hash of polyline).
- Feedback rewards: milestones in `models/UserFeedbackStats.ts` mint `SAFARLINK<n>-XXXX` coupons with 3-month expiry.

## Client specifics

- All pages except `/`, `/sign-in`, `/sign-up` are wrapped in Clerk `<SignedIn>`. `AppAssistantChat` floats on every signed-in page.
- Theming: `ThemeContext` (light/dark) + `VibeSync` in `hooks/useWomenOnly.ts` sets `html[data-vibe]` to `women` (pink) or `driver` (yellow) from localStorage; `?theme=&vibe=` previews. Colours are CSS vars in `src/index.css`.
- Server calls with auth go through `src/api/axios.ts`; several pages still use raw `fetch(SERVER_URL…)`. AI calls in `src/api/chatbotApi.ts`; response types in `src/types/` mirror the pydantic models by hand.
- `client/.taste-skill/` holds screenshot/report output from the design-taste redesign pass (before/after/v3 light/dark/women). Not app code.

## Repo state (as of 2026-11-25)

- Remote: `github.com/yashas-salian/SafarLink`. Last commits are "first commit" ×3 (Mar 2026); earlier ones "Your Name".
- The working tree holds a large **uncommitted** cleanup + redesign (≈69 modified files, many deletions, new docs, `.env.example`s, `config.ts`, `httpError.ts`, `llm.py`, new landing components, photo assets). See `CHANGELOG.md` → Unreleased. Committed `.env` files and `node_modules` were removed from the index; **assume old keys in git history are leaked**.
- Local `.env` files exist in service folders; don't print or commit them.
- No tests and no CI. Quality gates (from DEVELOPMENT.md): `pnpm -C client build`, `pnpm -C server typecheck`, `python -m compileall -q chatbot/agents chatbot/main.py chatbot/bot.py`.

## Gotchas

- Shell is Windows; quote `"Whatsapp bot"`.
- pnpm 10 blocks install scripts: `pnpm approve-builds` in `client/` if esbuild/Clerk complain.
- Client build runs `tsc -b` with strict unused checks, so an unused import fails the build.
- The WhatsApp bot needs a local Chrome/Edge and a linked phone (QR); session in `.wwebjs_auth/`, user state in memory (lost on restart).
