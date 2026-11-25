import { useState, useEffect, useCallback } from "react";
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import { useNavigate } from "react-router-dom";
import { CarTaxiFront, Loader2, Navigation, Phone, Star } from "lucide-react";
import Navbar from "../components/Navbar";
import PageHeader, { Screen } from "../components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
    Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { useSocket } from "../context/SocketContext";
import { useUser } from "@clerk/clerk-react";
import { SERVER_URL } from "../config";

const SERVER = SERVER_URL;

// The toast floats over content, so it gets the one soft overlay shadow.
const TOAST_SHADOW = "shadow-[0_12px_32px_-12px_rgb(0_0_0/0.3)]"; // taste-skill-ignore

interface Passenger { userId: string; userName: string; bookedAt: string; }
interface SharedAuto {
    _id: string;
    driverName: string;
    driverPhone: string;
    vehicleNumber: string;
    rating: number;
    from: string;
    to: string;
    farePerSeat: number;
    estimatedMinutes: number;
    distanceKm: number;
    totalSeats: number;
    availableSeats: number;
    passengers: Passenger[];
    status: "waiting" | "full" | "departed" | "completed";
    departsAt: string | null;
}

const STATUS_META: Record<SharedAuto["status"], { label: string; variant: "secondary" | "warning" }> = {
    waiting: { label: "Waiting for riders", variant: "secondary" },
    full: { label: "Full, leaving soon", variant: "warning" },
    departed: { label: "Departed", variant: "secondary" },
    completed: { label: "Completed", variant: "secondary" },
};

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/** Filled squares = taken seats, empty = free. The text always states the count. */
function SeatMeter({ total, available }: { total: number; available: number }) {
    const taken = Math.max(0, total - available);
    return (
        <div className="flex items-center gap-2">
            <span aria-hidden="true" className="flex gap-1">
                {Array.from({ length: total }).map((_, i) => (
                    <span
                        key={i}
                        className={`h-2.5 w-2.5 rounded-[2px] transition-colors duration-200 ${i < taken ? "bg-auto" : "border border-line bg-control"}`}
                    />
                ))}
            </span>
            <span className="text-[13px] text-muted tabular" aria-live="polite">
                {available === 0 ? "No seats left" : `${available} of ${total} seats left`}
            </span>
        </div>
    );
}

