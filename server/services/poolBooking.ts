/**
 * Pool-ride seats with a paid advance: hold → pay → confirm.
 *
 * - `holdSeat` takes a seat as `held` for HOLD_MINUTES and opens a payment order for the 10% advance.
 * - `confirmPayment` (checkout callback or webhook, whichever is first) marks the payment `paid` and the
 *   seat `confirmed`. A second call for the same payment changes nothing.
 * - A declined attempt is only recorded: Razorpay lets the rider retry in the same checkout.
 * - `releaseExpiredHolds` gives unpaid seats back.
 * - A payment that lands after its hold was released is refunded instead of double-booking the seat.
 * - `cancelBooking` gives a seat back and refunds a paid advance exactly once.
 * - Refunds go paid → refunding → refunded; `retryPendingRefunds` finishes any that failed or were interrupted.
 *
 * Every state change is a conditional update, so concurrent paths can't apply the same change twice.
 */
import Payment, { type IPayment } from '../models/Payment';
import PoolRide, { type IPoolRide } from '../models/PoolRide';
import type { PaymentGateway } from './paymentGateway';
import type { Notifier } from './notify';
import { HttpError } from '../utils/httpError';
import { logger } from '../infra/logger';

export const HOLD_MINUTES = 10;
const ADVANCE_SHARE = 0.1;
/** Razorpay's minimum order is ₹1; a smaller advance is waived and the seat is confirmed directly. */
const MIN_ORDER_PAISE = 100;

export type BookingDeps = { gateway: PaymentGateway | null; notify: Notifier; requestId?: string };
type Rider = { userId: string; userName: string; userPhone: string };

export const advancePaiseFor = (farePerSeat: number) => Math.round(farePerSeat * 100 * ADVANCE_SHARE);
const rupees = (paise: number) => (paise / 100).toFixed(2);

// ── Seat bookkeeping ─────────────────────────────────────────────────────────

/** Atomically removes the rider matching `riderMatch` and gives the seat back. True if a seat was released. */
async function releaseRider(rideId: string, riderMatch: Record<string, unknown>): Promise<boolean> {
    const res = await PoolRide.updateOne(
        { _id: rideId, riders: { $elemMatch: riderMatch } },
        { $pull: { riders: riderMatch }, $inc: { availableSeats: 1 } },
    );
    if (res.modifiedCount === 0) return false;
    await PoolRide.updateOne({ _id: rideId, status: 'full', availableSeats: { $gt: 0 } }, { $set: { status: 'active' } });
    return true;
}

async function markFullIfNoSeats(rideId: string) {
    await PoolRide.updateOne({ _id: rideId, status: 'active', availableSeats: 0 }, { $set: { status: 'full' } });
}

/** Moves a payment from one status to another only if it is still in `from`. Returns the updated doc or null. */
function transition(filter: Record<string, unknown>, from: IPayment['status'] | IPayment['status'][], to: IPayment['status'], extra: Record<string, unknown> = {}, detail?: string) {
    return Payment.findOneAndUpdate(
        { ...filter, status: Array.isArray(from) ? { $in: from } : from },
        { $set: { status: to, ...extra }, $push: { events: { type: to, at: new Date(), ...(detail && { detail }) } } },
        { new: true },
    );
}

// ── Hold ─────────────────────────────────────────────────────────────────────

