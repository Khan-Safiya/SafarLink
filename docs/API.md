# SafarLink API Reference

SafarLink is made of three HTTP services plus a Socket.IO channel. This document is derived directly from the source code; every field listed is read or written by the code.

| Service | Source | Default base URL |
|---|---|---|
| Core API (Express + MongoDB + Socket.IO) | `server/` | `http://localhost:5000` (`PORT` env) |
| AI service (FastAPI) | `chatbot/` | `http://localhost:8000` |
| WhatsApp bot notification API (Express + whatsapp-web.js) | `Whatsapp bot/` | `http://localhost:3001` (`PORT` env) |

## Conventions

**Authentication (Core API).** Endpoints marked 🔒 use Clerk's `ClerkExpressRequireAuth` and need

```
Authorization: Bearer <Clerk session token>
```

The Clerk user id (`req.auth.userId`) becomes the owner id (`clerkId`, `driverId`, `userId`, `hostId`). A missing or invalid token yields:

```json
HTTP 401
{ "error": "Unauthenticated" }
```

Endpoints without 🔒 are public; where they need a user they read `userId` from the request body or path, unverified.

**AI service and WhatsApp bot** have no authentication.

**Errors.**

- Core API: every error is JSON `{ "error": "<message>" }`. Handlers return their own 4xx/5xx; anything thrown past them reaches the global handler, which returns `err.status` (default 500). Mongoose validation or cast errors (missing required field, malformed ObjectId) surface as **500** with the Mongoose message unless noted.
- AI service: `HTTPException`s return `{ "detail": "..." }` (400 for an empty `query`). Pydantic body validation failures return FastAPI's standard **422**. Any other unhandled exception (Groq, Google Maps, etc.) returns **502** `{ "detail": "Upstream service error: <ExceptionClassName>" }`.
- All Mongo documents in responses include `_id` (ObjectId string) and `__v`.

**CORS.** All three services allow any origin.

## Table of contents

