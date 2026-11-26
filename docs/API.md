# SafarLink API Reference

SafarLink is made of three HTTP services plus a Socket.IO channel. This document is derived directly from the source code; every field listed is read or written by the code.

| Service | Source | Default base URL |
|---|---|---|
| Core API (Express + MongoDB + Socket.IO) | `server/` | `http://localhost:5000` (`PORT` env) |
| AI service (FastAPI) | `chatbot/` | `http://localhost:8000` |
| WhatsApp bot notification API (Express + whatsapp-web.js) | `Whatsapp bot/` | `http://localhost:3001` (`PORT` env) |

## Conventions

**Authentication (Core API).** Endpoints marked 🔒 need

```
Authorization: Bearer <Clerk session token>
```

`@clerk/express` verifies the token and the server sets `req.userId`. That id, and only that id, becomes the owner id (`clerkId`, `driverId`, `userId`, `hostId`, `reportedBy`); any `userId`-style field in a body or path is ignored. A missing or invalid token yields:

```json
HTTP 401
{ "error": "Unauthenticated" }
```

Acting on someone else's resource yields `403 { "error": "Forbidden" }`. Endpoints without 🔒 are public and read-only.

**AI service and WhatsApp bot** have no authentication.

**Errors.**

- Core API: every error is JSON `{ "error": "<message>" }`. Invalid input (bad types, out-of-range values, malformed ObjectIds) returns **400** with the offending fields:

  ```json
  { "error": "Invalid request", "issues": [ { "path": "lat", "message": "Invalid input: expected number, received string" } ] }
  ```

  Business-rule conflicts (no seats, already booked, confirming your own report) return **409**. Anything unexpected returns 500.
- AI service: `HTTPException`s return `{ "detail": "..." }` (400 for an empty `query`). Pydantic body validation failures return FastAPI's standard **422**. Any other unhandled exception (Groq, Google Maps, etc.) returns **502** `{ "detail": "Upstream service error: <ExceptionClassName>" }`.
- All Mongo documents in responses include `_id` (ObjectId string) and `__v`.

**CORS.** The API server and the AI service only allow the origins in `CORS_ORIGINS` (default `http://localhost:5173`). The WhatsApp bot's `/notify` is server-to-server and protected by `x-notify-token`.

## Table of contents