export async function holdSeat(rideId: string, rider: Rider, deps: BookingDeps) {
    await releaseExpiredHolds(new Date(), rideId);

    const current = await PoolRide.findById(rideId);
    if (!current) throw new HttpError(404, 'Ride not found');
    if (current.hostId === rider.userId) throw new HttpError(409, "You can't book your own ride");

    const advancePaise = advancePaiseFor(current.farePerSeat);
    const needsPayment = advancePaise >= MIN_ORDER_PAISE;
    if (needsPayment && !deps.gateway) throw new HttpError(503, 'Payments are not configured');

    const holdExpiresAt = new Date(Date.now() + HOLD_MINUTES * 60_000);
    const entry = needsPayment
        ? { ...rider, bookedAt: new Date(), status: 'held', holdExpiresAt, advancePaise }
        : { ...rider, bookedAt: new Date(), status: 'confirmed', advancePaise: 0 };

    // One conditional update: a free seat, before departure, and this rider not already on board.
    const held = await PoolRide.findOneAndUpdate(
        {
            _id: rideId,
            status: 'active',
            availableSeats: { $gt: 0 },
            departureTime: { $gt: new Date() },
            'riders.userId': { $ne: rider.userId },
        },
        { $inc: { availableSeats: -1 }, $push: { riders: entry } },
        { new: true },
    );
    if (!held) {
        const latest = await PoolRide.findById(rideId);
        if (latest?.riders.some((r) => r.userId === rider.userId)) throw new HttpError(409, 'You have already booked this ride');
        if (latest && latest.departureTime.getTime() <= Date.now()) throw new HttpError(409, 'This ride has already left');
        throw new HttpError(409, 'No seats available');
    }
    await markFullIfNoSeats(rideId);

    if (!needsPayment) {
        const ride = (await PoolRide.findById(rideId))!;
        if (!ride.demo) await notifyConfirmed(deps, ride, { ...rider, advancePaise: 0 });
        return { ride, holdExpiresAt: null, checkout: null };
    }

    let orderId: string;
    try {
        ({ id: orderId } = await deps.gateway!.createOrder({
            amountPaise: advancePaise,
            receipt: `pool_${rideId}_${Date.now()}`.slice(0, 40),
            notes: { rideId, userId: rider.userId },
        }));
    } catch (err) {
        // Couldn't open the order: give the seat back rather than leave it held for 10 minutes.
        await releaseRider(rideId, { userId: rider.userId, status: 'held' });
        logger.error({ err, rideId }, 'Payment order creation failed');
        throw new HttpError(502, "Couldn't start the payment. Try again.");
    }

    let payment: IPayment;
    try {
        payment = await Payment.create({
            userId: rider.userId,
            purpose: 'pool_advance',
            refId: rideId,
            amountPaise: advancePaise,
            contactPhone: rider.userPhone,
            gatewayOrderId: orderId,
            events: [{ type: 'created', at: new Date() }],
        });
    } catch (err) {
        // No payment record means no way to confirm this hold: release the seat now.
        await releaseRider(rideId, { userId: rider.userId, status: 'held' });
        throw err;
    }
    const ride = await PoolRide.findOneAndUpdate(
        { _id: rideId, 'riders.userId': rider.userId },
        { $set: { 'riders.$.paymentId': String(payment._id) } },
        { new: true },
    );

    return {
        ride,
        holdExpiresAt,
        checkout: { keyId: deps.gateway!.keyId, orderId, amountPaise: advancePaise, currency: 'INR' as const },
    };
}

// ── Confirm / fail ───────────────────────────────────────────────────────────

/**
 * Applies a captured payment. Safe to call any number of times, from the checkout callback and the
 * webhook concurrently: only the call that moves the payment to `paid` has side effects.
 */
export async function confirmPayment(orderId: string, gatewayPaymentId: string, deps: BookingDeps, source: string) {
    // Normal case: created → paid. Late case: the hold already expired (expired/failed → paid, then refund).
    const paid =
        (await transition({ gatewayOrderId: orderId }, 'created', 'paid', { gatewayPaymentId }, source)) ??
        (await transition({ gatewayOrderId: orderId }, ['expired', 'failed'], 'paid', { gatewayPaymentId }, `${source} (late)`));

    if (!paid) {
        const existing = await Payment.findOne({ gatewayOrderId: orderId });
        if (!existing) throw new HttpError(404, 'Payment not found');
        const ride = await PoolRide.findById(existing.refId);
        return { payment: existing, ride }; // already applied by another path
    }

    const ride = await PoolRide.findOneAndUpdate(
        { _id: paid.refId, riders: { $elemMatch: { userId: paid.userId, status: 'held', paymentId: String(paid._id) } } },
        { $set: { 'riders.$.status': 'confirmed' }, $unset: { 'riders.$.holdExpiresAt': 1 } },
        { new: true },
    );

    if (ride) {
        const rider = ride.riders.find((r) => r.userId === paid.userId)!;
        if (!ride.demo) await notifyConfirmed(deps, ride, rider);
        return { payment: paid, ride };
    }

    // The hold is gone and the seat may belong to someone else: never double-book, refund instead.
    const refunded = await refundPaid(paid, deps.gateway, 'hold expired before payment');
    const lostRide = await PoolRide.findById(paid.refId);
    if (paid.contactPhone && !lostRide?.demo) {
        await safeNotify(deps, paid.contactPhone,
            `⚠️ *SafarLink:* your payment of ₹${rupees(paid.amountPaise)} arrived after your seat hold expired, `
            + `so the seat${lostRide ? ` on *${lostRide.from}* → *${lostRide.to}*` : ''} was released. `
            + `The full amount is being refunded to you.`);
    }
    return { payment: refunded, ride: lostRide };
}