- [Core API (port 5000)](#core-api-port-5000)
  - [System](#system)
  - [Users](#users)
  - [Routes (journey planning)](#routes-journey-planning)
  - [Rides (driver-posted rides)](#rides-driver-posted-rides)
  - [Shared autos v1 (ride requests)](#shared-autos-v1-ride-requests)
  - [Shared autos v2 (live seat booking)](#shared-autos-v2-live-seat-booking)
  - [Incidents](#incidents)
  - [Pool rides](#pool-rides)
  - [Feedback and loyalty](#feedback-and-loyalty)
- [Socket.IO (port 5000)](#socketio-port-5000)
- [AI service (port 8000)](#ai-service-port-8000)
  - [Route and fare agents](#route-and-fare-agents)
  - [Assistants](#assistants)
  - [Booking](#booking)
  - [Utility](#utility)
  - [WhatsApp Cloud API webhook](#whatsapp-cloud-api-webhook)
- [WhatsApp bot (port 3001)](#whatsapp-bot-port-3001)
- [Data models (MongoDB)](#data-models-mongodb)

---

# Core API (port 5000)

Swagger UI is served at `GET /api-docs`. It only covers `/api/users/*`, `/api/routes`, `/api/rides` and `/api/shared-autos/{request,grouped}`, and its schemas are partly out of date (see the notes in [Data models](#data-models-mongodb)).

## System

### `GET /`

Public. Liveness text.

**Response 200** (`text/html`): `Last Mile Connectivity API is running`

### `GET /health`

Public. Reports whether MongoDB is connected.

**Response 200**

```json
{ "status": "ok", "db": "connected" }
```

**Response 503**

```json
{ "status": "degraded", "db": "disconnected" }
```

## Users

### `POST /api/users/sync`

🔒 Create or update the MongoDB user record for the signed-in Clerk user.

**Request body**

```json
{ "email": "asha@example.com", "name": "Asha" }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `email` | string | yes on first sync | Required by the `User` model when the record is created; ignored if falsy on update. |
| `name` | string | no | Updated only if truthy. |

**Response 200**: the `User` document.

```json
{
  "_id": "665f...",
  "clerkId": "user_2abc...",
  "email": "asha@example.com",
  "name": "Asha",
  "role": "user",
  "isDriverMode": false,
  "createdAt": "2026-11-14T08:00:00.000Z",
  "updatedAt": "2026-11-14T08:00:00.000Z",
  "__v": 0
}
```

| Status | When |
|---|---|
| 200 | Created or updated |
| 401 | Missing/invalid token |
| 500 | `{ "error": "Server error" }` (includes missing `email` on first sync) |

### `GET /api/users/me`

🔒 Return the signed-in user's `User` document.

| Status | Body |
|---|---|
| 200 | `User` document |
| 401 | `{ "error": "Unauthenticated" }` |
| 404 | `{ "error": "User not found" }` (call `/sync` first) |
| 500 | `{ "error": "Server error" }` |

## Routes (journey planning)

### `GET /api/routes`

🔒 Compute up to three multi-modal journeys (fastest, cheapest, safest) with Google Directions and local Pune fare rules.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `from` | string | yes | Origin (address or place). |
| `to` | string | yes | Destination. |
| `womenOnly` | `"true"` | no | Only changes segment descriptions to "Women Only Auto" / "Women Only Pooled Auto". |

**Response 200**: array of `JourneyRoute` (0 to 3 entries, one per `type`).

```json
[
  {
    "id": "cheapest",
    "type": "cheapest",
    "totalCost": 30,
    "totalDuration": 41,
    "safetyScore": 82,
    "color": "#2FCE65",
    "segments": [
      { "mode": "walking", "duration": 5, "cost": 0, "description": "Walk to Swargate" },
      { "mode": "metro", "duration": 18, "cost": 20, "description": "Metro (Purple Line): Swargate to Shivajinagar" },
      { "mode": "auto", "duration": 9, "cost": 42, "description": "Direct Auto Ride (2.5 km)" }
    ],
    "co2": 120,
    "calories": 25
  }
]
```

| Field | Type | Notes |
|---|---|---|
| `id`, `type` | `"fastest" \| "cheapest" \| "safest"` | Same value. |
| `totalCost` | number | INR. |
| `totalDuration` | number | Minutes. |
| `safetyScore` | number | 1-100. Metro-based safest route is fixed at 98; otherwise a mock score derived from the polyline. |
| `color` | string | `#3b82f6` fastest, `#2FCE65` cheapest, `#f59e0b` safest. |
| `segments[].mode` | `"walking" \| "bus" \| "metro" \| "auto" \| "shared-auto"` | (`"pooling"` exists in the type but is never produced.) |
| `segments[].duration` | number | Minutes. |
| `segments[].cost` | number | INR. |
| `segments[].description` | string | Human-readable step. |
| `co2` | number | Estimated grams CO2. |
| `calories` | number | Walking calories (cheapest route only; others 0). |

| Status | Body |
|---|---|
| 200 | Array above |
| 400 | `{ "error": "From and To locations are required" }` |
| 401 | `{ "error": "Unauthenticated" }` |
| 404 | `{ "error": "No viable routes found between these locations." }` |
| 500 | `{ "error": "Maps API key not configured" }` or `{ "error": "Failed to calculate dynamic routes." }` |

## Rides (driver-posted rides)

### `POST /api/rides`

🔒 Post a ride as a driver. `driverId` is set from the Clerk user.

**Request body**

```json
{
  "driverName": "Vikram",
  "vehicleType": "car",
  "from": "Kothrud",
  "to": "Vanaz Metro Station",
  "departureTime": "2026-11-14T09:30:00.000Z",
  "availableSeats": 3,
  "costPerSeat": 40,
  "womenOnly": false
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `driverName` | string | yes | |
| `vehicleType` | `"car" \| "bike" \| "scooter"` | yes | |
| `from` | string | yes | |
| `to` | string | yes | |
| `departureTime` | ISO date string | yes | |
| `availableSeats` | number | yes | 1-6 |
| `costPerSeat` | number | no | Default 0 |
| `womenOnly` | boolean | no | Default false |

| Status | Body |
|---|---|
| 201 | Created `Ride` document |
| 401 | `{ "error": "Unauthenticated" }` |
| 500 | `{ "error": "Failed to create ride" }` (includes validation failures) |

### `GET /api/rides`

🔒 List rides with `status: "active"` and `availableSeats > 0`, sorted by `departureTime` ascending.

| Query | Type | Required | Notes |
|---|---|---|---|
| `to` | string | no | Case-insensitive regex match on `to`. |
| `womenOnly` | `"true"` | no | Only women-only rides. |

| Status | Body |
|---|---|
| 200 | `Ride[]` |
| 401 | `{ "error": "Unauthenticated" }` |
| 500 | `{ "error": "Failed to fetch rides" }` |

There is no endpoint to join a ride; `Ride.riders` is never written.

## Shared autos v1 (ride requests)

### `POST /api/shared-autos/request`

🔒 Register a request to share an auto to a destination.

**Request body**

```json
{ "from": "Sector 18", "to": "Noida Electronic City", "userName": "John Doe" }
```

| Field | Type | Required |
|---|---|---|
| `from` | string | yes |
| `to` | string | yes |
| `userName` | string | yes |

| Status | Body |
|---|---|
| 201 | Created `RideRequest` (`status: "pending"`) |
| 401 | `{ "error": "Unauthenticated" }` |
| 500 | `{ "error": "Failed to create ride request" }` |

### `GET /api/shared-autos/grouped`

🔒 Group all pending ride requests by destination (case-insensitive exact `to` value).

| Query | Type | Required | Notes |
|---|---|---|---|
| `to` | string | no | Case-insensitive regex filter on `to`. |

**Response 200**

```json
[
  {
    "destination": "Noida Electronic City",
    "count": 2,
    "riders": ["John Doe", "Priya"],
    "requestIds": ["665f...", "6660..."]
  }
]
```

| Status | Body |
|---|---|
| 200 | Array above |
| 401 | `{ "error": "Unauthenticated" }` |
| 500 | `{ "error": "Failed to fetch grouped rides" }` |

## Shared autos v2 (live seat booking)

Mounted at `/api/shared-autos/v2`. All endpoints are public; the user is identified by `userId` in the body. The service seeds a single demo driver, "Ramesh" (`driverId: "driver_ramesh_001"`, Bibwewadi to Swargate, 3 seats, Rs 15/seat). Clients are expected to broadcast seat changes over Socket.IO themselves (`auto_seat_update`); these handlers emit nothing.

### `GET /api/shared-autos/v2/available`

Public. List shared autos in `waiting` or `full` status, newest first. Side effect: creates Ramesh's auto if no waiting/full one exists.

| Query | Type | Required | Notes |
|---|---|---|---|
| `from` | string | no | Case-insensitive regex on `from`. |
| `to` | string | no | Case-insensitive regex on `to`. |

**Response 200**: `SharedAuto[]`

```json
[
  {
    "_id": "6661...",
    "driverId": "driver_ramesh_001",
    "driverName": "Ramesh",
    "driverPhone": "7385875052",
    "vehicleNumber": "MH 12 KM 7777",
    "rating": 4.8,
    "from": "Bibwewadi",
    "to": "Swargate",
    "farePerSeat": 15,
    "estimatedMinutes": 12,
    "distanceKm": 2.8,
    "totalSeats": 3,
    "availableSeats": 2,
    "passengers": [{ "userId": "user_2abc", "userName": "Asha", "bookedAt": "2026-11-14T08:05:00.000Z" }],
    "status": "waiting",
    "departsAt": null,
    "createdAt": "2026-11-14T08:00:00.000Z",
    "updatedAt": "2026-11-14T08:05:00.000Z",
    "__v": 1
  }
]
```

| Status | Body |
|---|---|
| 200 | `SharedAuto[]` |
| 500 | `{ "error": "<message>" }` |

### `GET /api/shared-autos/v2/:id`

Public. Fetch one shared auto.

| Path | Type | Notes |
|---|---|---|
| `id` | ObjectId | |

| Status | Body |
|---|---|
| 200 | `SharedAuto` |
| 404 | `{ "error": "Not found" }` |
| 500 | `{ "error": "<message>" }` (includes malformed id) |

### `POST /api/shared-autos/v2/:id/book`

Public. Book one seat: pushes a passenger, decrements `availableSeats`, sets `status: "full"` at 0.

**Request body**

```json
{ "userId": "user_2abc", "userName": "Asha" }
```

| Field | Type | Required |
|---|---|---|
| `userId` | string | yes |
| `userName` | string | yes |

| Status | Body |
|---|---|
| 200 | Updated `SharedAuto` |
| 400 | `{ "error": "userId and userName required" }` |
| 404 | `{ "error": "Auto not found" }` |
| 409 | `{ "error": "No seats available" }` (0 seats, `full` or `departed`) or `{ "error": "Already booked" }` |
| 500 | `{ "error": "<message>" }` |

### `POST /api/shared-autos/v2/:id/cancel`

Public. Remove the user's booking, increment `availableSeats` (capped at `totalSeats`), and revert `full` to `waiting`.

**Request body**

```json
{ "userId": "user_2abc" }
```

| Field | Type | Required |
|---|---|---|
| `userId` | string | yes |

| Status | Body |
|---|---|
| 200 | Updated `SharedAuto` |
| 400 | `{ "error": "userId required" }` |
| 404 | `{ "error": "Auto not found" }` or `{ "error": "Booking not found for this user" }` |
| 409 | `{ "error": "Auto already departed — cannot cancel" }` |
| 500 | `{ "error": "<message>" }` |

### `POST /api/shared-autos/v2/:id/depart`

Public. Mark the auto as departed (`status: "departed"`, `departsAt: now`). No body.

| Status | Body |
|---|---|
| 200 | Updated `SharedAuto` |
| 404 | `{ "error": "Auto not found" }` |
| 500 | `{ "error": "<message>" }` |

### `POST /api/shared-autos/v2/reset-ramesh`

Public. **Demo/hackathon only.** Marks every Ramesh auto `completed` and creates a fresh one in `waiting` with 3 free seats. No body.

| Status | Body |
|---|---|
| 200 | New `SharedAuto` |
| 500 | `{ "error": "<message>" }` |

## Incidents

All incident endpoints are public. Incidents auto-expire 90 minutes after creation (TTL index on `expiresAt`).

### `POST /api/incidents`

Public. Report an incident.

**Request body**

```json
{
  "lat": 18.5018,
  "lng": 73.8636,
  "type": "waterlogging",
  "description": "Knee-deep water under the flyover",
  "routeId": "Swargate|Hinjewadi",
  "reportedBy": "user_2abc"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `lat` | number | yes | |
| `lng` | number | yes | |
| `type` | `"road_blocked" \| "accident" \| "waterlogging" \| "police_naka" \| "oil_spill" \| "other"` | no | Default `"other"`. |
| `description` | string | no | Default `""`. |
| `routeId` | string | no | Default `"global"`. |
| `reportedBy` | string | no | Default `"anonymous"`. |

Any other body field (e.g. `severity`, `createdAt`) is ignored; `severity` always starts as `"medium"`.

| Status | Body |
|---|---|
| 201 | Created `Incident` |
| 500 | `{ "error": "<message>" }` (includes missing `lat`/`lng` or invalid `type`) |

### `GET /api/incidents`

Public. List active, unexpired incidents, newest first.

| Query | Type | Required | Notes |
|---|---|---|---|
| `routeId` | string | no | Exact match. |

| Status | Body |
|---|---|
| 200 | `Incident[]` |
| 500 | `{ "error": "<message>" }` |

### `POST /api/incidents/:id/confirm`

Public. Add a confirmer (set semantics) and escalate `severity` to `"high"`.

**Request body**

```json
{ "userId": "user_9xyz" }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `userId` | string | no | Default `"anonymous"`. |

| Status | Body |
|---|---|
| 200 | Updated `Incident` |
| 404 | `{ "error": "Incident not found" }` |
| 500 | `{ "error": "<message>" }` |

### `DELETE /api/incidents/:id`

Public. Resolve an incident (`active: false`).

| Status | Body |
|---|---|
| 200 | `{ "ok": true }` (also returned when the id does not exist) |
| 500 | `{ "error": "<message>" }` (malformed id) |

## Pool rides

### `GET /api/pool-rides`

Public. Search upcoming pool rides: `status: "active"`, `availableSeats > 0`, `departureTime` in the future; sorted by `departureTime` ascending.

| Query | Type | Required | Notes |
|---|---|---|---|
| `from` | string | no | Case-insensitive regex. |
| `to` | string | no | Case-insensitive regex. |
| `vehicleType` | `"Bike" \| "Car" \| "Scooter" \| "All"` | no | `"All"` disables the filter. |
| `womenOnly` | `"true"` | no | Simulated: forces `vehicleType = "Scooter"` (overrides `vehicleType`). |

| Status | Body |
|---|---|
| 200 | `PoolRide[]` |
| 500 | `{ "error": "<message>" }` |

### `POST /api/pool-rides`

🔒 Host a pool ride. `hostId` is the Clerk user. Departure must be in the next 24 hours.

**Request body**

```json
{
  "hostName": "Neha",
  "hostPhone": "+919800000000",
  "vehicleType": "Car",
  "vehicleDetails": "Swift, MH 12 AB 1234",
  "from": "Wakad",
  "to": "Hinjewadi Phase 1",
  "departureTime": "2026-11-14T18:00:00.000Z",
  "totalSeats": 3,
  "farePerSeat": 60,
  "paymentDetails": "neha@upi"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `hostName` | string | yes | |
| `hostPhone` | string | no | Defaults to a hard-coded number in the handler. |
| `vehicleType` | `"Bike" \| "Car" \| "Scooter"` | yes | |
| `vehicleDetails` | string | yes | |
| `from` | string | yes | |
| `to` | string | yes | |
| `departureTime` | ISO date string | yes | Must be > now and <= now + 24 h. |
| `totalSeats` | number or numeric string | yes | Parsed with `parseInt`; 1-6. Also sets `availableSeats`. |
| `farePerSeat` | number or numeric string | yes | Parsed with `parseFloat`; >= 0. |
| `paymentDetails` | string | yes | UPI id or similar. |

| Status | Body |
|---|---|
| 201 | Created `PoolRide` |
| 400 | `{ "error": "Departure time must be between now and 24 hours in the future." }` |
| 401 | `{ "error": "Unauthenticated" }` |
| 500 | `{ "error": "Failed to create pool ride" }` (includes validation failures) |

### `POST /api/pool-rides/:id/book`

Public. Book a seat with a 10% advance, then send WhatsApp confirmations to rider and host via the WhatsApp bot's `POST /notify` (`WA_BOT_URL`, default `http://localhost:3001`). Notification failures are logged and do not fail the booking.

**Request body**

```json
{ "userId": "user_2abc", "userName": "Asha", "userPhone": "+919811111111" }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `userId` | string | yes (model) | Not checked by the handler; missing value fails validation (500). |
| `userName` | string | yes (model) | Same as above. |
| `userPhone` | string | no | Defaults to a hard-coded number in the handler. |

**Response 200**

```json
{
  "ride": { "_id": "6662...", "availableSeats": 2, "status": "active", "riders": [ { "userId": "user_2abc", "userName": "Asha", "userPhone": "+919811111111", "bookedAt": "2026-11-14T08:10:00.000Z", "advancePaid": 6 } ], "...": "other PoolRide fields" },
  "advancePaid": 6
}
```

| Status | Body |
|---|---|
| 200 | `{ ride: PoolRide, advancePaid: number }` (`advancePaid = farePerSeat * 0.10`) |
| 404 | `{ "error": "Ride not found" }` |
| 409 | `{ "error": "No seats available" }` (0 seats or status not `active`) or `{ "error": "You have already booked this ride" }` |
| 500 | `{ "error": "<message>" }` |

## Feedback and loyalty

All feedback endpoints are public; `userId` comes from the body or path. Loyalty milestones are at 25, 50, 75 and 100 feedbacks; each one mints a 25%-off coupon (`SAFARLINK<milestone>-<8 hex chars>`) valid for 3 months.

### `POST /api/feedback/journey`

Public. Submit journey feedback, update the user's stats, and possibly mint a coupon. The whole body is passed to `JourneyFeedback.create`.

**Request body**

```json
{
  "userId": "user_2abc",
  "journeyId": "cheapest-Swargate-Hinjewadi",
  "journeyType": "metro",
  "origin": "Swargate",
  "destination": "Hinjewadi",
  "routeAccuracy": 4,
  "comfortRating": 4,
  "waitTimeRating": 3,
  "journeyTimeMatch": true,
  "estimatedJourneyMinutes": 41,
  "actualJourneyMinutes": 45,
  "fareMatch": true,
  "estimatedFare": 30,
  "actualFare": 30,
  "overallRating": 4,
  "hasDriverFeedback": false,
  "comment": "Smooth ride"
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `userId` | string | yes | Checked by the handler (400). |
| `overallRating` | number 1-5 | yes | Checked by the handler (400). |
| `journeyId` | string | yes | |
| `journeyType` | `"bus" \| "metro" \| "auto" \| "pool" \| "walk"` | yes | |
| `origin` | string | yes | |
| `destination` | string | yes | |
| `routeAccuracy` | number 1-5 | yes | |
| `comfortRating` | number 1-5 | yes | |
| `waitTimeRating` | number 1-5 | yes | |
| `journeyTimeMatch` | boolean | yes | |
| `fareMatch` | boolean | yes | |
| `actualJourneyMinutes` | number | no | |
| `estimatedJourneyMinutes` | number | no | |
| `actualFare` | number | no | |
| `estimatedFare` | number | no | |
| `hasDriverFeedback` | boolean | no | Default false. |
| `driverId` | string | no | |
| `driverName` | string | no | |
| `driverPunctuality` | number 1-5 | no | |
| `driverBehavior` | number 1-5 | no | |
| `vehicleCondition` | number 1-5 | no | |
| `driverOverallRating` | number 1-5 | no | |
| `comment` | string | no | Max 500 chars. |

**Response 201**

```json
{
  "feedback": "6663...",
  "totalFeedbacks": 25,
  "newMilestone": {
    "milestone": 25,
    "coupon": { "code": "SAFARLINK25-9F3A1C2B", "discountPct": 25, "expiresAt": "2027-02-14T08:00:00.000Z" }
  },
  "nextMilestone": 50,
  "feedbacksUntilNext": 25
}
```

`feedback` is the new document's id. `newMilestone` is `null` when no milestone was crossed; `nextMilestone` is `null` after 100.

| Status | Body |
|---|---|
| 201 | Above |
| 400 | `{ "error": "userId and overallRating are required." }` |
| 500 | `{ "error": "<message>" }` (includes other missing required fields) |

### `GET /api/feedback/stats/:userId`

Public. Feedback stats, unused coupons and progress to the next milestone.

**Response 200**

```json
{
  "totalFeedbacks": 27,
  "earnedMilestones": [25],
  "availableCoupons": [
    { "code": "SAFARLINK25-9F3A1C2B", "discountPct": 25, "milestone": 25, "earned": "2026-11-14T08:00:00.000Z", "expiresAt": "2027-02-14T08:00:00.000Z", "used": false }
  ],
  "nextMilestone": 50,
  "feedbacksUntilNext": 23,
  "progressPct": 8,
  "averages": { "routeAccuracy": 4.11, "comfort": 3.9, "waitTime": 3.5, "fareMatchRate": 85, "timeMatchRate": 70 }
}
```

If the user has no stats yet, the response is `{ "totalFeedbacks": 0, "earnedMilestones": [], "availableCoupons": [], "nextMilestone": 25, "feedbacksUntilNext": 25, "progressPct": 0 }` (no `averages`).

| Status | Body |
|---|---|
| 200 | Above |
| 500 | `{ "error": "<message>" }` |

### `GET /api/feedback/route-accuracy`

Public. Aggregate feedback per `journeyType`, sorted by `avgRouteAccuracy` descending.

| Query | Type | Required | Notes |
|---|---|---|---|
| `origin` | string | no | Case-insensitive regex. |
| `destination` | string | no | Case-insensitive regex. |
| `journeyType` | string | no | Exact match. |

**Response 200**

```json
[
  { "_id": "metro", "avgRouteAccuracy": 4.3, "avgComfort": 4.1, "avgWaitTime": 3.8, "fareMatchRate": 0.9, "timeMatchRate": 0.75, "count": 12 }
]
```

Rates here are fractions 0-1 (unlike `/stats`, which uses percentages).

| Status | Body |
|---|---|
| 200 | Above |
| 500 | `{ "error": "<message>" }` |

### `POST /api/feedback/use-coupon`

Public. Redeem an available coupon (moved from `availableCoupons` to `usedCoupons`).

**Request body**

```json
{ "userId": "user_2abc", "code": "SAFARLINK25-9F3A1C2B" }
```

| Field | Type | Required |
|---|---|---|
| `userId` | string | yes |
| `code` | string | yes |

| Status | Body |
|---|---|
| 200 | `{ "success": true, "discountPct": 25 }` |
| 400 | `{ "error": "Coupon has expired." }` |
| 404 | `{ "error": "User not found." }` or `{ "error": "Coupon not found or already used." }` |
| 500 | `{ "error": "<message>" }` |

### `GET /api/feedback/history/:userId`

Public. The user's 20 most recent `JourneyFeedback` documents, newest first.

| Status | Body |
|---|---|
| 200 | `JourneyFeedback[]` |
| 500 | `{ "error": "<message>" }` |

---

# Socket.IO (port 5000)

Connect to `http://localhost:5000` with Socket.IO. No authentication; the server relays whatever payload the client sends and does not persist anything. Server-to-room broadcasts use `io.to(room)` (sender included) except `location_update`, which uses `socket.to(room)` (sender excluded).

## Rooms

| Room | Joined via | Purpose |
|---|---|---|
| `<rideId>` (raw id) | `join_ride` | Live driver location for a ride |
| `route:<routeId>` | `join_route_watch` | Incident alerts for a route |
| `auto:<autoId>` | `join_auto_room` | Shared-auto seat updates |

## Client to server events

| Event | Payload | Server action |
|---|---|---|
| `join_ride` | `rideId: string` | Join room `<rideId>`. |
| `update_location` | `{ rideId: string, lat: number, lng: number }` | Emit `location_update` to room `<rideId>` (excluding sender). |
| `join_route_watch` | `routeId: string` | Join `route:<routeId>`. |
| `leave_route_watch` | `routeId: string` | Leave `route:<routeId>`. |
| `report_incident` | `{ id, lat, lng, type, description, routeId, reportedBy, severity, createdAt }` (`lat`/`lng` numbers, rest strings) | Emit `incident_alert` to `route:<routeId>`. |
| `confirm_incident` | `{ incidentId: string, routeId: string }` | Emit `incident_confirmed` to `route:<routeId>`. |
| `resolve_incident` | `{ incidentId: string, routeId: string }` | Emit `incident_resolved` to `route:<routeId>`. |
| `join_auto_room` | `autoId: string` | Join `auto:<autoId>`. |
| `leave_auto_room` | `autoId: string` | Leave `auto:<autoId>`. |
| `auto_seat_update` | `{ autoId: string, availableSeats: number, status: string, passengers: any[] }` | Emit `auto_seats_changed` to `auto:<autoId>`. Sent by the client after a v2 book/cancel call. |
| `auto_departed` | `{ autoId: string }` | Emit `auto_has_departed` to `auto:<autoId>`. |

## Server to client events

| Event | Room | Payload |
|---|---|---|
| `location_update` | `<rideId>` | `{ rideId, lat, lng }` |
| `incident_alert` | `route:<routeId>` | Same object as `report_incident` |
| `incident_confirmed` | `route:<routeId>` | `{ incidentId, routeId }` |
| `incident_resolved` | `route:<routeId>` | `{ incidentId, routeId }` |
| `auto_seats_changed` | `auto:<autoId>` | `{ autoId, availableSeats, status, passengers }` |
| `auto_has_departed` | `auto:<autoId>` | `{ autoId }` |

REST handlers never emit socket events; reporting an incident over REST and over the socket are separate steps the client performs.

---

# AI service (port 8000)

FastAPI app ("Maps Buddy API"), interactive docs at `/docs`. Requires `GOOGLE_MAPS_API_KEY` and `GROQ_API_KEY` at startup. LLM: Groq `openai/gpt-oss-120b` (override with `GROQ_MODEL`); directions from Google Maps; weather from Open-Meteo (Pune).

Most endpoints take the same body:

```json
{ "query": "Shivajinagar to Hinjewadi" }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `query` | string | yes | Free text. Whitespace-only returns 400 `{ "detail": "Query must not be empty." }`. Missing returns 422. |

## Route and fare agents

### `POST /route`

Extract origin/destination from `query` with the LLM and return Google directions grouped by mode (Bus, Metro / Subway, Auto / Cab), annotated with current Pune weather. In heavy rain the Metro group is listed first and labelled `"Metro / Subway"` plus an umbrella emoji; walking steps over 100 m get a rain tag in `instruction`.

**Response 200** (`RouteAgentOutput`)

```json
{
  "origin": "Shivajinagar",
  "destination": "Hinjewadi",
  "transit_options": [
    {
      "mode": "Bus",
      "available": true,
      "routes": [
        {
          "route_number": 1,
          "total_distance": "18.4 km",
          "total_duration": "1 hour 5 mins",
          "origin": "Shivajinagar, Pune, Maharashtra, India",
          "destination": "Hinjewadi, Pune, Maharashtra, India",
          "steps": [
            {
              "step_number": 1,
              "instruction": "Bus towards Hinjewadi Phase 3",
              "distance": "17.9 km",
              "duration": "58 mins",
              "travel_mode": "TRANSIT",
              "transit_info": { "vehicle_type": "BUS", "line_name": "PMPML 228", "departure_stop": "Shivajinagar", "arrival_stop": "Hinjewadi Phase 1", "num_stops": 22 }
            }
          ]
        }
      ]
    }
  ],
  "weather_advisory": null,
  "is_raining": false,
  "rain_probability_pct": 0.0,
  "weather_description": "Clear sky"
}
```

| Field | Type | Notes |
|---|---|---|
| `origin`, `destination` | string | As extracted from the query. |
| `transit_options[].mode` | string | Mode label. |
| `transit_options[].available` | boolean | At least one route found. |
| `transit_options[].routes[]` | `DetailedRoute` | `route_number` int, `total_distance` str, `total_duration` str, `origin` str, `destination` str (full addresses), `steps[]`. |
| `steps[]` | `RouteStep` | `step_number` int, `instruction` str, `distance` str, `duration` str, `travel_mode` (`WALKING` / `TRANSIT` / `DRIVING`), `transit_info` (`TransitInfo` or null). |
| `transit_info` | `TransitInfo` | `vehicle_type` str, `line_name` str, `departure_stop` str, `arrival_stop` str, `num_stops` int. |
| `weather_advisory` | string or null | Monsoon advisory. |
| `is_raining` | boolean | Default false. |
| `rain_probability_pct` | number | Default 0.0. |
| `weather_description` | string | Default `"Clear"`. |

Status codes: 200, 400, 422, 502.

### `POST /route/export`

Run the route agent and return the result as a PDF itinerary.

**Response 200**: `application/pdf` attachment named `<slugified query, max 60 chars>.pdf` (or `route.pdf`). The file is also written to `chatbot/exports/output/`.

Status codes: 200, 400, 422, 502.

### `POST /fare`

Compare estimated fares across all route alternatives for Bus, Metro / Subway and Auto / Cab. Uses Google's fare when present (`fare_source: "api"`), otherwise base + per-km tables (bus 10 + 0.8/km, metro 10 + 1.5/km, auto 15 + 8.3/km).

**Response 200** (`FareComparisonOutput`)

```json
{
  "origin": "Shivajinagar",
  "destination": "Hinjewadi",
  "ranked_by_cost": [ { "mode": "Bus", "route_number": 1, "distance_km": 18.4, "duration_minutes": 65, "estimated_fare_inr": 24.72, "actual_fare": null, "origin": "Shivajinagar, Pune, ...", "destination": "Hinjewadi, Pune, ...", "fare_source": "estimated" } ],
  "ranked_by_speed": [ "...FareRoute..." ],
  "cheapest": { "...": "FareRoute" },
  "fastest": { "...": "FareRoute" },
  "best_value": { "...": "FareRoute" }
}
```

| `FareRoute` field | Type | Notes |
|---|---|---|
| `mode` | string | `"Bus"`, `"Metro / Subway"`, `"Auto / Cab"` (or `"N/A"` when nothing found). |
| `route_number` | int | Alternative index (0 when nothing found). |
| `distance_km` | float | |
| `duration_minutes` | int | |
| `estimated_fare_inr` | float | |
| `actual_fare` | string or null | Google fare text. |
| `origin`, `destination` | string | |
| `fare_source` | string | `"api"`, `"estimated"`, or `"none"` (no routes). |

`best_value` is the lowest fare per minute. If no routes exist, every field holds a single placeholder `FareRoute` with zeros.

Status codes: 200, 400, 422, 502.

### `POST /agent`

Run the route agent, fare agent and buddy in parallel.

**Response 200**

```json
{
  "query": "Shivajinagar to Hinjewadi",
  "routes": { "...": "RouteAgentOutput" },
  "fares": { "...": "FareComparisonOutput" },
  "buddy": { "...": "see POST /buddy" }
}
```

Status codes: 200, 400, 422, 502. Used by the WhatsApp bot.

## Assistants

### `POST /buddy`

Classify the query as `route`, `fare` or `general`, then dispatch. General queries go to a ReAct agent with Google Maps tools (places, geocoding, reverse geocoding, place details, nearby search, distance matrix, waypoints, timezone, elevation, travel-cost estimate).

**Response 200**, one of:

```json
{ "type": "route", "data": { "...": "RouteAgentOutput" } }
```

```json
{ "type": "fare", "data": { "...": "FareComparisonOutput" } }
```

```json
{ "type": "general", "answer": "The nearest metro station is ..." }
```

Status codes: 200, 400, 422, 502.

### `POST /app-assistant`

Answer questions about the SafarLink app or urban travel in India; politely refuses off-topic queries.

**Response 200**

```json
{ "answer": "To report an incident, open Live Tracking and tap Report Incident ...", "topic_allowed": true }
```

| Field | Type | Notes |
|---|---|---|
| `answer` | string | Fixed refusal text when `topic_allowed` is false. |
| `topic_allowed` | boolean | |

Status codes: 200, 400, 422, 502.

## Booking

### `POST /book`

**Mock** booking of a multi-modal transit journey: fills in missing segment fares, "charges" payment and returns a confirmed e-ticket. If `phone` is set, also sends the ticket through the WhatsApp Cloud API (best-effort, no-op if not configured).

**Request body** (`BookingRequest`)

```json
{
  "origin": "Swargate",
  "destination": "Shivajinagar",
  "route_type": "cheapest",
  "transit_segments": [
    { "mode": "Metro / Subway", "line_name": "Purple Line", "from_stop": "Swargate", "to_stop": "Shivajinagar", "num_stops": 6, "fare_inr": 0 }
  ],
  "passenger_name": "Asha",
  "phone": "919811111111",
  "estimated_fare_inr": 0
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `origin` | string | yes | |
| `destination` | string | yes | |
| `route_type` | string | yes | Intended `fastest` / `cheapest` / `safest`; not validated. |
| `transit_segments` | `BookingSegment[]` | yes | May be empty. |
| `transit_segments[].mode` | string | yes | Bus, Metro / Subway, Train, Tram, ... |
| `transit_segments[].line_name` | string | yes | |
| `transit_segments[].from_stop` | string | yes | |
| `transit_segments[].to_stop` | string | yes | |
| `transit_segments[].num_stops` | int | yes | |
| `transit_segments[].fare_inr` | float | yes | If <= 0, replaced by a mode default (bus 15, metro 30, train 25, tram 10, driving/walking 0, other 20). |
| `passenger_name` | string | no | Default `"SafarLink User"`. |
| `phone` | string or null | no | Default null. |
| `estimated_fare_inr` | float | no | Default 0. If > 0 it becomes the total; otherwise the segment sum (minimum 25). |

**Response 200** (`BookingResult`)

```json
{
  "ticket_id": "2f1c7d1e-5a0b-4c55-9a52-1f0e8c3b6d77",
  "pnr": "XK7F2Q",
  "booking_time": "14 Nov 2026, 08:15 AM UTC",
  "passenger_name": "Asha",
  "phone": "919811111111",
  "origin": "Swargate",
  "destination": "Shivajinagar",
  "route_type": "cheapest",
  "segments": [ { "mode": "Metro / Subway", "line_name": "Purple Line", "from_stop": "Swargate", "to_stop": "Shivajinagar", "num_stops": 6, "fare_inr": 30.0 } ],
  "total_fare_inr": 30.0,
  "payment_id": "PAY-1A2B3C4D",
  "payment_status": "SUCCESS",
  "status": "CONFIRMED",
  "qr_data": "https://api.qrserver.com/v1/create-qr-code/?data=SAFARLINK%7CPNR%3AXK7F2Q%7CSwargate%7CShivajinagar&size=140x140&margin=6&color=07503E"
}
```

`qr_data` is set only when a segment's mode is metro / subway; otherwise null.

Status codes: 200, 422, 502.

## Utility

### `GET /weather`

Current Pune weather from Open-Meteo. On any error it returns a dry fallback (30 C, clear sky).

**Response 200** (`WeatherData`)

```json
{
  "temperature_c": 27.4,
  "rain_probability_pct": 70.0,
  "precipitation_mm": 1.2,
  "weather_code": 63,
  "weather_description": "Moderate rain",
  "is_raining": true,
  "is_heavy_rain": false,
  "monsoon_advisory": "Light rain in Pune. ... (prefixed with a rain emoji)"
}
```

### `GET /config`

Returns the server's Google Maps key for the bundled frontend.

```json
{ "maps_key": "<GOOGLE_MAPS_API_KEY>" }
```

### `GET /health`

```json
{ "status": "healthy" }
```

### `GET /`

Serves `chatbot/frontend/index.html` (`text/html`).

## WhatsApp Cloud API webhook

Meta WhatsApp Cloud API integration in `chatbot/bot.py` (separate from the whatsapp-web.js bot below). Uses `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN` (default `route_bot_verify`).

### `GET /whatsapp`

Webhook verification handshake.

| Query | Required | Notes |
|---|---|---|
| `hub.mode` | yes | Must be `subscribe`. |
| `hub.verify_token` | yes | Must equal `WHATSAPP_VERIFY_TOKEN`. |
| `hub.challenge` | yes | Echoed back. |

| Status | Body (`text/plain`) |
|---|---|
| 200 | the `hub.challenge` value |
| 403 | `Forbidden` |

### `POST /whatsapp`

Incoming message webhook (Meta payload: `entry[0].changes[0].value.messages[0]`). `hi`, `hello`, `help`, `start`, `/start` reply with help text; any other text runs the route agent and replies with a formatted summary (first route per mode, up to 5 steps).

**Response 200**: one of `{ "status": "no_message" }`, `{ "status": "non_text" }`, `{ "status": "help_sent" }`, `{ "status": "ok" }`. Processing errors are caught, logged, and still return `{ "status": "ok" }`.

---

# WhatsApp bot (port 3001)

`Whatsapp bot/index.js` drives a WhatsApp Web session (whatsapp-web.js, QR login) and exposes one HTTP endpoint. It calls the AI service at `CHATBOT_URL` (default `http://localhost:8000`).

### `POST /notify`

Public. Send a WhatsApp text message from the linked account. Called by the Core API after a pool-ride booking.

**Request body**

```json
{ "phone": "+91 98111 11111", "message": "*SafarLink Pool Ride Confirmed!* ..." }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `phone` | string | yes | Non-digits stripped; `91` prepended if the result does not start with `91`; sent to `<digits>@c.us`. |
| `message` | string | yes | Sent as-is (WhatsApp markdown allowed). |

| Status | Body |
|---|---|
| 200 | `{ "success": true }` |
| 400 | `{ "error": "Phone and message are required" }` |
| 500 | `{ "error": "<message>" }` (e.g. client not ready) |

## Chat commands

Per-user state is kept in memory with `phase` = `idle` / `route_selection` / `booking_confirm`. Commands are case-insensitive.

| Message | Valid in | Behaviour |
|---|---|---|
| `hi`, `hello`, `hey`, `hii`, `helo`, `start`, `namaste` | any | Reset session; send welcome message. |
| `help` | any | Send command list. |
| any other text | any (falls through) | Call AI `POST /agent`; reply with up to 3 numbered, de-duplicated options (Fastest, Cheapest, Best Value from `fares`); phase becomes `route_selection`. |
| `1`, `2`, `3` | `route_selection` | Select option; show summary; phase becomes `booking_confirm`. Out-of-range index asks again. |
| `back` | `booking_confirm` | Return to `route_selection` and re-send the options. |
| `pay` | `booking_confirm` | Call AI `POST /book` (passenger "WhatsApp User", phone from sender id, one segment built from the chosen fare), reply with PNR/payment id, then send a generated PDF e-ticket. Session resets to `idle`. |
| `pdf` | any, after a query | Call AI `POST /route/export` with the last query and send the PDF itinerary. |

Outside the listed phase, `1`/`2`/`3`, `back` and `pay` are treated as a new travel query.

---

# Data models (MongoDB)

Database default: `mongodb://127.0.0.1:27017/safarlink` (`MONGO_URI`). "timestamps" means Mongoose adds `createdAt` and `updatedAt`.

### User (`users`)

timestamps.

| Field | Type | Required | Default / enum |
|---|---|---|---|
| `clerkId` | String | yes | unique |
| `email` | String | yes | |
| `name` | String | no | |
| `role` | String | no | enum `user`, `driver`; default `user` |
| `isDriverMode` | Boolean | no | `false` |
| `gender` | String | no | |
| `emergencyContact` | String | no | |

(Swagger lists `role: admin` and `isVerifiedDriver`; neither exists in the model.)

### Ride (`rides`)

| Field | Type | Required | Default / enum |
|---|---|---|---|
| `driverId` | String | yes | |
| `driverName` | String | yes | |
| `vehicleType` | String | yes | enum `car`, `bike`, `scooter` |
| `from` | String | yes | |
| `to` | String | yes | |
| `departureTime` | Date | yes | |
| `availableSeats` | Number | yes | min 1, max 6 |
| `costPerSeat` | Number | no | `0` |
| `womenOnly` | Boolean | no | `false` |
| `status` | String | no | enum `active`, `full`, `completed`, `cancelled`; default `active` |
| `riders` | [String] | no | `[]` |
| `createdAt` | Date | no | `Date.now` |

### RideRequest (`riderequests`)

| Field | Type | Required | Default / enum |
|---|---|---|---|
| `userId` | String | yes | |
| `userName` | String | yes | |
| `from` | String | yes | |
| `to` | String | yes | |
| `status` | String | no | enum `pending`, `accepted`, `cancelled`; default `pending` |
| `createdAt` | Date | no | `Date.now` |

### SharedAuto (`sharedautos`)

timestamps.

| Field | Type | Required | Default / enum |
|---|---|---|---|
| `driverId` | String | yes | |
| `driverName` | String | yes | |
| `driverPhone` | String | yes | |
| `vehicleNumber` | String | no | `MH 12 KM 7777` |
| `rating` | Number | no | `4.6` |
| `from` | String | yes | |
| `to` | String | yes | |
| `farePerSeat` | Number | no | `15` |
| `estimatedMinutes` | Number | no | `12` |
| `distanceKm` | Number | no | `2.8` |
| `totalSeats` | Number | no | `3` |
| `availableSeats` | Number | no | `3` |
| `passengers` | [Passenger] | no | `[]` |
| `status` | String | no | enum `waiting`, `full`, `departed`, `completed`; default `waiting` |
| `departsAt` | Date | no | `null` |

Passenger (no `_id`): `userId` String (required), `userName` String (required), `bookedAt` Date (default now).

### PoolRide (`poolrides`)

| Field | Type | Required | Default / enum |
|---|---|---|---|
| `hostId` | String | yes | |
| `hostName` | String | yes | |
| `hostPhone` | String | yes | |
| `vehicleType` | String | yes | enum `Bike`, `Car`, `Scooter` |
| `vehicleDetails` | String | yes | |
| `from` | String | yes | |
| `to` | String | yes | |
| `departureTime` | Date | yes | |
| `totalSeats` | Number | yes | min 1, max 6 |
| `availableSeats` | Number | yes | |
| `farePerSeat` | Number | yes | min 0 |
| `paymentDetails` | String | yes | |
| `riders` | [PoolPassenger] | no | `[]` |
| `status` | String | no | enum `active`, `full`, `departed`, `cancelled`; default `active` |
| `createdAt` | Date | no | `Date.now` |

PoolPassenger (no `_id`): `userId`, `userName`, `userPhone` String (all required), `bookedAt` Date (default now), `advancePaid` Number (required).

### Incident (`incidents`)

timestamps. TTL index: documents are deleted when `expiresAt` passes.

| Field | Type | Required | Default / enum |
|---|---|---|---|
| `lat` | Number | yes | |
| `lng` | Number | yes | |
| `type` | String | no | enum `road_blocked`, `accident`, `waterlogging`, `police_naka`, `oil_spill`, `other`; default `other` |
| `description` | String | no | `""` |
| `routeId` | String | yes | |
| `reportedBy` | String | yes | |
| `confirmedBy` | [String] | no | `[]` |
| `severity` | String | no | enum `low`, `medium`, `high`; default `medium` |
| `active` | Boolean | no | `true` |
| `expiresAt` | Date | no | now + 90 min |

### JourneyFeedback (`journeyfeedbacks`)

| Field | Type | Required | Default / constraints |
|---|---|---|---|
| `userId` | String | yes | indexed |
| `journeyId` | String | yes | |
| `journeyType` | String | yes | enum `bus`, `metro`, `auto`, `pool`, `walk` |
| `origin` | String | yes | |
| `destination` | String | yes | |
| `routeAccuracy` | Number | yes | 1-5 |
| `comfortRating` | Number | yes | 1-5 |
| `waitTimeRating` | Number | yes | 1-5 |
| `journeyTimeMatch` | Boolean | yes | |
| `actualJourneyMinutes` | Number | no | |
| `estimatedJourneyMinutes` | Number | no | |
| `fareMatch` | Boolean | yes | |
| `actualFare` | Number | no | |
| `estimatedFare` | Number | no | |
| `overallRating` | Number | yes | 1-5 |
| `hasDriverFeedback` | Boolean | no | `false` |
| `driverId` | String | no | |
| `driverName` | String | no | |
| `driverPunctuality` | Number | no | 1-5 |
| `driverBehavior` | Number | no | 1-5 |
| `vehicleCondition` | Number | no | 1-5 |
| `driverOverallRating` | Number | no | 1-5 |
| `comment` | String | no | max length 500 |
| `createdAt` | Date | no | `Date.now` |

### UserFeedbackStats (`userfeedbackstats`)

| Field | Type | Required | Default |
|---|---|---|---|
| `userId` | String | yes | unique, indexed |
| `totalFeedbacks` | Number | no | `0` |
| `earnedMilestones` | [Number] | no | `[]` |
| `availableCoupons` | [Coupon] | no | `[]` |
| `usedCoupons` | [Coupon] | no | `[]` |
| `routeAccuracySum` | Number | no | `0` |
| `comfortSum` | Number | no | `0` |
| `waitTimeSum` | Number | no | `0` |
| `fareMatchCount` | Number | no | `0` |
| `timeMatchCount` | Number | no | `0` |
| `updatedAt` | Date | no | `Date.now` |

Coupon (no `_id`): `code` String (required), `discountPct` Number (required), `milestone` Number (required), `earned` Date (default now), `expiresAt` Date (required), `used` Boolean (default false).

Constants: `LOYALTY_MILESTONES = [25, 50, 75, 100]`, `MILESTONE_DISCOUNT_PCT = 25`.
