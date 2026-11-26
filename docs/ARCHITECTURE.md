# Architecture

SafarLink is a polyglot monorepo with four independently deployable services. This document explains how they fit together, how data flows through the main user journeys, and the design decisions (and known trade-offs) behind them.

- [System overview](#system-overview)
- [Services](#services)
- [Key flows](#key-flows)
- [Data model](#data-model)
- [Authentication](#authentication)
- [Real-time layer](#real-time-layer)
- [AI agent design](#ai-agent-design)
- [Configuration](#configuration)
- [Known limitations and trade-offs](#known-limitations-and-trade-offs)

## System overview

```mermaid
flowchart TB
    subgraph Users
        WEB[Browser]
        WA[WhatsApp]
    end

    subgraph Frontend
        CLIENT["client/ · React 19 SPA"]
    end

    subgraph Backend
        API["server/ · Express 5 + Socket.IO"]
        AI["chatbot/ · FastAPI + LangGraph"]
        BOT["Whatsapp bot/ · whatsapp-web.js"]
    end

    subgraph External
        MONGO[(MongoDB)]
        CLERK[Clerk]
        GROQ[Groq · gpt-oss-120b]
        GMAPS[Google Maps Platform]
        METEO[Open-Meteo]
        META[Meta WhatsApp Cloud API]
    end

    WEB --> CLIENT
    CLIENT -- "REST /api + WebSocket" --> API
    CLIENT -- "REST" --> AI
    CLIENT -- "auth UI / session JWT" --> CLERK
    WA <--> BOT
    WA <--> META
    BOT -- "REST /route /fare /book" --> AI
    API -- "POST /notify" --> BOT
    META -- "webhook /whatsapp" --> AI
    API --> MONGO
    API -- "verify JWT" --> CLERK
    API --> GMAPS
    AI --> GROQ
    AI --> GMAPS
    AI --> METEO
```

## Services

### `client/`: web app (React 19, Vite 7, Tailwind 4)

- **Routing:** `react-router-dom` v7 in `src/App.tsx`. Every page except `/` is wrapped in Clerk `<SignedIn>`. Signed-out users get `<RedirectToSignIn/>`.
- **Pages:** `Dashboard` (map and planning), `VehiclePooling`, `RouteDetails`, `DriverDashboard`, `LiveTracking`, `AiRoutePlanner`, `SharedAutoPage`, `BookingPage`, `FeedbackWall`.
- **API access:** `src/api/axios.ts` (API server, injects the Clerk token through an interceptor) and `src/api/chatbotApi.ts` (AI service). Base URLs come from `src/config.ts` (`VITE_SERVER_URL`, `VITE_CHATBOT_URL`).
- **Real time:** `src/context/SocketContext.tsx` opens a single Socket.IO connection for signed-in users.
- **Maps:** `@react-google-maps/api` with `VITE_GOOGLE_MAPS_API_KEY`.

### `server/`: core API (Express 5, Mongoose 9, Socket.IO 4)

- `index.ts` wires middleware (CORS, JSON, request log), mounts route modules, serves Swagger at `/api-docs`, exposes `/health`, and installs a central JSON error handler.
- `routes/` holds one router per resource: users, routes, rides, sharedAutos (v1 and v2), poolRides, incidents and feedback.
- `models/` holds Mongoose schemas (see [Data model](#data-model)).
- `socket/index.ts` holds the room-based event hub for rides, route watches and shared autos.
- `utils/routeCalculations.ts` holds geometry, fare and CO₂ helpers.

### `chatbot/`: AI service (FastAPI, LangChain, LangGraph, Groq)

- `main.py` exposes the HTTP endpoints, validates required env at startup, and has a global exception handler that returns `502` JSON.
- `planner/` is the trip planner: one LangGraph workflow (see [AI agent design](#ai-agent-design)). `/v2/plan` returns its own shape; `/agent`, `/route`, `/fare` and `/buddy` are adapters (`planner/adapters.py`) that keep the original response shapes (`planner/legacy_models.py`).
- `agents/tools.py` backs the planner's places path: a LangGraph ReAct agent with Maps tools for questions like "nearest ATM to FC Road".
- `evals/` holds the 60-query golden set, the baseline runner (which still drives the original three agents, frozen in `evals/legacy_agents/`) and the planner runner. Results: `docs/eval/`.
- `agents/booking_agent.py` produces a mock booking with PNR and a WhatsApp-formatted ticket.
- `agents/app_assistant.py` is a scoped product-help assistant.
- `agents/weather.py` fetches live Open-Meteo weather for Pune and produces a monsoon advisory.
- `exports/template.py` renders the ReportLab PDF itinerary.
- `bot.py` handles the Meta WhatsApp Cloud API webhook (optional alternative to the `whatsapp-web.js` bot).

### `Whatsapp bot/`: conversational bot (Node, whatsapp-web.js)

- Links to a real WhatsApp account through a QR code (session persisted in `.wwebjs_auth/`).
- A per-user in-memory state machine moves through `idle`, `route_selection` and `booking_confirm`.
- `formatter.js` formats AI-service output for chat. `ticketPdf.js` builds PDF tickets with PDFKit.
- An Express `POST /notify` on port 3001 lets the API server push messages, such as pool booking confirmations.

## Key flows

### 1. AI trip planning (web)

```mermaid
sequenceDiagram
    participant U as User
    participant C as Client
    participant A as AI service
    participant L as Groq LLM
    participant G as Google Maps
    participant W as Open-Meteo

    U->>C: "Shivajinagar to Hinjewadi"
    C->>A: POST /agent {query}
    A->>L: parse once → TripRequest (intent, places, preferences)
    A->>G: Places text search, biased to Pune (or ask which place)
    par one call per mode, cached 15 min
        A->>G: directions bus / subway / driving (coordinates)
    end
    A->>W: weather at the origin
    Note over A: fares, CO₂, ranking: deterministic code
    A->>L: explain the recommended option (numbers guard)
    A-->>C: {routes, fares, buddy, planner}
    C-->>U: grouped options, cheapest / fastest / best value
```

### 2. Car-pool booking: hold → pay → confirm (Razorpay test mode)

```mermaid
sequenceDiagram
    participant R as Rider (Client)
    participant S as API server
    participant M as MongoDB
    participant P as Razorpay (test)
    participant B as WhatsApp bot
    R->>S: POST /api/pool-rides/:id/book (Idempotency-Key)
    S->>M: hold seat (conditional update, 10 min)
    S->>P: create order (10% advance, paise)
    S-->>R: 201 checkout {orderId, amount}
    R->>P: Razorpay Checkout
    par whichever arrives first wins
        R->>S: POST /api/payments/verify (signed)
        P->>S: POST /api/payments/webhook (signed)
    end
    S->>M: payment created→paid, rider held→confirmed (once)
    S->>B: POST /notify (rider, host)
    Note over S,M: Every minute: expired holds free their seats, and refunds stuck in `refunding` are retried.<br/>A payment captured after expiry is refunded, never double-booked.
```

### 3. Shared-auto seat filling (real time)

The driver creates an auto. Riders `join_auto_room` and book seats over REST. After each booking or cancellation the server pushes `auto_seats_changed` to the room; when the driver departs it pushes `auto_has_departed`.

### 4. Safety incident

A rider reports an incident with `POST /api/incidents`. Everyone watching that route (`join_route_watch`) receives `incident_alert`. Other riders confirm it over REST (`incident_confirmed`; two confirmations escalate it to high severity), and the reporter can resolve it (`incident_resolved`).

## Data model

| Collection | Purpose | Notable fields |
|---|---|---|
| `User` | Mirror of the Clerk user | `clerkId` (unique), `email`, `name`, `role` (`user` or `driver`) |
| `Ride` | Driver-offered ride | `driverId`, `vehicleType`, `from`/`to`, `departureTime`, `availableSeats`, `costPerSeat`, `womenOnly`, `status`, `riders[]` |
| `PoolRide` | Private car pool | `hostId`, `hostPhone`, `vehicleDetails`, `totalSeats`/`availableSeats`, `farePerSeat`, `paymentDetails`, `riders[]` (with `advancePaid`), `status` |
| `SharedAuto` | Shared auto-rickshaw | `driverId`, `vehicleNumber`, `rating`, `farePerSeat`, `distanceKm`, `estimatedMinutes`, `availableSeats`, `passengers[]`, `status`, `departsAt` |
| `Incident` | Crowd-sourced safety report | `lat`/`lng`, `type` (enum), `routeId`, `reportedBy`, `confirmedBy[]`, `severity`, `active`, `expiresAt` |
| `JourneyFeedback` | Post-trip feedback | `journeyType`, ratings (route accuracy, comfort, wait time, overall), estimated vs actual time and fare, optional driver ratings, `comment` |
| `UserFeedbackStats` | Rewards ledger | `totalFeedbacks`, `earnedMilestones`, `availableCoupons[]`/`usedCoupons[]` (`code`, `discountPct`, `expiresAt`), running rating sums |

The authoritative field-level schema is in [`API.md` → Data models](API.md#data-models-mongodb) and in `server/models/`.

## Authentication

1. The client signs users in with Clerk (`@clerk/clerk-react`).
2. `SyncUser` calls `POST /api/users/sync` once after sign-in to upsert the user in MongoDB.
3. The axios interceptor attaches `Authorization: Bearer <session JWT>`.
4. Protected server routes use `ClerkExpressRequireAuth`, which verifies the JWT with `CLERK_SECRET_KEY`. On failure the central error handler returns `401`.
5. The AI service and WhatsApp bot are **not** authenticated today (see [limitations](#known-limitations-and-trade-offs)).

## Real-time layer

Socket.IO runs on the same HTTP server as Express (port 5000). A handshake middleware verifies the Clerk session token (`verifyToken`) before any event is accepted. It uses room-per-entity fan-out, and **only the server emits**: REST handlers push events through an injected `Emitter` after a successful write.

| Room | Joined with | Server pushes | Triggered by |
|---|---|---|---|
| `<rideId>` | `join_ride` | `location_update` | The ride's own driver emitting `update_location` |
| `route:<routeId>` | `join_route_watch` / `leave_route_watch` | `incident_alert`, `incident_confirmed`, `incident_resolved` | `POST /api/incidents`, `POST /api/incidents/:id/confirm`, `DELETE /api/incidents/:id` |
| `auto:<autoId>` | `join_auto_room` / `leave_auto_room` | `auto_seats_changed`, `auto_has_departed` | `POST /api/shared-autos/:id/book`, `/cancel`, `/depart` |

State lives in MongoDB. Sockets only fan out changes, so a client that reconnects re-fetches over REST.

## AI agent design

The trip planner (`chatbot/planner/`) is one LangGraph `StateGraph` over a typed state:

```
parse ─▶ resolve_places ─▶ fetch_candidates ─▶ enrich ─▶ rank ─▶ explain (+ guard) ─▶ END
  │            └─(ambiguous / not found)─▶ END with a clarify question
  ├─(places)─▶ places_answer (Maps-tools ReAct agent) ─▶ END
  └─(off_topic, incl. prompt injection)─▶ refuse ─▶ END
```

- **The LLM parses and explains; code decides.** `parse` makes one structured call (`TripRequest`: intent, places as written, preferences, language). Fares, CO₂, normalised scoring and the cheapest / fastest / best-value / recommended labels are deterministic (`planner/nodes/rank.py`). `explain` writes two sentences from machine-checkable reasons such as `fare_inr=28`.
- **Numbers guard.** `guard` rejects an explanation containing any number or mode that is not in the ranked data; explain retries once, then falls back to a template. It catches figures that exist nowhere in the options (₹, Rs., INR, minutes, km, m); it does not yet check which option a real figure belongs to, or numbers written as words.
- **Places resolved within Pune.** Places text search is biased to Pune and filtered to its bounding box; Directions only ever receives coordinates. Ambiguous or unknown names end the run with a question instead of a guess. (The original agents passed raw names to Directions, so a bare "Shivajinagar" was routed from Bengaluru.)
- **Ports and fakes.** Google, Groq, weather and the cache sit behind small protocols (`planner/ports.py`); every node is unit-tested with fakes, and `planner/runtime.py` builds the real ones.
- **Caching.** Directions answers are cached by rounded coordinates and a 15-minute (transit) or 1-hour (driving) bucket, in Redis when `REDIS_URL` is set.
- **Budget.** At most 2 LLM calls per trip (3 if the guard forces a retry) and one Directions call per mode; every node records `{ms, llm_calls, google_calls}` in the state's `trace`.
- **Model:** Groq `openai/gpt-oss-120b` (`agents/llm.py`, overridable with `GROQ_MODEL`), JSON-schema structured output.
- **Weather adaptation:** weather at the trip's origin; in heavy rain exposed walks are penalised and Metro is listed first.
- **App assistant** (`chatbot/assistant/`): BM25 retrieval over `docs/ARCHITECTURE.md` and a rider FAQ (`chatbot/assistant/faq.md`), chunked by heading. Questions that match nothing skip the LLM; otherwise one structured call may only use the retrieved chunks and must cite them as `[n]`. Citations to anything not retrieved are stripped, and an answer left uncited becomes "I don't have that". Off-topic and injection requests get a fixed refusal.
- **Evaluated.** The README's Results section compares the planner with the original three-agent pipeline on the same golden set; `python -m evals.compare` regenerates `docs/eval/compare.md`.

## Configuration

All configuration comes from environment variables. Each service has a `.env.example`. See the [root README](../README.md#environment-variables). Real environment variables always take precedence over `.env` files.

## Known limitations and trade-offs

| Area | Current state | Suggested direction |
|---|---|---|
| Server auth coverage | Only 8 routes verify a Clerk token; v2 shared autos, incidents, feedback and pool booking trust `userId` from the request | Derive the user from `req.auth.userId` on every user-scoped route |
| AI service auth | Open endpoints, CORS `*`; `GET /config` returns the Maps key | API key or Clerk JWT verification; per-user rate limiting |
| WhatsApp `/notify` | Unauthenticated; anyone who can reach port 3001 can send messages from the linked account | Shared-secret header; bind to a private network |
| Bot session state | In-memory, lost on restart, single instance | Redis |
| Fares | Per-km estimates when Google has no fare | Official fare tables / ONDC |
| Weather | Pune-only coordinates | Derive from trip origin |
| Payments and booking | Pool advances use Razorpay test mode; multimodal tickets (`/book` on the AI service) are mocked | Operator APIs (ONDC, Pune Metro) |
| Input validation | Bad input often returns `500` | zod / express-validator, `400` responses |
| Tests | None | API integration tests, agent eval set, CI |
| Repeated LLM calls | Each agent re-extracts locations independently | Extract once and share; cache directions |
