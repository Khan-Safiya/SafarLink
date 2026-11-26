import { useState, useEffect, useCallback, useRef } from "react";
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import { toIndianMobile } from "@/lib/emergencyContact";
import { useUser } from "@clerk/clerk-react";
import { Car, Loader2, ShieldCheck, MessageCircle } from "lucide-react";
import Navbar from "../components/Navbar";
import PageHeader, { Screen } from "../components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import api from "../api/axios";
import { apiError, apiFailure } from "../lib/apiError";
import { openRazorpayCheckout } from "../lib/razorpay";



// The toast floats over content, so it gets the one soft overlay shadow.
const TOAST_SHADOW = "shadow-[0_12px_32px_-12px_rgb(0_0_0/0.3)]"; // taste-skill-ignore

interface PoolRide {
    _id: string;
    hostName: string;
    hostPhone: string;
    vehicleType: 'Bike' | 'Car' | 'Scooter';
    vehicleDetails: string;
    from: string;
    to: string;
    departureTime: string;
    totalSeats: number;
    availableSeats: number;
    farePerSeat: number;
    paymentDetails: string;
    status: string;
}

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inrExact = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short" });

function formatDeparture(iso: string) {
    const d = new Date(iso);
    const today = new Date();
    const tomorrow = new Date();
    tomorrow.setDate(today.getDate() + 1);
    const day = d.toDateString() === today.toDateString()
        ? "Today"
        : d.toDateString() === tomorrow.toDateString() ? "Tomorrow" : dayFmt.format(d);
    return `${day}, ${timeFmt.format(d)}`;
}

/** Filled squares = taken seats, empty = free. The text always states the count. */
function SeatMeter({ total, available }: { total: number; available: number }) {
    const taken = Math.max(0, total - available);
    return (
        <div className="flex items-center gap-2">
            <span aria-hidden="true" className="flex gap-1">
                {Array.from({ length: total }).map((_, i) => (
                    <span
                        key={i}
                        className={`h-2.5 w-2.5 rounded-[2px] ${i < taken ? "bg-accent" : "border border-line bg-control"}`}
                    />
                ))}
            </span>
            <span className="text-[13px] text-muted tabular">
                {available === 0 ? "No seats left" : `${available} of ${total} seats left`}
            </span>
        </div>
    );
}

const VEHICLE_TYPES = ["Bike", "Car", "Scooter"] as const;

