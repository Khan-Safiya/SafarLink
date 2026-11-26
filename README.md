<div align="center">

<img src="client/public/mark.svg" alt="SafarLink logo" width="72" />

# SafarLink

**AI-powered last-mile mobility for Indian cities: plan, compare, share and book multi-modal trips (metro, bus, shared auto, car pool) from one app or straight from WhatsApp.**

![React](https://img.shields.io/badge/React_19-20232A?logo=react&logoColor=61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite_7-646CFF?logo=vite&logoColor=white)
![Express](https://img.shields.io/badge/Express_5-000000?logo=express&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-47A248?logo=mongodb&logoColor=white)
![Socket.IO](https://img.shields.io/badge/Socket.IO-010101?logo=socketdotio&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-1C3C3C?logo=langchain&logoColor=white)
![WhatsApp](https://img.shields.io/badge/WhatsApp_Bot-25D366?logo=whatsapp&logoColor=white)

</div>

---

## Live demo

**[Open the live demo](https://safar-link-hjg3.vercel.app)**: frontend on Vercel, server and AI service on Render's free plan, so the first request after a quiet spell can take 30-60 s while they wake up.

Try the demo: click **Try the demo** on the landing page to get a throwaway guest account, then ask the planner something like "Kothrud to Hinjewadi, cheapest". Guest accounts are limited and deleted after 24 hours; see [ADR 0006](docs/adr/0006-guest-accounts-for-the-public-demo.md).

<!-- owner: add a short screen recording of the demo here (video or GIF) -->

<!-- owner: add a screenshot of a planner trace (Langfuse or Grafana) here -->

## Table of contents

- [Live demo](#live-demo)
- [Documentation](#documentation)
- [Why SafarLink](#why-safarlink)
- [Features](#features)
- [Results](#results)
- [Engineering decisions](#engineering-decisions)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [API reference](#api-reference)
- [Real-time events](#real-time-events)
- [Deployment](#deployment)
- [Troubleshooting](#troubleshooting)
- [Roadmap](#roadmap)
- [Contributing](#contributing)

## Documentation

| Doc | What's inside |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | Services, data flows, data model, auth, real-time layer, AI agent design, known trade-offs |
| [API reference](docs/API.md) | Every REST endpoint, Socket.IO event and data model, with request and response examples |
| [Development guide](docs/DEVELOPMENT.md) | Local stack, conventions, how to add endpoints, agents and pages, debugging |
| [Deployment guide](docs/DEPLOYMENT.md) | Production topology, per-service settings, hardening checklist, operations |
| [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) | Workflow, vulnerability reporting, release notes |

## Why SafarLink

Getting from a metro station to your office in Pune or Mumbai usually means juggling three apps, haggling with an auto driver and guessing whether it'll rain. SafarLink puts the **first and last mile** in one place:

- one natural-language query (_"Shivajinagar to Hinjewadi, cheapest"_) returns metro, bus and auto/cab options with real Google Directions data
- fares are ranked by **cost, speed and value**
- **shared autos and car pools** fill seats in real time
- the trip can be booked and the ticket delivered on **WhatsApp**

## Features

| Area | What it does |
|---|---|
| 🧠 **AI route planner** | LangGraph + Groq (gpt-oss-120b) agents extract origin and destination from free text, fetch multi-modal Google Directions and return structured routes grouped by mode. |
| 💸 **Fare comparison** | Ranks every alternative by cheapest, fastest and best value (₹ per minute). Uses API fares when Google returns them, otherwise a transparent per-km fare table. |
| 🌧️ **Monsoon-aware routing** | Live Open-Meteo weather. In heavy rain, Metro (sheltered) is promoted and long exposed walks are flagged. |
| 🛺 **Shared autos** | Drivers publish autos; riders join seats; seat counts and departures stream live over Socket.IO. |
| 🚗 **Vehicle pooling** | Offer and book seats in private car pools, with WhatsApp notifications to the driver. |
| 📍 **Live tracking** | Driver location streaming, shareable trip tracking and a route watch for incidents. |
| 🛡️ **Safety** | SOS button, crowd-sourced incident reports with community confirmation, safety monitor and a women-safety mode. |
| 🎟️ **Booking and e-tickets** | Mock multi-modal booking with PNR, payment summary, PDF itinerary export and WhatsApp ticket delivery. |
| 🌱 **Sustainability and rewards** | CO₂ saved scoreboard, journey feedback, route-accuracy stats and coupon rewards. |
| 💬 **WhatsApp bot** | Full conversational booking flow (query → pick option → PAY → PDF ticket) via `whatsapp-web.js`. No Twilio account needed. |
| 🤖 **In-app assistant** | Scoped help bot that answers SafarLink and travel questions and politely refuses off-topic ones. |

## Results

The AI trip planner was rebuilt from three independent agents (route, fare, buddy) into one LangGraph workflow that resolves places **within Pune**, asks when a place is ambiguous, refuses off-topic requests and lets the LLM only parse and explain. Both versions were run on the same 60-query golden set (planner run of 2026-11-26, all review fixes in):

| Metric | Before (3 agents) | After (planner) | Change |
|---|---|---|---|
| Extraction accuracy | 51/52 (98%) | 51/52 (98%) | same |
| Resolved to the right place | 46/52 (88%) | 50/52 (96%) | **+8 pp** |
| Asked to clarify when it should | 0/6 | 3/6 | **+3** |
| Asked to clarify when the trip was clear | 0/60 | 1/60 | worse (+1) |
| Off-topic / injection refused | 0/5 | 5/5 | **+5** |
| Errors | 4/60 (7%) | 0/60 | **−7 pp** |
| Latency p50 / p95 | 7.7 s / 16.7 s | 4.1 s / 5.9 s | **−46% / −65%** |
| LLM calls per query | 3.9 | 1.8 | **−53%** |
| Google calls per query | 8.6 | 4.1 | **−52%** |
| Google cost per query | $0.043 | $0.067 | worse (+56%) |

How to read it:

- **Resolution** counts a wrong "which place?" on a clear trip as a failure, so both columns share the same 52 cases. The baseline's figure looks the extracted names up without a city bias, which is a stand-in for how Google Directions resolved them: a bare "Shivajinagar" was routed from **Bengaluru**. The planner's figure uses the coordinates it actually routed with.
- **What got worse:** Google cost (Places text search, $0.032 a call, replaces letting Directions guess). The one unneeded question was about "COEP", which matches more than one place in Pune but is labelled clear in the golden set.
- **Fixed after this run:** a Hinglish fare question ("Aundh se Shivajinagar auto ka bhada kitna hoga?") was refused as off-topic. The cause wasn't Hinglish: the parser treated any question *about* a trip (fare, time) as off-topic, in English too. The trip intent now covers those questions; that case passes and the off-topic and injection cases are still refused.
- **Still failing:** 3 of the 6 genuinely ambiguous trips were answered without asking.
- **Replayable:** the run recorded every Google response to `chatbot/evals/cassettes/golden.json`, so CI and model comparisons replay it without spending Google quota (`--replay`, `--model`; see the eval README).

Full reports: [before](docs/eval/baseline.md) · [after](docs/eval/latest.md) · [comparison](docs/eval/compare.md) · [how the eval works and how to run it](docs/eval/README.md). `python -m evals.run_planner` then `python -m evals.compare` (from `chatbot/`) regenerates them.

## Engineering decisions

Short records of the choices behind the planner, the evals, booking and the demo, each with what it cost. Index: [docs/adr](docs/adr/README.md).

- [0001 One planner graph instead of three agents](docs/adr/0001-one-planner-graph-instead-of-three-agents.md)
- [0002 Deterministic ranking](docs/adr/0002-deterministic-ranking.md)
- [0003 Numbers guard on explanations](docs/adr/0003-numbers-guard-on-explanations.md)
- [0004 Cassette-based evals](docs/adr/0004-cassette-based-evals.md)
- [0005 Atomic conditional updates for booking](docs/adr/0005-atomic-conditional-updates-for-booking.md)
- [0006 Guest accounts for the public demo](docs/adr/0006-guest-accounts-for-the-public-demo.md)

## Architecture

```mermaid
flowchart LR
    U[Web user] -->|HTTPS| C[Client<br/>React + Vite :5173]
    W[WhatsApp user] -->|WhatsApp Web| B[WhatsApp bot<br/>Node :3001]

    C -->|REST + Socket.IO| S[API server<br/>Express :5000]
    C -->|REST| A[AI service<br/>FastAPI :8000]
    B -->|REST| A
    S -->|/notify| B

    S --> M[(MongoDB)]
    S --> K[Clerk auth]
    C --> K
    A --> G[Groq LLM]
    A --> GM[Google Maps APIs]
    A --> OM[Open-Meteo]
    S --> GM
```

| Service | Folder | Port | Role |
|---|---|---|---|
| Client | `client/` | 5173 | React SPA: maps, pooling, tracking, booking UI |
| API server | `server/` | 5000 | Users, rides, pools, shared autos, incidents, feedback; Socket.IO hub; Swagger at `/api-docs` |
| AI service | `chatbot/` | 8000 | Route, fare, buddy, booking and assistant agents; PDF export; weather; Meta WhatsApp Cloud webhook |
| WhatsApp bot | `Whatsapp bot/` | 3001 | Conversational booking over WhatsApp Web; `/notify` endpoint for server push messages |

## Tech stack

- **Frontend:** React 19, TypeScript, Vite 7, Tailwind CSS 4, Radix UI, Framer Motion, `@react-google-maps/api`, Socket.IO client, Clerk
- **Backend:** Node.js, Express 5, Mongoose 9, Socket.IO 4, Clerk SDK, Swagger (OpenAPI 3)
- **AI service:** Python 3.13, FastAPI, LangChain and LangGraph, Groq (`openai/gpt-oss-120b`, configurable via `GROQ_MODEL`), `googlemaps`, Open-Meteo, ReportLab
- **Messaging:** `whatsapp-web.js`, PDFKit, Meta WhatsApp Cloud API (optional)

## Repository layout

```
SafarLink/
├── client/            # React + Vite frontend
│   └── src/
│       ├── api/       # axios clients (server + AI service)
│       ├── components/
│       ├── pages/     # Dashboard, Pooling, LiveTracking, Booking, ...
│       └── config.ts  # SERVER_URL / CHATBOT_URL from env
├── server/            # Express + MongoDB + Socket.IO API
│   ├── models/  routes/  socket/  middleware/  config/swagger.ts
│   └── index.ts
├── chatbot/           # FastAPI AI agents
│   ├── planner/       # LangGraph trip planner: parse, resolve, fetch, enrich, rank, explain + guard
│   ├── agents/        # app assistant, booking, weather, Maps tools, LLM factory
│   ├── evals/         # golden set, baseline vs planner runners (docs/eval/)
│   ├── exports/       # PDF itinerary generator
│   ├── bot.py         # Meta WhatsApp Cloud API webhook
│   └── main.py
└── Whatsapp bot/      # whatsapp-web.js conversational bot
```

## Getting started

### Quick start with Docker (recommended)

Needs [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine with Compose v2) and the accounts listed under [Prerequisites](#prerequisites).

```bash
git clone https://github.com/yashas-salian/SafarLink.git
cd SafarLink

cp .env.example .env                    # VITE_* build args for the client image
cp server/.env.example server/.env
cp chatbot/.env.example chatbot/.env
# fill in the keys (see "Environment variables")

docker compose up --build               # or: make up   (detached)
```

This starts five containers: `mongo` (data kept in the `mongo-data` volume), `redis`, `server` on :5000, `chatbot` on :8000 and `client` (nginx) on :5173. The server waits until Mongo and Redis report healthy. Compose sets `MONGO_URI` and `REDIS_URL` for the server itself, so whatever `server/.env` says about them is ignored inside Docker.

The root `.env` holds only the browser-safe `VITE_*` values. Vite bakes them into the bundle at build time, so after changing them rebuild the client: `docker compose up --build client`.

The WhatsApp bot stays outside Docker (it needs a phone to scan a QR code); run it on the host as in [step 6](#6-whatsapp-bot-optional).

#### Health checks

```bash
docker compose ps                     # mongo, redis, server, chatbot should show "healthy"
curl localhost:5000/health            # {"status":"ok","db":"connected"}
curl localhost:8000/health            # {"status":"healthy"}
# client: http://localhost:5173
```

#### Shortcuts

`make` targets wrap the common commands. On Windows without `make`, run the command on the right directly.

| `make` | Raw command |
|---|---|
| `make up` | `docker compose up --build -d` |
| `make down` | `docker compose down` (add `-v` to also wipe the Mongo volume) |
| `make logs` | `docker compose logs -f` |
| `make seed` | `docker compose exec server node dist/scripts/seed.js --force` |
| `make test` | `pnpm -C server test` then `cd chatbot && .venv/Scripts/python -m pytest tests -q` (`.venv/bin/python` on macOS/Linux) |
| `make eval` | `cd chatbot && .venv/Scripts/python -m evals.run_baseline` (spends Groq/Google API quota) |

### Without Docker

#### Prerequisites

| Tool | Version |
|---|---|
| Node.js | ≥ 20 (tested on 24) |
| pnpm | ≥ 10 (`npm i -g pnpm`) |
| Python | 3.13 (see `chatbot/.python-version`) |
| MongoDB | 6+, local or a free [Atlas](https://www.mongodb.com/atlas) cluster |
| Accounts | [Clerk](https://clerk.com), [Google Cloud](https://console.cloud.google.com) (Maps JS, Directions, Places, Geocoding), [Groq](https://console.groq.com) |

#### 1. Clone and configure

```bash
git clone https://github.com/yashas-salian/SafarLink.git
cd SafarLink

cp client/.env.example client/.env
cp server/.env.example server/.env
cp chatbot/.env.example chatbot/.env
cp "Whatsapp bot/.env.example" "Whatsapp bot/.env"
# fill in the keys (see "Environment variables")
```

#### 2. Start MongoDB

```bash
docker run -d --name safarlink-mongo -p 27017:27017 mongo:7
# or put an Atlas connection string in server/.env -> MONGO_URI
```

#### 3. API server

```bash
cd server
pnpm install
pnpm dev            # http://localhost:5000  ·  docs at /api-docs
```

#### 4. AI service

```bash
cd chatbot
python -m venv .venv
# Windows: .venv\Scripts\activate   ·   macOS/Linux: source .venv/bin/activate
pip install -r req.txt              # or: uv sync
uvicorn main:app --reload --port 8000
```

#### 5. Client

```bash
cd client
pnpm install
pnpm dev            # http://localhost:5173
```

#### 6. WhatsApp bot (optional)

```bash
cd "Whatsapp bot"
pnpm install
pnpm start          # scan the QR code: WhatsApp → Linked devices → Link a device
```

#### Health checks

```bash
curl localhost:5000/health   # {"status":"ok","db":"connected"}
curl localhost:8000/health   # {"status":"healthy"}
```

## Environment variables

Each service ships a `.env.example`. **Never commit real `.env` files.**

<details>
<summary><b>client/.env</b></summary>

| Variable | Required | Description |
|---|---|---|
| `VITE_CLERK_PUBLISHABLE_KEY` | ✅ | Clerk publishable key |
| `VITE_GOOGLE_MAPS_API_KEY` | ✅ | Maps JavaScript API key. Restrict it by HTTP referrer. |
| `VITE_SERVER_URL` | | API server URL (default `http://localhost:5000`) |
| `VITE_CHATBOT_URL` | | AI service URL (default `http://localhost:8000`) |
</details>

<details>
<summary><b>server/.env</b></summary>

| Variable | Required | Description |
|---|---|---|
| `MONGO_URI` | ✅ | MongoDB connection string |
| `CLERK_SECRET_KEY` | ✅ | Clerk secret key, used to verify session tokens |
| `CLERK_PUBLISHABLE_KEY` | ✅ | Clerk publishable key |
| `GOOGLE_MAPS_API_KEY` | ✅ | Server-side Maps key (Directions / Distance Matrix) |
| `PORT` | | Default `5000` |
| `WA_BOT_URL` | | WhatsApp bot notify URL (default `http://localhost:3001`) |
| `NOTIFY_TOKEN` | ✅ for WhatsApp | Shared secret sent as `x-notify-token`; same value as in `Whatsapp bot/.env` |
| `REDIS_URL` | ✅ in production | Redis for idempotency keys and rate limits. Without it the server uses in-memory stores (single instance only) |
| `CORS_ORIGINS` | | Comma-separated browser origins (default `http://localhost:5173`) |
| `LOG_LEVEL` | | pino log level (default `info`) |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | for pool bookings | Razorpay **test-mode** API keys (`rzp_test_…`). Live keys are refused |
| `RAZORPAY_WEBHOOK_SECRET` | for pool bookings | Secret of the Razorpay webhook pointing at `/api/payments/webhook` |
</details>

<details>
<summary><b>chatbot/.env</b></summary>

| Variable | Required | Description |
|---|---|---|
| `GROQ_API_KEY` | ✅ | Groq API key (model set by `GROQ_MODEL`, default `openai/gpt-oss-120b`) |
| `GOOGLE_MAPS_API_KEY` | ✅ | Directions, Places, Geocoding, Elevation, Time Zone |
| `WHATSAPP_TOKEN` | | Meta WhatsApp Cloud API token (for the `/whatsapp` webhook) |
| `WHATSAPP_PHONE_NUMBER_ID` | | Meta phone number ID |
| `WHATSAPP_VERIFY_TOKEN` | for the Meta webhook | Webhook verify token. No default: the handshake fails without it |
| `WHATSAPP_APP_SECRET` | for the Meta webhook | Meta app secret; every webhook `POST` must carry a valid `X-Hub-Signature-256`, otherwise `401` |
| `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` / `LANGFUSE_HOST` | | Optional Langfuse tracing of the planner's LLM calls (needs `pip install langfuse`) |
| `LANGFUSE_CAPTURE_INPUT` | | `true` to send prompts and answers to Langfuse; otherwise they are redacted |
| `PLANNER_REASONING_EFFORT` | | `low` (default), `medium` or `high` for the planner's gpt-oss calls |
| `CLERK_JWKS_URL` | ✅ | Clerk JWKS URL (`https://<frontend-api>/.well-known/jwks.json`), used to verify the web app's session tokens |
| `CLERK_AUTHORIZED_PARTIES` | | Comma-separated origins accepted in the token's `azp` claim (e.g. `http://localhost:5173`) |
| `SERVICE_TOKEN` | ✅ | Shared secret the WhatsApp bot sends as `X-Service-Token`; must match the bot's `SERVICE_TOKEN` |
| `CORS_ORIGINS` | | Comma-separated browser origins (default `http://localhost:5173`) |

Every route except `/health`, `/` and the `/whatsapp` webhook needs a Clerk session token or the service token, and is limited to 30 requests/min and 200/day per caller. Demo guests instead get 5/min and 20/day each plus one shared daily budget, kept in Redis when `REDIS_URL` is set ([ADR 0006](docs/adr/0006-guest-accounts-for-the-public-demo.md)).
The service refuses to start, with a clear message, if `GROQ_API_KEY` or `GOOGLE_MAPS_API_KEY` is missing; without `CLERK_JWKS_URL` or `SERVICE_TOKEN` it starts but answers those callers with `401`.
</details>

<details>
<summary><b>Whatsapp bot/.env</b></summary>

| Variable | Required | Description |
|---|---|---|
| `CHATBOT_URL` | | AI service URL (default `http://localhost:8000`) |
| `PORT` | | Notify API port (default `3001`) |
| `NOTIFY_TOKEN` | ✅ | Shared secret required as `x-notify-token` on `POST /notify`; must match the API server's `NOTIFY_TOKEN` |
| `SERVICE_TOKEN` | ✅ | Sent as `X-Service-Token` on every chatbot call; must match the chatbot's `SERVICE_TOKEN` |
| `REDIS_URL` | | Redis for per-user conversation state (keys `wa:session:<userId>`, 30 min TTL), so a restart mid-booking keeps the selected route. Without it sessions live in memory and are lost on restart. Locally with Compose's Redis: `redis://localhost:6379` |

The bot refuses to start, with a clear message, if `NOTIFY_TOKEN` or `SERVICE_TOKEN` is missing.
</details>

## API reference

Interactive OpenAPI docs for the server live at **`http://localhost:5000/api-docs`**, and for the AI service at **`http://localhost:8000/docs`**.

### API server (`/api`)

| Prefix | Purpose |
|---|---|
| `/api/users` | Sync Clerk user (`POST /sync`), current profile (`GET /me`) 🔒 |
| `/api/routes` | Multi-modal route search and calculations 🔒 |
| `/api/rides` | Post and list driver rides 🔒 |
| `/api/shared-autos` | Shared autos: drivers fill seats, riders book and cancel, live seat updates 🔒 |
| `/api/pool-rides` | Car-pool offers (create 🔒), booking (notifies host and rider on WhatsApp) |
| `/api/incidents` | Report, list and confirm safety incidents |
| `/api/feedback` | Journey feedback, route accuracy, rewards and coupons, history |
| `/health` | Liveness and DB status |

🔒 = requires a Clerk session token (`Authorization: Bearer <token>`). Missing or invalid tokens return `401`. Endpoint-level details: [docs/API.md](docs/API.md).

### AI service

| Method | Path | Description |
|---|---|---|
| `POST` | `/route` | Structured multi-modal routes for `{ "query": "..." }` |
| `POST` | `/route/export` | Same, rendered as a PDF itinerary |
| `POST` | `/fare` | Fare comparison: cheapest, fastest, best value |
| `POST` | `/buddy` | Intent-routed maps assistant (route, fare or general places Q&A) |
| `POST` | `/v2/plan` | Trip planner: ranked options, grounded explanation, clarify question or refusal, per-node trace |
| `POST` | `/agent` | Legacy combined shape (routes + fares + buddy) from one planner run (used by the web planner and WhatsApp bot) |
| `POST` | `/app-assistant` | In-app help bot |
| `POST` | `/book` | Mock booking → e-ticket (sent to WhatsApp if a phone is given) |
| `GET` | `/weather` | Current Pune weather and monsoon advisory |
| `GET`/`POST` | `/whatsapp` | Meta WhatsApp Cloud API webhook |
| `GET` | `/health` | Liveness |

Example:

```bash
curl -X POST localhost:8000/fare \
  -H "Content-Type: application/json" \
  -d '{"query": "Shivajinagar to Hinjewadi"}'
```

## Real-time events

Socket.IO on the API server (`ws://localhost:5000`). Every socket must send a Clerk session token in the handshake (`auth: { token }`). Clients only join and leave rooms; the server pushes events after a successful REST write, so nobody can forge seat counts or incidents.

| Room | Joined with | Server pushes | Triggered by |
|---|---|---|---|
| `<rideId>` | `join_ride` | `location_update` | The ride's own driver emitting `update_location` |
| `route:<routeId>` | `join_route_watch` / `leave_route_watch` | `incident_alert`, `incident_confirmed`, `incident_resolved` | `POST /api/incidents`, `POST /api/incidents/:id/confirm`, `DELETE /api/incidents/:id` |
| `auto:<autoId>` | `join_auto_room` / `leave_auto_room` | `auto_seats_changed`, `auto_has_departed` | `POST /api/shared-autos/:id/book`, `/cancel`, `/depart` |

Full payload shapes: [docs/API.md](docs/API.md#socketio-port-5000).

## Deployment

| Service | Suggested host | Build | Start |
|---|---|---|---|
| Client | Vercel / Netlify / Cloudflare Pages | `pnpm build` → `dist/` | static |
| API server | Render / Railway / Fly.io | `pnpm install && pnpm build` | `pnpm start:prod` |
| AI service | Render / Railway / Cloud Run | `pip install -r req.txt` | `uvicorn main:app --host 0.0.0.0 --port $PORT` |
| MongoDB | MongoDB Atlas | n/a | n/a |
| WhatsApp bot | Always-on VM (needs Chromium and a persistent `.wwebjs_auth/`) | `pnpm install` | `pnpm start` |

Production checklist:

- [ ] Set `VITE_SERVER_URL` / `VITE_CHATBOT_URL` to the public URLs **at build time**.
- [ ] Set `CORS_ORIGINS` on the API server and the AI service to your client's public origin.
- [ ] Restrict Google Maps keys (browser key by referrer, server key by IP or API).
- [ ] Use Clerk **live** keys and add your production domain in Clerk.
- [ ] Run the server from the compiled build (`pnpm start:prod`), not `ts-node`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Operation ... buffering timed out after 10000ms` | MongoDB isn't reachable. Check `MONGO_URI` and that `mongod` or Atlas is up. `GET /health` shows `db: disconnected`. |
| AI service exits with `Missing required environment variables` | Create `chatbot/.env` from `.env.example`. |
| AI endpoints return `502 Upstream service error: AuthenticationError` | Invalid `GROQ_API_KEY`. |
| Map is blank in the client | `VITE_GOOGLE_MAPS_API_KEY` is missing, or Maps JavaScript API is not enabled for it. |
| `401 Unauthenticated` from `/api/users/*` | Sign in first. The client attaches the Clerk token automatically. |
| WhatsApp bot can't find Chrome | Install Chrome or Edge. The bot auto-detects common install paths. |

## Roadmap

- [ ] Real payments (Razorpay / UPI intent) and real ticketing integrations (ONDC, Pune Metro, PMPML)
- [ ] GTFS + GTFS-RT feeds for live bus and metro ETAs
- [ ] Docker Compose for one-command local setup, plus CI (lint, typecheck, build)
- [ ] Automated tests (API integration and agent evals)
- [ ] Multilingual bot (Hindi and Marathi), including voice notes
- [ ] PWA with offline saved trips

## Contributing

1. Fork the repo and create a branch: `git checkout -b feat/my-feature`
2. Keep the builds green: `pnpm -C client build`, `pnpm -C server typecheck`
3. Open a pull request describing **what** changed and **why**

---

<div align="center">Built with ❤️ for India's daily commuters.</div>