/**
 * A declined attempt. Razorpay Checkout lets the rider retry within the same order, so the hold stays:
 * releasing it here would refund (and unseat) a rider whose second attempt succeeds. Unpaid holds expire anyway.
 */
export async function recordFailedAttempt(orderId: string, detail = 'payment attempt failed') {
    await Payment.updateOne(
        { gatewayOrderId: orderId, status: 'created' },
        { $push: { events: { type: 'attempt_failed', at: new Date(), detail: detail.slice(0, 300) } } },
    );
}

/** Gives back every seat whose hold has run out, and expires its payment. */
export async function releaseExpiredHolds(now = new Date(), rideId?: string): Promise<number> {
    const rides = await PoolRide.find({
        ...(rideId && { _id: rideId }),
        riders: { $elemMatch: { status: 'held', holdExpiresAt: { $lt: now } } },
    });
    let released = 0;
    for (const ride of rides) {
        for (const r of ride.riders.filter((x) => x.status === 'held' && x.holdExpiresAt && x.holdExpiresAt < now)) {
            if (await releaseRider(String(ride._id), { userId: r.userId, status: 'held', holdExpiresAt: { $lt: now } })) {
                released++;
                if (r.paymentId) await transition({ _id: r.paymentId }, 'created', 'expired', {}, 'hold expired');
            }
        }
    }
    return released;
}

// ── Cancel ───────────────────────────────────────────────────────────────────

export type RefundOutcome = 'none' | 'done' | 'pending';

/** The rider gives their seat back. A paid advance is refunded exactly once. */
export async function cancelBooking(rideId: string, userId: string, deps: BookingDeps) {
    for (let attempt = 0; attempt < 2; attempt++) {
        const ride = await PoolRide.findById(rideId);
        if (!ride) throw new HttpError(404, 'Ride not found');
        const rider = ride.riders.find((r) => r.userId === userId);
        if (!rider) throw new HttpError(404, 'Booking not found for this user');
        if (ride.departureTime.getTime() <= Date.now() || ride.status === 'departed') {
            throw new HttpError(409, 'This ride has already left. You can no longer cancel.');
        }

        if (rider.status === 'held') {
            if (await releaseRider(rideId, { userId, status: 'held' })) {
                if (rider.paymentId) await transition({ _id: rider.paymentId }, 'created', 'expired', {}, 'cancelled by rider');
                return { ride: await PoolRide.findById(rideId), refund: 'none' as RefundOutcome };
            }
            continue; // the payment confirmed the seat between our read and our write: cancel it as confirmed
        }

        // Confirmed: start the refund (exactly once), then give the seat back.
        let refund: RefundOutcome = 'none';
        if (rider.paymentId) {
            const payment = await Payment.findById(rider.paymentId);
            if (payment && ['paid', 'refunding', 'refunded'].includes(payment.status)) {
                const after = await refundPaid(payment, deps.gateway, 'cancelled by rider');
                refund = after.status === 'refunded' ? 'done' : 'pending';
            }
        }
        const released = await releaseRider(rideId, { userId, status: 'confirmed' });
        const updated = await PoolRide.findById(rideId);
        if (released && updated && !updated.demo) {
            const money = refund === 'none' ? '' : ` Your advance of ₹${rupees(rider.advancePaise)} is being refunded.`;
            await safeNotify(deps, rider.userPhone, `❌ *SafarLink:* your seat on *${updated.from}* → *${updated.to}* is cancelled.${money}`);
            await safeNotify(deps, updated.hostPhone,
                `ℹ️ *SafarLink:* ${rider.userName} cancelled their seat on *${updated.from}* → *${updated.to}*. Seats free: ${updated.availableSeats}.`);
        }
        return { ride: updated, refund };
    }
    throw new HttpError(409, 'Your booking changed while cancelling. Try again.');
}

// ── Refunds ──────────────────────────────────────────────────────────────────

/** Razorpay's answer when the money already went back (e.g. our earlier call timed out after it succeeded). */
const ALREADY_REFUNDED = /fully refunded already|already been fully refunded|already refunded/i;

