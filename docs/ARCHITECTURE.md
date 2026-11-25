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
- `agents/route.py` turns a free-text query into an LLM location extraction, then Google Directions for each mode (bus, metro, auto/cab), then a typed `RouteAgentOutput`.
- `agents/fare.py` uses the same directions to rank options by cost, speed and value.
- `agents/buddy.py` classifies intent (route, fare or general). General queries go to a LangGraph ReAct agent with Maps tools (`agents/tools.py`).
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
    par route, fare and buddy run in parallel threads
        A->>L: extract origin/destination
        A->>W: current weather
        A->>G: directions × (bus, subway, driving)
    end
    A-->>C: {routes, fares, buddy}
    C-->>U: grouped options, cheapest / fastest / best value
```

### 2. Car-pool booking with WhatsApp notification

```mermaid
sequenceDiagram
    participant R as Rider (Client)
    participant S as API server
    participant M as MongoDB
    participant B as WhatsApp bot
    R->>S: POST /api/pool-rides/:id/book (Bearer token)
    S->>M: decrement seats, add passenger
    S->>B: POST /notify (rider message)
    S->>B: POST /notify (host message)
    B-->>R: WhatsApp confirmation
    S-->>R: 200 booking
```

### 3. Shared-auto seat filling (real time)

The driver creates an auto. Riders `join_auto_room` and book seats over REST. The driver client emits `auto_seat_update` and the server rebroadcasts it to the room as `auto_seats_changed`. When the auto leaves, `auto_departed` becomes `auto_has_departed` and clients update instantly.

### 4. Safety incident

A rider reports an incident (REST `POST /api/incidents` or socket `report_incident`). Everyone watching that route (`join_route_watch`) receives `incident_alert`. Other riders `confirm_incident` (broadcast as `incident_confirmed`), and it can be resolved (`incident_resolved`).

## Data model

| Collection | Purpose | Notable fields |
|---|---|---|
| `User` | Mirror of the Clerk user | `clerkId` (unique), `email`, `name`, `role` (`user` or `driver`) |
| `Ride` | Driver-offered ride | `driverId`, `vehicleType`, `from`/`to`, `departureTime`, `availableSeats`, `costPerSeat`, `womenOnly`, `status`, `riders[]` |
| `RideRequest` | Rider looking for a ride | `userId`, `from`/`to`, `status` |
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

Socket.IO runs on the same HTTP server as Express (port 5000). It uses room-per-entity fan-out:

| Room | Joined via | Client emits | Server broadcasts |
|---|---|---|---|
| `<rideId>` | `join_ride` | `update_location` | `location_update` |
| `route:<routeId>` | `join_route_watch` | `report_incident`, `confirm_incident`, `resolve_incident` | `incident_alert`, `incident_confirmed`, `incident_resolved` |
| `auto:<autoId>` | `join_auto_room` | `auto_seat_update`, `auto_departed` | `auto_seats_changed`, `auto_has_departed` |

State lives in MongoDB. Sockets only fan out changes, so a client that reconnects re-fetches over REST.

## AI agent design

- **Hybrid deterministic and LLM:** the LLM is used only where language understanding is needed (location extraction, intent classification, general Q&A). Routing, fares and ranking are deterministic code over Google data, which keeps answers grounded and cheap.
- **Structured output:** pydantic models with `with_structured_output` give typed, validated JSON to the client and bot.
- **Model:** Groq `openai/gpt-oss-120b` (set in `agents/llm.py`, overridable with `GROQ_MODEL`) at `temperature=0` for low latency. A Gemini configuration is kept commented in `agents/route.py` as a fallback.
- **Parallelism:** `/agent` runs the route, fare and buddy agents concurrently in a thread pool.
- **Weather adaptation:** heavy rain reorders modes to prefer Metro and annotates walking steps over 100 m.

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
| Payments and booking | Mocked | Razorpay / UPI; operator APIs |
| Socket.IO | No auth; any client can broadcast to any room | Verify the Clerk token in a socket middleware; emit from REST handlers, not clients |
| Input validation | Bad input often returns `500` | zod / express-validator, `400` responses |
| Tests | None | API integration tests, agent eval set, CI |
| Repeated LLM calls | Each agent re-extracts locations independently | Extract once and share; cache directions |
