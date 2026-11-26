# 0005. Atomic conditional updates for booking

Status: Accepted, 2026-11-26

## Context

Shared-auto and pool-ride seats are booked by many riders at once, and a pool seat also waits for a Razorpay payment. A read-check-write sequence ("load the ride, check seats, save") lets two requests both see one free seat. Transactions would need a replica set, and distributed locks need extra infrastructure.

## Decision

Each state change is one MongoDB `findOneAndUpdate` whose filter states the precondition and whose update changes the data, so the check and the write are one atomic operation on one document.

- `bookSeat` in `server/services/sharedAutoService.ts` matches `{status: 'waiting', availableSeats: {$gt: 0}, driverId: {$ne: rider}, 'passengers.userId': {$ne: rider}}` and applies `$inc availableSeats -1` with `$push passengers`. If nothing matches, a follow-up read only chooses the error message (404, 409).
- `holdSeat` in `server/services/poolBooking.ts` does the same for pool rides and adds `departureTime > now`. The seat is `held` for 10 minutes with a Razorpay order, and confirmation (checkout callback or signed webhook) is another conditional update on the held entry. Payment status moves created, paid, refunding, refunded with the same technique. A late payment finds no held seat and is refunded, never double-booked.
- Coupon redemption and feedback stats use the same pattern. Booking routes also require an `Idempotency-Key` header (Redis store, in-memory without `REDIS_URL`) so a client retry does not create a second attempt.

Tests fire concurrent requests with `Promise.all` against in-memory MongoDB (`server/test/poolRides.test.ts`, `payments.test.ts`, `feedback.test.ts`) and check that exactly one wins.

## Consequences

- Overbooking and double booking are impossible by construction for a single document, without locks or transactions.
- What got worse: the rule lives in a query filter, which is easier to get subtly wrong than an `if`, and it works only because a ride and its riders are one document. A change that must touch two documents atomically (a seat and a wallet balance, say) would need a transaction or a compensating step. The pool flow already needs compensation: it releases the seat if order creation fails, and a per-minute sweep releases expired holds and retries stuck refunds.
- Marking a ride `full` is a second update after the seat is taken, so for a moment the seat count is 0 while the status is still `active`. That update is conditional too, so a concurrent cancel is not overwritten.
- Riders are embedded in the ride document. The array is bounded by seat count (a few), so document growth is not a concern.

## Alternatives considered

- Read, check, then save with Mongoose versioning. Surfaces conflicts as errors the caller must retry.
- MongoDB transactions. Need a replica set, and a single-document conditional update is enough here.
- A Redis lock per ride. Another moving part, and the lock can expire mid-operation.