/** Asks the gateway to refund a payment in `refunding`; marks it `refunded` on success. */
async function sendRefund(payment: IPayment, gateway: PaymentGateway | null): Promise<IPayment> {
    try {
        if (!gateway) throw new Error('Payments are not configured');
        const { id } = await gateway.refund(payment.gatewayPaymentId!, payment.amountPaise);
        return (await transition({ _id: payment._id }, 'refunding', 'refunded', { refundId: id })) ?? payment;
    } catch (err: any) {
        if (ALREADY_REFUNDED.test(String(err?.message))) {
            return (await transition({ _id: payment._id }, 'refunding', 'refunded', {}, 'gateway reports already refunded')) ?? payment;
        }
        logger.error({ err, paymentId: String(payment._id) }, 'Refund failed; the sweep will retry');
        await Payment.updateOne({ _id: payment._id }, { $push: { events: { type: 'refund_attempt_failed', at: new Date(), detail: String(err?.message).slice(0, 300) } } });
        return payment;
    }
}

/**
 * Claims the refund (paid → refunding) so concurrent callers can't both start one, then calls the gateway.
 * If the gateway fails, or the process dies mid-call, the payment stays `refunding` and
 * `retryPendingRefunds` finishes it. Razorpay never refunds more than was captured, so a retry can't double-pay.
 */
async function refundPaid(payment: IPayment, gateway: PaymentGateway | null, reason: string): Promise<IPayment> {
    const claimed = await transition({ _id: payment._id }, 'paid', 'refunding', {}, reason);
    if (!claimed) {
        const current = await Payment.findById(payment._id);
        if (current && (current.status === 'refunding' || current.status === 'refunded')) return current; // already started
        throw new HttpError(409, 'Payment is not refundable');
    }
    return sendRefund(claimed, gateway);
}

/** Finishes refunds that failed or were interrupted. Run periodically; safe across instances. */
export async function retryPendingRefunds(gateway: PaymentGateway | null, now = new Date()): Promise<number> {
    const stuck = await Payment.find({ status: 'refunding', updatedAt: { $lt: new Date(now.getTime() - 60_000) } }).limit(50);
    let done = 0;
    for (const payment of stuck) {
        if ((await sendRefund(payment, gateway)).status === 'refunded') done++;
    }
    return done;
}

// ── Notifications ────────────────────────────────────────────────────────────

async function safeNotify(deps: BookingDeps, phone: string, message: string) {
    try {
        await deps.notify(phone, message, deps.requestId);
    } catch (err) {
        logger.warn({ err }, 'Failed to deliver WhatsApp notification');
    }
}

async function notifyConfirmed(deps: BookingDeps, ride: IPoolRide, rider: { userName: string; userPhone: string; advancePaise: number }) {
    const dt = new Date(ride.departureTime).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    const advance = rupees(rider.advancePaise);
    const balance = (ride.farePerSeat - rider.advancePaise / 100).toFixed(2);

    const riderMsg = `✅ *SafarLink Pool Ride Confirmed!*\n\n`
        + `📍 *${ride.from}* → *${ride.to}*\n`
        + `📅 *Time:* ${dt}\n`
        + `🚗 *Vehicle:* ${ride.vehicleType} (${ride.vehicleDetails})\n`
        + `👤 *Host:* ${ride.hostName}\n`
        + `📱 *Host Contact:* ${ride.hostPhone}\n\n`
        + `*Payment Details:*\n`
        + `Total Fare: ₹${ride.farePerSeat}\n`
        + `Advance Paid: ₹${advance} (test mode)\n`
        + `To Pay Host: ₹${balance}\n\n`
        + `Have a safe journey! 🙏`;

    const hostMsg = `🎉 *New Seat Booked in Your SafarLink Pool!*\n\n`
        + `📍 *${ride.from}* → *${ride.to}* at ${dt}\n`
        + `👤 *Rider:* ${rider.userName}\n`
        + `📱 *Rider Contact:* ${rider.userPhone}\n\n`
        + `Rider has paid a 10% advance (₹${advance}). Collect ₹${balance} during the ride.\n\n`
        + `*Remaining Seats:* ${ride.availableSeats}`;

    await Promise.all([safeNotify(deps, rider.userPhone, riderMsg), safeNotify(deps, ride.hostPhone, hostMsg)]);
}