export default function VehiclePooling() {
    const { user } = useUser();
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const [isDriverMode, setIsDriverMode] = useDriverMode();
    const [activeTab, setActiveTab] = useState<'find' | 'host'>('find');
    const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

    const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
        setToast({ msg, type });
        setTimeout(() => setToast(null), 4000);
    };

    // ── FIND RIDE STATE ────────────────────────────────────────────────────────
    const [rides, setRides] = useState<PoolRide[]>([]);
    const [loadingRides, setLoadingRides] = useState(false);
    const [ridesError, setRidesError] = useState(false);
    const [searchFrom, setSearchFrom] = useState("");
    const [searchTo, setSearchTo] = useState("");
    const [filterType, setFilterType] = useState<"All" | "Bike" | "Car" | "Scooter">("All");

    const fetchRides = useCallback(async () => {
        setLoadingRides(true);
        setRidesError(false);
        try {
            const params: Record<string, string> = {};
            if (searchFrom) params.from = searchFrom;
            if (searchTo) params.to = searchTo;
            if (filterType !== "All") params.vehicleType = filterType;
            if (isWomenOnly) params.womenOnly = "true";

            const { data } = await api.get<PoolRide[]>("/pool-rides", { params });
            setRides(data);
        } catch {
            setRidesError(true);
            showToast("Couldn't load car pools. Check your connection and try again.", "error");
        } finally {
            setLoadingRides(false);
        }
    }, [searchFrom, searchTo, filterType, isWomenOnly]);

    useEffect(() => {
        if (activeTab === 'find') fetchRides();
    }, [activeTab, fetchRides]);

    // ── HOST RIDE STATE ────────────────────────────────────────────────────────
    const [hostForm, setHostForm] = useState({
        from: "", to: "", departureDate: "", departureTime: "", phone: "",
        vehicleType: "Scooter" as "Bike" | "Car" | "Scooter",
        vehicleDetails: "", totalSeats: "1", farePerSeat: "", paymentDetails: ""
    });
    const [postingRide, setPostingRide] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);

    const handleHostSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setFormError(null);
        if (!user) return setFormError("Sign in to offer a ride.");
        const hostPhone = toIndianMobile(hostForm.phone);
        if (!hostPhone) return setFormError("Enter a 10-digit mobile number so riders can reach you on WhatsApp.");

        const dtStr = `${hostForm.departureDate}T${hostForm.departureTime}`;
        const dt = new Date(dtStr);
        const now = new Date();
        const diffH = (dt.getTime() - now.getTime()) / (1000 * 60 * 60);

        if (diffH <= 0) return setFormError("Pick a departure time later than now.");
        if (diffH > 24) return setFormError("You can offer rides up to 24 hours ahead. Pick an earlier time.");

        setPostingRide(true);
        try {
            await api.post("/pool-rides", {
                hostName: user.fullName || user.firstName,
                ...hostForm,
                hostPhone,
                departureTime: dt.toISOString(),
                womenOnly: isWomenOnly,
            });

            showToast("Your ride is listed. We'll message you on WhatsApp when someone books.");
            setActiveTab('find');
            setHostForm({
                from: "", to: "", departureDate: "", departureTime: "", phone: hostForm.phone,
                vehicleType: "Scooter", vehicleDetails: "", totalSeats: "1", farePerSeat: "", paymentDetails: ""
            });
            fetchRides();
        } catch (err) {
            setFormError(apiError(err, "Couldn't post your ride. Try again."));
        } finally {
            setPostingRide(false);
        }
    };

    // ── BOOKING STATE (M0DAL) ──────────────────────────────────────────────────
    const [bookingRide, setBookingRide] = useState<PoolRide | null>(null);
    const [isBooking, setIsBooking] = useState(false);
    // One Idempotency-Key per booking attempt: reused if the rider resubmits after a timeout or error,
    // so the server answers with the original booking instead of booking (or charging) twice.
    const bookingKey = useRef<{ rideId: string; key: string } | null>(null);

    const [riderPhone, setRiderPhone] = useState("");
    const [riderPhoneError, setRiderPhoneError] = useState<string | null>(null);

    useEffect(() => {
        const p = user?.primaryPhoneNumber?.phoneNumber;
        if (p) {
            setRiderPhone((cur) => cur || p);
            setHostForm((f) => (f.phone ? f : { ...f, phone: p }));
        }
    }, [user]);

    const handleBook = async () => {
        if (!user || !bookingRide) return;
        const userPhone = toIndianMobile(riderPhone);
        if (!userPhone) {
            setRiderPhoneError("Enter a 10-digit mobile number to get the host's details on WhatsApp.");
            return;
        }
        setRiderPhoneError(null);
        setIsBooking(true);
        if (bookingKey.current?.rideId !== bookingRide._id) {
            bookingKey.current = { rideId: bookingRide._id, key: crypto.randomUUID() };
        }
        const ride = bookingRide;
        const idempotencyKey = bookingKey.current.key;
        const userName = user.fullName || user.firstName || "Rider";
        const finish = (message: string, tone: "success" | "error" = "success") => {
            bookingKey.current = null;
            showToast(message, tone);
            setBookingRide(null);
            fetchRides();
        };
        try {
            // 1. Hold the seat and open a test-mode payment order. Retries reuse the key, so they get the same order.
            const { data: held } = await api.post<{
                checkout: { keyId: string; orderId: string; amountPaise: number } | null;
            }>(`/pool-rides/${ride._id}/book`, { userName, userPhone }, {
                headers: { "Idempotency-Key": idempotencyKey },
            });
            if (!held.checkout) return finish("Seat confirmed. Check WhatsApp for the host's details.");

            // 2. Pay the advance in Razorpay Checkout.
            const result = await openRazorpayCheckout({
                keyId: held.checkout.keyId,
                orderId: held.checkout.orderId,
                amountPaise: held.checkout.amountPaise,
                name: "SafarLink",
                description: `Seat advance: ${ride.from} to ${ride.to}`,
                prefill: { name: userName, contact: userPhone },
            });
            if (result === "dismissed") {
                await api.post(`/pool-rides/${ride._id}/cancel`).catch(() => { /* the hold expires on its own */ });
                return finish("Payment cancelled. Your seat was released.", "error");
            }

            // 3. Tell the server; it checks the signature and confirms the seat. If this call fails, the money has
            //    still been taken, and Razorpay's webhook confirms the seat (or refunds it) on the server's side.
            let paid: { payment: { status: string; amountPaise: number } };
            try {
                ({ data: paid } = await api.post("/payments/verify", {
                    orderId: result.razorpay_order_id,
                    paymentId: result.razorpay_payment_id,
                    signature: result.razorpay_signature,
                }));
            } catch {
                return finish("Payment received. We're confirming your seat and will message you on WhatsApp shortly.");
            }
            if (paid.payment.status === "refunded") {
                return finish("Your hold ran out before the payment arrived, so the seat was released. The full amount is being refunded.", "error");
            }
            finish(`Seat confirmed. You paid ${inrExact.format(paid.payment.amountPaise / 100)} (test mode). Check WhatsApp for the host's details.`);
        } catch (err) {
            const { status, error } = apiFailure(err);
            if (status === 409 && error === "You have already booked this ride") {
                return finish("You already have a seat on this ride. Check WhatsApp for the host's details.");
            }
            showToast(apiError(err, "Booking failed. Try again."), "error");
        } finally {
            setIsBooking(false);
        }
    };

    const setField = (key: keyof typeof hostForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
        setHostForm({ ...hostForm, [key]: e.target.value });

    const chip = (selected: boolean) =>
        `h-9 rounded-[var(--radius-sm)] px-3.5 text-[15px] font-medium transition-colors ${selected
            ? "bg-accent-soft text-accent"
            : "bg-control text-ink hover:bg-control-hover"}`;

    return (
        <>
            <Navbar isWomenOnly={isWomenOnly} setIsWomenOnly={setIsWomenOnly} isDriverMode={isDriverMode} setIsDriverMode={setIsDriverMode} />

            {/* Toast */}
            <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-6 z-[999] flex justify-center">
                {toast && (
                    <p
                        className={`pointer-events-auto max-w-md rounded-[var(--radius-sm)] border px-4 py-3 text-[15px] ${TOAST_SHADOW} ${toast.type === "error"
                            ? "border-danger/30 bg-danger-soft text-danger"
                            : "border-line bg-raised text-ink"}`}
                    >
                        {toast.msg}
                    </p>
                )}
            </div>

            <Screen>
                <PageHeader
                    title={activeTab === 'find' ? "Car pools" : "Offer a ride"}
                    subtitle={activeTab === 'find'
                        ? "Share a ride with someone going your way and split the cost."
                        : "List a seat in your car, bike or scooter for a trip in the next 24 hours."}
                    action={activeTab === 'find'
                        ? <Button onClick={() => setActiveTab('host')}>Offer a ride</Button>
                        : <Button variant="secondary" onClick={() => setActiveTab('find')}>Back to car pools</Button>}
                />

                {/* FIND A RIDE */}
                {activeTab === 'find' && (
                    <div className="mt-8 space-y-6">
                        <form
                            onSubmit={(e) => { e.preventDefault(); fetchRides(); }}
                            className="space-y-4 rounded-[var(--radius)] bg-panel p-5"
                            role="search"
                            aria-label="Search car pools"
                        >
                            <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                                <div className="space-y-2 sm:col-span-5">
                                    <Label htmlFor="pool-from">Leaving from</Label>
                                    <Input id="pool-from" name="from" autoComplete="off" value={searchFrom} onChange={e => setSearchFrom(e.target.value)} placeholder="e.g. Hinjewadi Phase 3" />
                                </div>
                                <div className="space-y-2 sm:col-span-5">
                                    <Label htmlFor="pool-to">Going to</Label>
                                    <Input id="pool-to" name="to" autoComplete="off" value={searchTo} onChange={e => setSearchTo(e.target.value)} placeholder="e.g. Shivajinagar" />
                                </div>
                                <div className="flex items-end sm:col-span-2">
                                    <Button type="submit" variant="secondary" className="h-11 w-full">Search</Button>
                                </div>
                            </div>
                            <fieldset className="flex flex-wrap items-center gap-2">
                                <legend className="sr-only">Vehicle type</legend>
                                {(["All", ...VEHICLE_TYPES] as const).map(type => (
                                    <button
                                        key={type}
                                        type="button"
                                        aria-pressed={filterType === type}
                                        onClick={() => setFilterType(type)}
                                        className={chip(filterType === type)}
                                    >
                                        {type === "All" ? "All vehicles" : type}
                                    </button>
                                ))}
                            </fieldset>
                            {isWomenOnly && (
                                <p className="flex items-center gap-2 text-[13px] font-medium text-accent">
                                    <ShieldCheck className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                                    Showing women-only rides. Turn this off in the sidebar.
                                </p>
                            )}
                        </form>

                        {/* Results */}
                        {loadingRides ? (
                            <p className="flex items-center justify-center gap-2 py-16 text-[15px] text-muted" role="status">
                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading rides…
                            </p>
                        ) : ridesError ? (
                            <div className="flex flex-col items-start gap-3 rounded-[var(--radius)] bg-danger-soft p-5 sm:flex-row sm:items-center sm:justify-between" role="alert">
                                <p className="text-[15px] text-danger">Couldn't load car pools. Check your connection and try again.</p>
                                <Button variant="secondary" onClick={fetchRides}>Try again</Button>
                            </div>
                        ) : rides.length === 0 ? (
                            <div className="rounded-[var(--radius)] bg-panel px-5 py-12 text-center">
                                <h2 className="text-[18px] font-semibold text-ink">No car pools match your search</h2>
                                <p className="mx-auto mt-1 max-w-[48ch] text-[15px] text-muted">
                                    {searchFrom || searchTo || filterType !== "All"
                                        ? "Try a nearby area or another vehicle type, or offer the ride yourself."
                                        : "Nobody has offered a ride in the next 24 hours yet. Offer one, or check back closer to your trip."}
                                </p>
                                <Button variant="secondary" className="mt-5" onClick={() => setActiveTab('host')}>Offer a ride</Button>
                            </div>
                        ) : (
                            <section aria-labelledby="pools-title">
                                <h2 id="pools-title" className="sr-only">Available car pools</h2>
                                <p className="mb-3 text-[13px] text-muted tabular">
                                    {rides.length} {rides.length === 1 ? "ride" : "rides"} found
                                </p>
                                <ul className="space-y-2">
                                    {rides.map((ride) => (
                                        <li
                                            key={ride._id}
                                            className="flex flex-col gap-4 rounded-[var(--radius-sm)] border border-line bg-raised p-4 transition-colors hover:border-faint sm:flex-row sm:items-center sm:justify-between"
                                        >
                                            <div className="min-w-0 space-y-2">
                                                <p className="text-[16px] font-semibold text-ink">
                                                    <span className="break-words">{ride.from}</span>
                                                    <span className="mx-1.5 text-muted" aria-hidden="true">→</span><span className="sr-only"> to </span>
                                                    <span className="break-words">{ride.to}</span>
                                                </p>
                                                <p className="text-[15px] text-ink tabular">{formatDeparture(ride.departureTime)}</p>
                                                <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-muted">
                                                    <Car className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                                                    <span>{ride.vehicleType}{ride.vehicleDetails ? ` · ${ride.vehicleDetails}` : ""}</span>
                                                    <span aria-hidden="true">·</span>
                                                    <span>Hosted by {ride.hostName}</span>
                                                </p>
                                                <SeatMeter total={ride.totalSeats} available={ride.availableSeats} />
                                            </div>
                                            <div className="flex items-center justify-between gap-4 sm:flex-col sm:items-end sm:justify-center">
                                                <p className="text-right">
                                                    <span className="block text-[26px] font-semibold leading-none text-ink tabular">{inr.format(ride.farePerSeat)}</span>
                                                    <span className="text-[13px] text-muted">per seat</span>
                                                </p>
                                                <Button
                                                    variant="secondary"
                                                    onClick={() => setBookingRide(ride)}
                                                    disabled={ride.availableSeats === 0}
                                                    aria-label={`Book seat from ${ride.from} to ${ride.to}`}
                                                >
                                                    {ride.availableSeats === 0 ? "Full" : "Book seat"}
                                                </Button>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        )}
                    </div>
                )}

                {/* OFFER A RIDE */}
                {activeTab === 'host' && (
                    <form onSubmit={handleHostSubmit} className="mt-8 max-w-3xl space-y-4">
                        <fieldset className="rounded-[var(--radius)] bg-panel p-5">
                            <legend className="float-left mb-4 w-full text-[15px] font-semibold text-ink">Route and time</legend>
                            <div className="clear-both grid grid-cols-1 gap-4 sm:grid-cols-2">
                                <div className="space-y-2">
                                    <Label htmlFor="host-from">Leaving from</Label>
                                    <Input id="host-from" name="from" autoComplete="off" required value={hostForm.from} onChange={setField("from")} placeholder="e.g. Hinjewadi Phase 3" />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="host-to">Going to</Label>
                                    <Input id="host-to" name="to" autoComplete="off" required value={hostForm.to} onChange={setField("to")} placeholder="e.g. Shivajinagar" />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="host-date">Date</Label>
                                    <Input id="host-date" name="departureDate" type="date" required min={new Date().toISOString().split('T')[0]} value={hostForm.departureDate} onChange={setField("departureDate")} aria-describedby="host-date-hint" />
                                    <p id="host-date-hint" className="text-[13px] text-muted">Up to 24 hours from now.</p>
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="host-time">Departure time</Label>
                                    <Input id="host-time" name="departureTime" type="time" required value={hostForm.departureTime} onChange={setField("departureTime")} />
                                </div>
                            </div>
                        </fieldset>

                        <fieldset className="rounded-[var(--radius)] bg-panel p-5">
                            <legend className="float-left mb-4 w-full text-[15px] font-semibold text-ink">Vehicle</legend>
                            <div className="clear-both space-y-4">
                                <div role="radiogroup" aria-label="Vehicle type" className="flex flex-wrap gap-2">
                                    {VEHICLE_TYPES.map(type => (
                                        <button
                                            key={type}
                                            type="button"
                                            role="radio"
                                            aria-checked={hostForm.vehicleType === type}
                                            onClick={() => setHostForm({ ...hostForm, vehicleType: type })}
                                            className={chip(hostForm.vehicleType === type)}
                                        >
                                            {type}
                                        </button>
                                    ))}
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="host-vehicle">Model and number plate</Label>
                                    <Input id="host-vehicle" name="vehicleDetails" autoComplete="off" required value={hostForm.vehicleDetails} onChange={setField("vehicleDetails")} placeholder="e.g. Honda Activa 6G, MH12AA1111" />
                                </div>
                            </div>
                        </fieldset>

                        <fieldset className="rounded-[var(--radius)] bg-panel p-5">
                            <legend className="float-left mb-4 w-full text-[15px] font-semibold text-ink">Seats and payment</legend>
                            <div className="clear-both grid grid-cols-1 gap-4 sm:grid-cols-3">
                                <div className="space-y-2">
                                    <Label htmlFor="host-seats">Seats to offer</Label>
                                    <Input id="host-seats" name="totalSeats" type="number" inputMode="numeric" min="1" max="6" required value={hostForm.totalSeats} onChange={setField("totalSeats")} className="tabular" />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="host-fare">Fare per seat (₹)</Label>
                                    <Input id="host-fare" name="farePerSeat" type="number" inputMode="numeric" min="0" required value={hostForm.farePerSeat} onChange={setField("farePerSeat")} placeholder="e.g. 50" className="tabular" />
                                </div>
                                <div className="space-y-2 sm:col-span-3">
                                    <Label htmlFor="host-phone">Your WhatsApp number</Label>
                                    <Input id="host-phone" name="tel" type="tel" inputMode="tel" autoComplete="tel" required value={hostForm.phone} onChange={setField("phone")} placeholder="98765 43210" className="tabular sm:max-w-xs" />
                                </div>
                                <div className="space-y-2">
                                    <Label htmlFor="host-upi">Your UPI ID</Label>
                                    <Input id="host-upi" name="paymentDetails" autoComplete="off" spellCheck={false} required value={hostForm.paymentDetails} onChange={setField("paymentDetails")} placeholder="name@upi" />
                                </div>
                            </div>
                            <p className="mt-4 text-[13px] text-muted">
                                Riders pay 10% when they book to hold the seat, and pay you the other 90% by UPI.
                            </p>
                        </fieldset>

                        {formError && (
                            <p role="alert" className="rounded-[var(--radius-sm)] bg-danger-soft px-4 py-3 text-[15px] text-danger">
                                {formError}
                            </p>
                        )}

                        <Button type="submit" size="lg" disabled={postingRide} className="w-full sm:w-auto">
                            {postingRide && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                            {postingRide ? "Posting…" : "Post ride"}
                        </Button>
                    </form>
                )}
            </Screen>

            {/* 10% advance payment dialog */}
            <Dialog open={!!bookingRide} onOpenChange={(open) => { if (!open && !isBooking) setBookingRide(null); }}>
                <DialogContent className="max-w-md">
                    {bookingRide && (
                        <>
                            <DialogHeader>
                                <DialogTitle>Book a seat</DialogTitle>
                                <DialogDescription>Pay 10% now to confirm your seat. You pay the rest to the host by UPI. Test mode: no real money is charged.</DialogDescription>
                            </DialogHeader>

                            <div className="rounded-[var(--radius-sm)] bg-panel p-4">
                                <p className="font-semibold text-ink">
                                    {bookingRide.from} <span className="text-muted" aria-hidden="true">→</span><span className="sr-only">to</span> {bookingRide.to}
                                </p>
                                <p className="mt-1 text-[13px] text-muted tabular">
                                    {formatDeparture(bookingRide.departureTime)} · {bookingRide.vehicleType} · {bookingRide.hostName}
                                </p>
                            </div>

                            <dl className="space-y-2 text-[15px]">
                                <div className="flex justify-between">
                                    <dt className="text-muted">Seat fare</dt>
                                    <dd className="text-ink tabular">{inrExact.format(bookingRide.farePerSeat)}</dd>
                                </div>
                                <div className="flex justify-between">
                                    <dt className="text-muted">Pay the host later (90%)</dt>
                                    <dd className="text-muted tabular">{inrExact.format(bookingRide.farePerSeat * 0.9)}</dd>
                                </div>
                                <div className="flex items-baseline justify-between border-t border-rule pt-3">
                                    <dt className="font-semibold text-ink">Pay now (10%)</dt>
                                    <dd className="text-[24px] font-semibold text-ink tabular">{inrExact.format(bookingRide.farePerSeat * 0.1)}</dd>
                                </div>
                            </dl>

                            <div className="space-y-2">
                                <Label htmlFor="rider-phone">Your WhatsApp number</Label>
                                <Input
                                    id="rider-phone" name="tel" type="tel" inputMode="tel" autoComplete="tel"
                                    value={riderPhone} onChange={(e) => setRiderPhone(e.target.value)}
                                    placeholder="98765 43210" aria-describedby="rider-phone-hint" aria-invalid={!!riderPhoneError}
                                />
                                {riderPhoneError
                                    ? <p id="rider-phone-hint" role="alert" className="text-[13px] text-danger">{riderPhoneError}</p>
                                    : <p id="rider-phone-hint" className="flex items-start gap-2 text-[13px] text-muted">
                                        <MessageCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                                        After you pay, you and the host get each other's contact details on WhatsApp.
                                    </p>}
                            </div>

                            <Button onClick={handleBook} disabled={isBooking} size="lg" className="w-full">
                                {isBooking && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                                {isBooking ? "Waiting for payment…" : `Pay ${inrExact.format(bookingRide.farePerSeat * 0.1)} and book`}
                            </Button>
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