export default function SharedAutoPage() {
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const [isDriverMode, setIsDriverMode] = useDriverMode();
    const navigate = useNavigate();
    const { user } = useUser();
    const { socket } = useSocket();

    const [autos, setAutos] = useState<SharedAuto[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [actionLoading, setActionLoading] = useState<string | null>(null);
    const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null);
    const [searchFrom, setSearchFrom] = useState("Bibwewadi");
    const [searchTo, setSearchTo] = useState("Swargate");
    const [confirmCancel, setConfirmCancel] = useState<SharedAuto | null>(null);

    const showToast = (msg: string, ok = true) => {
        setToast({ msg, ok });
        setTimeout(() => setToast(null), 3500);
    };

    // ── Fetch autos ───────────────────────────────────────────────────────────
    const fetchAutos = useCallback(async () => {
        setLoading(true);
        setLoadError(false);
        try {
            const url = `${SERVER}/api/shared-autos/v2/available?from=${encodeURIComponent(searchFrom)}&to=${encodeURIComponent(searchTo)}`;
            const res = await fetch(url);
            const data = await res.json();
            setAutos(Array.isArray(data) ? data : []);
        } catch {
            setLoadError(true);
            showToast("Couldn't reach the server. Check your connection and try again.", false);
        } finally {
            setLoading(false);
        }
    }, [searchFrom, searchTo]);

    useEffect(() => { fetchAutos(); }, [fetchAutos]);

    // ── Socket: join rooms for each auto, listen for seat changes ────────────
    useEffect(() => {
        if (!socket || autos.length === 0) return;
        autos.forEach(a => socket.emit("join_auto_room", a._id));

        const handleSeatsChanged = (data: { autoId: string; availableSeats: number; status: string; passengers: Passenger[] }) => {
            setAutos(prev => prev.map(a =>
                a._id === data.autoId
                    ? { ...a, availableSeats: data.availableSeats, status: data.status as SharedAuto["status"], passengers: data.passengers }
                    : a
            ));
        };
        const handleDeparted = ({ autoId }: { autoId: string }) => {
            setAutos(prev => prev.map(a => a._id === autoId ? { ...a, status: "departed" } : a));
        };

        socket.on("auto_seats_changed", handleSeatsChanged);
        socket.on("auto_has_departed", handleDeparted);
        return () => {
            autos.forEach(a => socket.emit("leave_auto_room", a._id));
            socket.off("auto_seats_changed", handleSeatsChanged);
            socket.off("auto_has_departed", handleDeparted);
        };
    }, [socket, autos.map(a => a._id).join(",")]);

    // ── Book ──────────────────────────────────────────────────────────────────
    const handleBook = async (autoId: string) => {
        if (!user) return showToast("Sign in to book a seat.", false);
        setActionLoading(autoId + "-book");
        try {
            const res = await fetch(`${SERVER}/api/shared-autos/v2/${autoId}/book`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ userId: user.id, userName: user.fullName ?? user.firstName ?? "Passenger" }),
            });
            const data = await res.json();
            if (!res.ok) return showToast(data.error ?? "Booking failed. Try again.", false);

            // Update local state immediately
            setAutos(prev => prev.map(a => a._id === autoId ? { ...a, ...data } : a));

            // Broadcast to other users via socket
            socket?.emit("auto_seat_update", { autoId, availableSeats: data.availableSeats, status: data.status, passengers: data.passengers });

            const driver = data.driverName ?? autos.find(a => a._id === autoId)?.driverName ?? "Your driver";
            showToast(`Seat booked for ${inr.format(Number(data.farePerSeat) || 0)}. ${driver} will pick you up shortly.`);
        } catch {
            showToast("Network error. Try again.", false);
        } finally {
            setActionLoading(null);
        }
    };

    // ── Cancel ────────────────────────────────────────────────────────────────
    const handleCancel = async (autoId: string) => {
        if (!user) return;
        setActionLoading(autoId + "-cancel");
        try {
            const res = await fetch(`${SERVER}/api/shared-autos/v2/${autoId}/cancel`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ userId: user.id }),
            });
            const data = await res.json();
            if (!res.ok) return showToast(data.error ?? "Couldn't cancel. Try again.", false);

            setAutos(prev => prev.map(a => a._id === autoId ? { ...a, ...data } : a));
            socket?.emit("auto_seat_update", { autoId, availableSeats: data.availableSeats, status: data.status, passengers: data.passengers });

            showToast("Booking cancelled. Your seat is free for others.");
        } catch {
            showToast("Network error. Try again.", false);
        } finally {
            setActionLoading(null);
        }
    };

    // ── Reset (demo helper) ───────────────────────────────────────────────────
    const handleReset = async () => {
        try {
            const res = await fetch(`${SERVER}/api/shared-autos/v2/reset-ramesh`, { method: "POST" });
            if (!res.ok) return showToast("Couldn't reset the demo auto. Try again.", false);
            await fetchAutos();
            showToast("Demo auto reset.");
        } catch {
            showToast("Network error. Try again.", false);
        }
    };

    const isBooked = (auto: SharedAuto) => !!user && auto.passengers.some(p => p.userId === user.id);

    return (
        <>
            <Navbar isWomenOnly={isWomenOnly} setIsWomenOnly={setIsWomenOnly} isDriverMode={isDriverMode} setIsDriverMode={setIsDriverMode} />

            {/* Toast */}
            <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-6 z-[999] flex justify-center">
                {toast && (
                    <p
                        className={`pointer-events-auto max-w-md rounded-[var(--radius-sm)] border px-4 py-3 text-[15px] ${TOAST_SHADOW} ${toast.ok
                            ? "border-line bg-raised text-ink"
                            : "border-danger/30 bg-danger-soft text-danger"}`}
                    >
                        {toast.msg}
                    </p>
                )}
            </div>

            <Screen>
                <PageHeader
                    title="Shared autos"
                    subtitle="Book a seat in an auto going your way and split the fare."
                />

                <form
                    onSubmit={(e) => { e.preventDefault(); fetchAutos(); }}
                    role="search"
                    aria-label="Search shared autos"
                    className="mt-8 grid grid-cols-1 gap-4 rounded-[var(--radius)] bg-panel p-5 sm:grid-cols-12"
                >
                    <div className="space-y-2 sm:col-span-5">
                        <Label htmlFor="auto-from">From</Label>
                        <Input id="auto-from" name="from" autoComplete="off" value={searchFrom} onChange={e => setSearchFrom(e.target.value)} placeholder="e.g. Bibwewadi" />
                    </div>
                    <div className="space-y-2 sm:col-span-5">
                        <Label htmlFor="auto-to">To</Label>
                        <Input id="auto-to" name="to" autoComplete="off" value={searchTo} onChange={e => setSearchTo(e.target.value)} placeholder="e.g. Swargate" />
                    </div>
                    <div className="flex items-end sm:col-span-2">
                        <Button type="submit" variant="secondary" className="h-11 w-full" disabled={loading}>Search</Button>
                    </div>
                </form>

                <div className="mt-6">
                    {loading ? (
                        <p className="flex items-center justify-center gap-2 py-16 text-[15px] text-muted" role="status">
                            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading rides…
                        </p>
                    ) : loadError ? (
                        <div className="flex flex-col items-start gap-3 rounded-[var(--radius)] bg-danger-soft p-5 sm:flex-row sm:items-center sm:justify-between" role="alert">
                            <p className="text-[15px] text-danger">Couldn't load shared autos. Check your connection and try again.</p>
                            <Button variant="secondary" onClick={fetchAutos}>Try again</Button>
                        </div>
                    ) : autos.length === 0 ? (
                        <div className="rounded-[var(--radius)] bg-panel px-5 py-12 text-center">
                            <h2 className="text-[18px] font-semibold text-ink">No shared autos on this route right now</h2>
                            <p className="mx-auto mt-1 max-w-[48ch] text-[15px] text-muted">
                                Autos appear here when a driver starts filling seats from {searchFrom || "your area"}. Try Bibwewadi to Swargate, or search again in a few minutes.
                            </p>
                        </div>
                    ) : (
                        <section aria-labelledby="autos-title">
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                <h2 id="autos-title" className="text-[13px] font-normal text-muted tabular">
                                    {autos.length} {autos.length === 1 ? "auto" : "autos"} from {searchFrom} to {searchTo}
                                </h2>
                                {socket && (
                                    <p className="flex items-center gap-1.5 text-[13px] text-muted">
                                        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-ok" />
                                        Seats update live
                                    </p>
                                )}
                            </div>
                            <ul className="space-y-2">
                                {autos.map(auto => {
                                    const booked = isBooked(auto);
                                    const departed = auto.status === "departed";
                                    const full = auto.status === "full" && !booked;
                                    const meta = STATUS_META[auto.status];
                                    const others = auto.passengers.filter(p => p.userId !== user?.id);

                                    return (
                                        <li
                                            key={auto._id}
                                            className={`rounded-[var(--radius-sm)] border bg-raised p-4 transition-colors ${booked ? "border-accent" : "border-line hover:border-faint"}`}
                                        >
                                            <div className="flex flex-col gap-4 sm:flex-row sm:justify-between">
                                                <div className="min-w-0 space-y-2">
                                                    <div className="flex flex-wrap items-center gap-2">
                                                        <span className="flex items-center gap-1.5 text-[13px] font-medium text-auto">
                                                            <CarTaxiFront className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                                                            Shared auto
                                                        </span>
                                                        {booked && !departed
                                                            ? <Badge variant="success" className="text-[13px]">Your seat is booked</Badge>
                                                            : <Badge variant={meta.variant} className="text-[13px]">{meta.label}</Badge>}
                                                    </div>
                                                    <p className="text-[16px] font-semibold text-ink">
                                                        {auto.from}
                                                        <span className="mx-1.5 text-muted" aria-hidden="true">→</span>
                                                        <span className="sr-only"> to </span>
                                                        {auto.to}
                                                    </p>
                                                    <p className="text-[13px] text-muted tabular">
                                                        About {auto.estimatedMinutes} min · {auto.distanceKm} km
                                                    </p>
                                                    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-muted">
                                                        <span className="font-medium text-ink">{auto.driverName}</span>
                                                        <span className="flex items-center gap-0.5 tabular">
                                                            <Star className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                                                            <span className="sr-only">Rated</span> {auto.rating}
                                                        </span>
                                                        <span aria-hidden="true">·</span>
                                                        <span className="tabular">{auto.vehicleNumber}</span>
                                                        <span aria-hidden="true">·</span>
                                                        <a
                                                            href={`tel:${auto.driverPhone}`}
                                                            className="flex items-center gap-1 text-accent hover:underline"
                                                            aria-label={`Call ${auto.driverName}`}
                                                        >
                                                            <Phone className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                                                            Call
                                                        </a>
                                                    </p>
                                                    <SeatMeter total={auto.totalSeats} available={auto.availableSeats} />
                                                    {(booked || others.length > 0) && (
                                                        <p className="text-[13px] text-muted">
                                                            Riding with{" "}
                                                            {[
                                                                ...(booked ? ["you"] : []),
                                                                ...others.map(p => p.userName),
                                                            ].join(", ")}
                                                        </p>
                                                    )}
                                                </div>

                                                <div className="flex flex-wrap items-center justify-between gap-3 sm:flex-col sm:items-end sm:justify-center">
                                                    <p className="text-right">
                                                        <span className="block text-[26px] font-semibold leading-none text-ink tabular">{inr.format(auto.farePerSeat)}</span>
                                                        <span className="text-[13px] text-muted">per seat</span>
                                                    </p>
                                                    {departed ? (
                                                        <p className="text-[13px] text-muted">This auto has left.</p>
                                                    ) : booked ? (
                                                        <div className="flex gap-2">
                                                            <Button
                                                                variant="ghost"
                                                                className="text-danger"
                                                                onClick={() => setConfirmCancel(auto)}
                                                                disabled={!!actionLoading}
                                                            >
                                                                {actionLoading === auto._id + "-cancel" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                                                                Cancel booking
                                                            </Button>
                                                            <Button onClick={() => navigate("/tracking", { state: { originStr: auto.from, destStr: auto.to } })}>
                                                                <Navigation className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" /> Track ride
                                                            </Button>
                                                        </div>
                                                    ) : (
                                                        <Button
                                                            variant="secondary"
                                                            onClick={() => handleBook(auto._id)}
                                                            disabled={!!actionLoading || full || auto.availableSeats === 0}
                                                            aria-label={full || auto.availableSeats === 0 ? undefined : `Book seat with ${auto.driverName}`}
                                                        >
                                                            {actionLoading === auto._id + "-book" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                                                            {full || auto.availableSeats === 0 ? "Full" : "Book seat"}
                                                        </Button>
                                                    )}
                                                </div>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>
                    )}
                </div>

                {/* Demo reset */}
                <div className="mt-8 border-t border-rule pt-4">
                    <Button variant="ghost" size="sm" className="text-muted" onClick={handleReset}>
                        Reset demo auto
                    </Button>
                </div>
            </Screen>

            {/* Confirm cancel */}
            <Dialog open={!!confirmCancel} onOpenChange={(open) => { if (!open) setConfirmCancel(null); }}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle>Cancel your seat?</DialogTitle>
                        <DialogDescription>
                            {confirmCancel
                                ? `Your seat in ${confirmCancel.driverName}'s auto goes back to other riders. You can book again if a seat is still free.`
                                : ""}
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter className="gap-2 sm:space-x-0">
                        <Button variant="secondary" onClick={() => setConfirmCancel(null)}>Keep seat</Button>
                        <Button
                            variant="destructive"
                            onClick={() => {
                                if (confirmCancel) handleCancel(confirmCancel._id);
                                setConfirmCancel(null);
                            }}
                        >
                            Cancel seat
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
