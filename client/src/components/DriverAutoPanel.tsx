import { useCallback, useEffect, useState } from "react";
import { isAxiosError } from "axios";
import { useUser } from "@clerk/clerk-react";
import { CarTaxiFront, Loader2 } from "lucide-react";
import api from "../api/axios";
import { useSocket } from "../context/SocketContext";
import { toIndianMobile } from "../lib/emergencyContact";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface Passenger { userId: string; userName: string; bookedAt: string; }
interface DriverAuto {
    _id: string;
    from: string;
    to: string;
    farePerSeat: number;
    totalSeats: number;
    availableSeats: number;
    passengers: Passenger[];
    status: "waiting" | "full" | "departed" | "completed";
}

const EMPTY_FORM = { vehicleNumber: "", phone: "", from: "", to: "", farePerSeat: "", distanceKm: "", estimatedMinutes: "", totalSeats: "3" };

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

function apiError(err: unknown, fallback: string): string {
    if (isAxiosError(err)) {
        const data = err.response?.data as { error?: string; issues?: { message: string }[] } | undefined;
        return data?.issues?.[0]?.message ?? data?.error ?? fallback;
    }
    return fallback;
}

/** Lets a driver start filling a shared auto, watch seats fill live, and depart. */
export default function DriverAutoPanel() {
    const { user } = useUser();
    const { socket } = useSocket();
    const [auto, setAuto] = useState<DriverAuto | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [form, setForm] = useState(EMPTY_FORM);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get<DriverAuto | null>("/shared-autos/mine");
            setAuto(data);
            setError(null);
        } catch (err) {
            setError(apiError(err, "Couldn't load your auto. Try again."));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { load(); }, [load]);

    // Seats fill live: the server pushes changes to the auto's room.
    useEffect(() => {
        if (!socket || !auto) return;
        socket.emit("join_auto_room", auto._id);
        const onSeats = (data: { autoId: string; availableSeats: number; status: DriverAuto["status"]; passengers: Passenger[] }) => {
            if (data.autoId === auto._id) setAuto((a) => (a ? { ...a, ...data } : a));
        };
        socket.on("auto_seats_changed", onSeats);
        return () => {
            socket.emit("leave_auto_room", auto._id);
            socket.off("auto_seats_changed", onSeats);
        };
    }, [socket, auto?._id]); // eslint-disable-line react-hooks/exhaustive-deps

    const set = (key: keyof typeof EMPTY_FORM) => (e: React.ChangeEvent<HTMLInputElement>) =>
        setForm({ ...form, [key]: e.target.value });

    const start = async (e: React.FormEvent) => {
        e.preventDefault();
        const phone = toIndianMobile(form.phone);
        if (!phone) return setError("Enter your 10-digit mobile number so riders can reach you.");
        setBusy(true);
        setError(null);
        try {
            const { data } = await api.post<DriverAuto>("/shared-autos", {
                driverName: user?.fullName || user?.firstName || "Driver",
                driverPhone: phone,
                vehicleNumber: form.vehicleNumber,
                from: form.from,
                to: form.to,
                farePerSeat: Number(form.farePerSeat),
                distanceKm: Number(form.distanceKm),
                estimatedMinutes: Number(form.estimatedMinutes),
                totalSeats: Number(form.totalSeats),
            });
            setAuto(data);
            setForm(EMPTY_FORM);
        } catch (err) {
            setError(apiError(err, "Couldn't start your auto. Try again."));
        } finally {
            setBusy(false);
        }
    };

    const depart = async () => {
        if (!auto) return;
        setBusy(true);
        setError(null);
        try {
            await api.post(`/shared-autos/${auto._id}/depart`);
            setAuto(null);
        } catch (err) {
            setError(apiError(err, "Couldn't mark the auto as departed. Try again."));
        } finally {
            setBusy(false);
        }
    };

    return (
        <section aria-labelledby="auto-title" className="rounded-[var(--radius)] bg-panel p-5">
            <h2 id="auto-title" className="flex items-center gap-2 text-[18px] font-semibold text-ink">
                <CarTaxiFront className="h-5 w-5 text-auto" strokeWidth={1.75} aria-hidden="true" />
                Your shared auto
            </h2>

            {loading ? (
                <p className="mt-4 flex items-center gap-2 text-[15px] text-muted" role="status">
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading your auto…
                </p>
            ) : auto ? (
                <div className="mt-4 space-y-4" aria-live="polite">
                    <div>
                        <p className="text-[15px] font-medium text-ink">{auto.from} to {auto.to}</p>
                        <p className="text-[13px] text-muted tabular">
                            {inr.format(auto.farePerSeat)} per seat · {auto.totalSeats - auto.availableSeats} of {auto.totalSeats} seats booked
                        </p>
                    </div>
                    {auto.passengers.length === 0 ? (
                        <p className="text-[15px] text-muted">No riders yet. Seats appear here as riders book.</p>
                    ) : (
                        <ul className="space-y-2">
                            {auto.passengers.map((p) => (
                                <li key={p.userId} className="rounded-[var(--radius-sm)] border border-line bg-raised p-3 text-[15px] text-ink">
                                    {p.userName}
                                </li>
                            ))}
                        </ul>
                    )}
                    <Button onClick={depart} disabled={busy}>
                        {busy ? "Updating…" : "Depart now"}
                    </Button>
                </div>
            ) : (
                <form onSubmit={start} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <p className="text-[15px] text-muted sm:col-span-2">
                        Start filling seats and riders going your way can book them.
                    </p>
                    <div className="space-y-2">
                        <Label htmlFor="auto-from-driver">From</Label>
                        <Input id="auto-from-driver" required value={form.from} onChange={set("from")} />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="auto-to-driver">To</Label>
                        <Input id="auto-to-driver" required value={form.to} onChange={set("to")} />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="auto-vehicle">Vehicle number</Label>
                        <Input id="auto-vehicle" required value={form.vehicleNumber} onChange={set("vehicleNumber")} placeholder="MH 12 AB 1234" />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="auto-phone">Your mobile number</Label>
                        <Input id="auto-phone" type="tel" required value={form.phone} onChange={set("phone")} />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="auto-fare">Fare per seat (₹)</Label>
                        <Input id="auto-fare" type="number" min={0} required value={form.farePerSeat} onChange={set("farePerSeat")} />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="auto-seats">Seats</Label>
                        <Input id="auto-seats" type="number" min={1} max={6} required value={form.totalSeats} onChange={set("totalSeats")} />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="auto-km">Distance (km)</Label>
                        <Input id="auto-km" type="number" min={0} step="0.1" required value={form.distanceKm} onChange={set("distanceKm")} />
                    </div>
                    <div className="space-y-2">
                        <Label htmlFor="auto-mins">Trip time (minutes)</Label>
                        <Input id="auto-mins" type="number" min={1} required value={form.estimatedMinutes} onChange={set("estimatedMinutes")} />
                    </div>
                    <div className="sm:col-span-2">
                        <Button type="submit" disabled={busy}>{busy ? "Starting…" : "Start filling seats"}</Button>
                    </div>
                </form>
            )}

            {error && (
                <p className="mt-4 rounded-[var(--radius-sm)] bg-danger-soft p-3 text-[15px] text-danger" role="alert">{error}</p>
            )}
        </section>
    );
}