- [Core API (port 5000)](#core-api-port-5000)
  - [System](#system)
    - [`POST /api/demo/guest` (guest login)](#post-apidemoguest)
  - [Users](#users)
  - [Routes (journey planning)](#routes-journey-planning)
  - [Rides (driver-posted rides)](#rides-driver-posted-rides)
  - [Shared autos](#shared-autos)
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

Swagger UI is served at `GET /api-docs`. It only covers `/api/users/*`, `/api/routes`, and `/api/rides`, and its schemas are partly out of date (see the notes in [Data models](#data-models-mongodb)).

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

### `POST /api/demo/guest`

Public (no token). One-click guest login for the hosted demo: creates a throwaway Clerk user (`guest_<8 hex>`, `publicMetadata.guest = true`) and returns a one-time sign-in ticket (valid 300 s) for the client to exchange with Clerk. Guests older than 24 hours are deleted, with their MongoDB data (autos, pool rides, incident reports, feedback, seats on others' rides; payment records keep only ids and amounts), by a sweep at server start and hourly. Rate limit: 5 per IP per hour (`POST` only; behind a proxy, set `TRUST_PROXY` so the IP is the visitor's).

Request: no body.

| Status | Body |
|---|---|
| `201` | `{ "ticket": "<clerk sign-in token>" }` |
| `404` | `{ "error": "Not found" }` when `DEMO_MODE` is not `true` |
| `503` | `{ "error": "Demo login is unavailable right now" }` when Clerk rejects the request |
| `429` | rate-limit error after 5 requests per IP per hour |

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

## Shared autos

A driver starts filling an auto; riders book seats; the driver departs. Every seat change is pushed over Socket.IO to room `auto:<id>` (`auto_seats_changed`, `auto_has_departed`). Mounted at `/api/shared-autos`; the old `/api/shared-autos/v2` path is an alias for one release. Demo autos come from the seed script (`pnpm -C server seed`), not from code.

### `GET /api/shared-autos/available`

Public. Open autos (`waiting` or `full`), newest first.

| Query | Type | Required | Notes |
|---|---|---|---|
| `from` | string | no | Case-insensitive substring. |
| `to` | string | no | Case-insensitive substring. |

### `GET /api/shared-autos/mine`

🔒 The signed-in driver's open auto, or `null`.

### `GET /api/shared-autos/:id`

Public. One `SharedAuto`. `400` on a malformed id, `404` if missing.

### `POST /api/shared-autos`

🔒 The signed-in user starts filling an auto as its driver. A driver can have only one open auto (`409` otherwise).

```json
{ "driverName": "Sunil", "driverPhone": "+91 90000 00001", "vehicleNumber": "MH 12 AB 1234", "from": "Bibwewadi", "to": "Swargate", "farePerSeat": 15, "estimatedMinutes": 12, "distanceKm": 2.8, "totalSeats": 3 }
```

`totalSeats` is 1–6; `driverPhone` is any Indian mobile format. Returns `201` with the `SharedAuto` (`availableSeats = totalSeats`, `status: "waiting"`).

### `POST /api/shared-autos/:id/book`

🔒 Take one seat for the signed-in user. Body: `{ "userName": "Ravi" }`. The seat is taken with a single conditional update, so concurrent bookings never oversell. The last seat flips `status` to `full`.

| Status | Body |
|---|---|
| 200 | Updated `SharedAuto` |
| 400 | Malformed id or missing `userName` |
| 401 | Not signed in |
| 404 | `{ "error": "Auto not found" }` |
| 409 | `No seats available`, `Already booked`, `You drive this auto` or `This auto has already left` |

### `POST /api/shared-autos/:id/cancel`

🔒 Give the signed-in user's seat back (`status` returns to `waiting`).

| Status | Body |
|---|---|
| 200 | Updated `SharedAuto` |
| 404 | `Auto not found` or `Booking not found for this user` |
| 409 | `Auto already departed. You can no longer cancel.` |

### `POST /api/shared-autos/:id/depart`

🔒 The driver marks the auto `departed` (`departsAt = now`). `403` for anyone but the driver; `409` if already departed.

## Incidents

Incidents auto-expire 90 minutes after creation (TTL index on `expiresAt`). Each stores a GeoJSON point (`geo`) for distance queries.

### `POST /api/incidents`

🔒 Report an incident. `reportedBy` is the signed-in user.

**Request body**

```json
{ "lat": 18.5018, "lng": 73.8636, "type": "waterlogging", "description": "Knee-deep water under the flyover", "routeId": "Swargate|Hinjewadi", "severity": "medium" }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `lat` | number -90..90 | yes | |
| `lng` | number -180..180 | yes | |
| `type` | `"road_blocked" \| "accident" \| "waterlogging" \| "police_naka" \| "oil_spill" \| "other"` | yes | |
| `description` | string ≤ 500 | no | Default `""`. |
| `routeId` | string | no | Default `"global"`. |
| `severity` | `"low" \| "medium" \| "high"` | no | Default `"medium"`. |

| Status | Body |
|---|---|
| 201 | Created `Incident` |
| 400 | Invalid input |
| 401 | Not signed in |

### `GET /api/incidents`

Public. Active, unexpired incidents: newest first, or nearest first when `near` is given.

| Query | Type | Required | Notes |
|---|---|---|---|
| `routeId` | string | no | Exact match. |
| `near` | `lat,lng` | no | Only incidents within `radiusM` of this point. |
| `radiusM` | number ≤ 50000 | no | Default 2000. |

### `POST /api/incidents/:id/confirm`

🔒 Another rider confirms the incident (each user counts once). Severity escalates to `"high"` after **2** confirmations.

| Status | Body |
|---|---|
| 200 | Updated `Incident` |
| 400 | Malformed id |
| 404 | `{ "error": "Incident not found" }` |
| 409 | `{ "error": "You can't confirm your own report" }` |

### `DELETE /api/incidents/:id`

🔒 The reporter marks the incident resolved (`active: false`).

| Status | Body |
|---|---|
| 200 | `{ "ok": true }` |
| 403 | Not the reporter |
| 404 | `{ "error": "Incident not found" }` |

## Pool rides

### `GET /api/pool-rides`

Public. Upcoming rides with free seats (`status: "active"`, `availableSeats > 0`, departure in the future), soonest first.

| Query | Type | Required | Notes |
|---|---|---|---|
| `from` | string | no | Case-insensitive substring. |
| `to` | string | no | Case-insensitive substring. |
| `vehicleType` | `"Bike" \| "Car" \| "Scooter" \| "All"` | no | `"All"` disables the filter. |
| `womenOnly` | `"true"` | no | Only rides the host marked women-only. |

### `POST /api/pool-rides`

🔒 Host a ride. `hostId` is the signed-in user.

```json
{ "hostName": "Neha", "hostPhone": "+91 98000 00000", "vehicleType": "Car", "vehicleDetails": "Swift, MH 12 AB 1234", "from": "Wakad", "to": "Hinjewadi Phase 1", "departureTime": "2026-11-14T18:00:00.000Z", "totalSeats": 3, "farePerSeat": 60, "paymentDetails": "neha@upi", "womenOnly": false }
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `hostName` | string | yes | |
| `hostPhone` | Indian mobile | yes | Any format; stored as 10 digits. |
| `vehicleType` | `"Bike" \| "Car" \| "Scooter"` | yes | |
| `vehicleDetails`, `from`, `to`, `paymentDetails` | string | yes | |
| `departureTime` | ISO date | yes | Between now and 24 h from now. |
| `totalSeats` | integer 1–6 | yes | Also sets `availableSeats`. |
| `farePerSeat` | number ≥ 0 | yes | |
| `womenOnly` | boolean | no | Default false. |

| Status | Body |
|---|---|
| 201 | Created `PoolRide` |
| 400 | Invalid input |
| 401 | Not signed in |

### `POST /api/pool-rides/:id/book`

🔒 Idempotent (`Idempotency-Key` header). **Holds** one seat for the signed-in user for 10 minutes and opens a Razorpay **test-mode** order for the 10% advance. The seat is confirmed, and WhatsApp messages are sent, only after the payment is verified (`POST /api/payments/verify` or the webhook). Unpaid holds expire and their seats come back.

```json
{ "userName": "Asha", "userPhone": "+91 98111 11111" }
```

**Response 201**

```json
{
  "ride": { "_id": "6662...", "availableSeats": 2, "riders": [ { "userId": "user_2abc", "status": "held", "holdExpiresAt": "2026-11-25T10:10:00.000Z", "advancePaise": 1200, "paymentId": "6663..." } ] },
  "holdExpiresAt": "2026-11-25T10:10:00.000Z",
  "checkout": { "keyId": "rzp_test_xxx", "orderId": "order_Nx...", "amountPaise": 1200, "currency": "INR" }
}
```

Pass `checkout` to Razorpay Checkout. An advance under ₹1 (free or very cheap rides) is waived: the seat is confirmed immediately and `checkout` is `null`.

| Status | Body |
|---|---|
| 201 | Above |
| 400 | Invalid input (e.g. not an Indian mobile number) |
| 401 | Not signed in |
| 404 | `Ride not found` |
| 409 | `No seats available`, `You have already booked this ride`, `You can't book your own ride` or `This ride has already left` |
| 502 | The payment provider rejected the order (the seat is released) |
| 503 | `Payments are not configured` (no Razorpay keys) |

### `POST /api/pool-rides/:id/cancel`

🔒 Give the signed-in user's seat back. A held seat is simply released. A confirmed seat's advance is refunded exactly once: the payment is claimed `paid → refunding` before Razorpay is called and becomes `refunded` only when Razorpay confirms. If Razorpay fails (or the server stops mid-call), the payment stays `refunding` and a background sweep retries every minute until it goes through. Rider and host are notified.

| Status | Body |
|---|---|
| 200 | `{ ride: PoolRide, refund: "none" \| "done" \| "pending" }` |
| 404 | `Ride not found` or `Booking not found for this user` |
| 409 | `This ride has already left. You can no longer cancel.` |

## Payments

Razorpay in **test mode** only: no real money moves. Live keys (`rzp_live_…`) are refused unless `PAYMENTS_ALLOW_LIVE=true`. Amounts are integers in paise. A payment is confirmed by whichever arrives first, the checkout callback or the webhook; the other is a no-op. A payment captured after its hold expired is refunded automatically instead of double-booking the seat.

### `POST /api/payments/verify`

🔒 Called by the client after Razorpay Checkout succeeds.

```json
{ "orderId": "order_Nx...", "paymentId": "pay_Nx...", "signature": "<razorpay_signature>" }
```

The signature must equal `HMAC_SHA256(orderId + "|" + paymentId, RAZORPAY_KEY_SECRET)`.

| Status | Body |
|---|---|
| 200 | `{ payment: Payment, ride: PoolRide }` (`payment.status` is `paid`, or `refunded` if the hold had expired) |
| 400 | `Payment signature is invalid` |
| 404 | No such order for this user |
| 503 | Payments are not configured |

### `POST /api/payments/webhook`

Razorpay → server. No Clerk auth; the `X-Razorpay-Signature` header must equal `HMAC_SHA256(raw body, RAZORPAY_WEBHOOK_SECRET)` (`400` otherwise). Handles `payment.captured` (confirm). `payment.failed` is only recorded on the payment's history: Razorpay lets the rider retry in the same checkout, so the hold stays until it is paid or expires. Events for unknown orders and other event types return `200 { ignored: true }` so Razorpay stops retrying. Replays are harmless.

### `GET /api/payments/mine`

🔒 The signed-in user's 50 most recent payments, newest first.

## Feedback and loyalty

Loyalty milestones are at 25, 50, 75 and 100 feedbacks; each mints one 25%-off coupon (`SAFARLINK<milestone>-<8 hex chars>`) valid for 3 months. Minting is guarded so a milestone can never produce two coupons.

### `POST /api/feedback/journey`

🔒 Submit journey feedback for the signed-in user, update their stats (atomic counters), and possibly mint a coupon. Unknown fields are dropped.

**Request body**

```json
{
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
| `overallRating` | number 1-5 | yes | |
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
| 400 | Invalid input |
| 401 | Not signed in |

### `GET /api/feedback/stats/me`

🔒 The signed-in user's feedback stats, unused coupons and progress to the next milestone.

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

🔒 Redeem one of the signed-in user's coupons (moved from `availableCoupons` to `usedCoupons`). A conditional update guarantees a coupon is redeemed at most once, even under concurrent requests.

```json
{ "code": "SAFARLINK25-9F3A1C2B" }
```

| Status | Body |
|---|---|
| 200 | `{ "success": true, "discountPct": 25 }` |
| 400 | `{ "error": "Coupon has expired." }` |
| 401 | Not signed in |
| 404 | `{ "error": "Coupon not found or already used." }` |

### `GET /api/feedback/history/me`

🔒 The signed-in user's 20 most recent `JourneyFeedback` documents, newest first.

### `GET /api/feedback/wall`

Public. The 20 most recent `JourneyFeedback` documents from everyone, newest first, **without** `userId`. Each item has `isOwn: true` when it belongs to the signed-in caller.

---

# Socket.IO (port 5000)

Connect to `http://localhost:5000` with Socket.IO and pass the Clerk session token in the handshake:

```js
io(SERVER_URL, { auth: (cb) => getToken().then((token) => cb({ token })) })
```

A missing or invalid token fails the connection with `connect_error` "Unauthenticated". State lives in MongoDB; sockets only fan out changes, so a client that reconnects re-fetches over REST.

## Client to server events

| Event | Payload | Server action |
|---|---|---|
| `join_ride` | `rideId: string` | Join room `<rideId>`. |
| `update_location` | `{ rideId: string, lat: number, lng: number }` | Emit `location_update` to `<rideId>` (excluding the sender), **only if** the sender drives that `Ride`, `PoolRide` or `SharedAuto`. Otherwise dropped. |
| `join_route_watch` / `leave_route_watch` | `routeId: string` | Join / leave `route:<routeId>`. |
| `join_auto_room` / `leave_auto_room` | `autoId: string` | Join / leave `auto:<autoId>`. |

Any other client event is ignored.

## Server to client events

| Event | Room | Payload | Sent after |
|---|---|---|---|
| `location_update` | `<rideId>` | `{ rideId, lat, lng }` | The driver's `update_location` |
| `incident_alert` | `route:<routeId>` | `{ id, lat, lng, type, description, routeId, severity, createdAt }` (`id` = the incident's `_id`) | `POST /api/incidents` |
| `incident_confirmed` | `route:<routeId>` | `{ incidentId, routeId }` | `POST /api/incidents/:id/confirm` |
| `incident_resolved` | `route:<routeId>` | `{ incidentId, routeId }` | `DELETE /api/incidents/:id` |
| `auto_seats_changed` | `auto:<autoId>` | `{ autoId, availableSeats, status, passengers }` | Shared-auto book or cancel |
| `auto_has_departed` | `auto:<autoId>` | `{ autoId }` | Shared-auto depart |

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

Run the trip planner on `query` and return its routes grouped by mode (Bus, Metro / Subway, Auto / Cab). `origin` and `destination` are the resolved place names (inside Pune); weather is taken at the origin. A route is filed under the mode it really uses (a "subway" request that Google answers with buses is listed as Bus). In heavy rain the Metro group is listed first and labelled `"Metro / Subway"` plus an umbrella emoji; walking steps over 100 m get a rain tag in `instruction`.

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

### `POST /v2/plan`

The trip planner's own response (one LangGraph run; see ARCHITECTURE.md → AI agent design).

```json
{
  "status": "ok",
  "query": "Shivajinagar to Swargate, cheapest",
  "request": { "intent": "trip", "origin": "Shivajinagar", "destination": "Swargate", "optimise": "cost", "...": "TripRequest" },
  "origin": { "name": "Shivajinagar", "address": "Shivajinagar, Pune, Maharashtra, India", "lat": 18.5303, "lng": 73.8499 },
  "destination": { "...": "Place" },
  "options": [ { "candidate": { "mode": "metro", "fare_inr": 10, "duration_s": 1440, "...": "Candidate" }, "score": 0.1, "labels": ["recommended"], "reasons": ["mode=metro", "fare_inr=10", "duration_min=24"] } ],
  "explanation": "Take the metro: about 24 min for ₹10.",
  "explanation_source": "llm",
  "clarify": null,
  "answer": null,
  "modes_unavailable": [],
  "weather": { "...": "WeatherData" },
  "trace": [ { "node": "parse", "ms": 950.2, "llm_calls": 1, "google_calls": 0 } ]
}
```

`status` is `ok`, `clarify` (`clarify` holds the question, e.g. "Which 'Station' do you mean: …?"), `places` (`answer` from the Maps-tools agent) or `refused` (off-topic or prompt injection; no Google calls are made).

### `POST /agent`

The original combined shape, now produced from one planner run instead of three agents. `routes`, `fares` and `buddy` are unchanged; a new optional `planner` key carries `{status, explanation, explanation_source, recommended_mode, clarify, modes_unavailable}`. When the planner asks a question, `transit_options` is empty and `buddy` is `{ "type": "clarify", "answer": "<question>" }`.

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

Answer questions about using SafarLink from its own docs (rider FAQ + architecture), citing them; refuses off-topic and injection requests.

**Response 200**

```json
{
  "answer": "Open your booking and tap Cancel; the 10% advance is refunded once [1].",
  "topic_allowed": true,
  "sources": [ { "n": 1, "title": "Cancelling a pool seat and refunds", "path": "chatbot/assistant/faq.md", "heading": "Cancelling a pool seat and refunds" } ]
}
```

| Field | Type | Notes |
|---|---|---|
| `answer` | string | Cites sources as `[n]`. "I don't have that in SafarLink's docs…" when nothing relevant was found; a fixed refusal when `topic_allowed` is false. |
| `topic_allowed` | boolean | |
| `sources` | array | Only the cited chunks, keeping their `n`. Empty for refusals and "don't know". |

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

Meta WhatsApp Cloud API integration in `chatbot/bot.py` (separate from the whatsapp-web.js bot below). Uses `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN` (no default) and `WHATSAPP_APP_SECRET`. `POST /whatsapp` returns `401` unless `X-Hub-Signature-256` is a valid HMAC-SHA256 of the raw body with the app secret; each sender gets at most 10 processed messages a minute.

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

### SharedAuto (`sharedautos`)

timestamps.

| Field | Type | Required | Default / enum |
|---|---|---|---|
| `driverId` | String | yes | |
| `driverName` | String | yes | |
| `driverPhone` | String | yes | |
| `vehicleNumber` | String | yes | |
| `rating` | Number | no | 1–5 |
| `from` | String | yes | |
| `to` | String | yes | |
| `farePerSeat` | Number | yes | ≥ 0 |
| `estimatedMinutes` | Number | yes | ≥ 1 |
| `distanceKm` | Number | yes | ≥ 0 |
| `totalSeats` | Number | yes | 1–6 |
| `availableSeats` | Number | yes | ≥ 0 |
| `passengers` | [Passenger] | no | `[]` |
| `status` | String | no | enum `waiting`, `full`, `departed`, `completed`; default `waiting` |
| `departsAt` | Date | no | `null` |
| `demo` | Boolean | no | set only by the seed script |

Passenger (no `_id`): `userId` String (required), `userName` String (required), `bookedAt` Date (default now).

### PoolRide (`poolrides`)

| Field | Type | Required | Default / enum |
|---|---|---|---|
| `hostId` | String | yes | |
| `hostName` | String | yes | |
| `hostPhone` | String | yes | 10-digit Indian mobile |
| `vehicleType` | String | yes | enum `Bike`, `Car`, `Scooter` |
| `vehicleDetails` | String | yes | |
| `from` | String | yes | |
| `to` | String | yes | |
| `departureTime` | Date | yes | |
| `totalSeats` | Number | yes | min 1, max 6 |
| `availableSeats` | Number | yes | held and confirmed seats are both taken |
| `farePerSeat` | Number | yes | min 0 |
| `paymentDetails` | String | yes | |
| `womenOnly` | Boolean | no | `false` |
| `riders` | [PoolPassenger] | no | `[]` |
| `status` | String | no | enum `active`, `full`, `departed`, `cancelled`; default `active` |
| `demo` | Boolean | no | set only by the seed script |
| `createdAt` | Date | no | `Date.now` |

PoolPassenger (no `_id`): `userId`, `userName`, `userPhone` (required), `bookedAt`, `status` (`held` or `confirmed`), `holdExpiresAt`, `paymentId`, `advancePaise` (required).

### Payment (`payments`)

timestamps. Every status change is a conditional update on `status` and is appended to `events`.

| Field | Type | Notes |
|---|---|---|
| `userId` | String | payer |
| `purpose` | String | `pool_advance` |
| `refId` | String | pool ride id |
| `amountPaise` | Number | ≥ 1 |
| `currency` | String | `INR` |
| `status` | String | `created` → `paid` → `refunding` → `refunded`; or `created` → `expired` |
| `gatewayOrderId` | String | unique |
| `gatewayPaymentId` | String | set when paid |
| `refundId` | String | set when refunded |
| `contactPhone` | String | payer's WhatsApp number, for late-payment refund notices |
| `events` | [{ type, at, detail }] | audit trail |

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
