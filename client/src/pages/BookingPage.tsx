import { useState, useEffect, useRef, type ReactNode } from "react";
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import { useLocation, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import {
    ArrowLeft, ArrowRight, Bus, Train, Car, PersonStanding, CheckCircle2, AlertTriangle,
    Star, Download, Loader2, Send, type LucideIcon,
} from "lucide-react";
import Navbar from "../components/Navbar";
import PageHeader, { Screen } from "../components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
    Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { bookJourney } from "../api/chatbotApi";
import type { BookingResult, BookingSegment } from "../types/booking";
import type { Root } from "../types/chatbotRoute";

// ── Types ─────────────────────────────────────────────────────────────────────

type BookingPhase = "idle" | "processing" | "done";
type AutoPhase = "idle" | "confirming" | "searching" | "found" | "timeout";
type Tab = "metro" | "bus" | "auto";

// Mock driver pool
const MOCK_DRIVERS = [
    { name: "Raju Patil", rating: 4.7, vehicle: "Bajaj RE Auto", plate: "MH 12 AB 3456", eta: 4 },
    { name: "Suresh Kumar", rating: 4.5, vehicle: "TVS King Auto", plate: "MH 14 CD 7890", eta: 6 },
    { name: "Anil Shinde", rating: 4.8, vehicle: "Piaggio Ape", plate: "MH 12 XY 2211", eta: 3 },
];

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 0, maximumFractionDigits: 2 });

const TAB_META: Record<Tab, { label: string; Icon: LucideIcon; color: string }> = {
    bus: { label: "Bus", Icon: Bus, color: "text-bus" },
    metro: { label: "Metro", Icon: Train, color: "text-metro" },
    auto: { label: "Auto", Icon: Car, color: "text-auto" },
};

/** Map a booking segment's free-text mode to a display label, icon and mode colour. */
function segmentMode(mode: string): { label: string; Icon: LucideIcon; color: string } {
    const m = mode.toLowerCase();
    if (m.includes("metro") || m.includes("subway")) return TAB_META.metro;
    if (m.includes("bus")) return TAB_META.bus;
    if (m.includes("auto") || m.includes("cab") || m.includes("driving")) return TAB_META.auto;
    if (m.includes("walk")) return { label: "Walk", Icon: PersonStanding, color: "text-walk" };
    return { label: mode, Icon: ArrowRight, color: "text-muted" };
}

// ── Shared bits ───────────────────────────────────────────────────────────────

function Processing({ detail }: { detail: string }) {
    return (
        <div className="flex flex-col items-center gap-3 rounded-[var(--radius)] bg-panel px-5 py-10 text-center" role="status" aria-live="polite">
            <Loader2 className="size-6 animate-spin text-muted" strokeWidth={1.75} aria-hidden="true" />
            <div>
                <p className="text-[15px] font-semibold text-ink">Confirming your booking…</p>
                <p className="text-[13px] text-muted">{detail}</p>
            </div>
        </div>
    );
}

function ErrorNote({ children }: { children: ReactNode }) {
    return (
        <p role="alert" className="flex items-start gap-2 rounded-[var(--radius-sm)] bg-danger-soft px-3 py-2 text-[13px] text-danger">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span>{children}</span>
        </p>
    );
}

// ── E-ticket ──────────────────────────────────────────────────────────────────

function ETicketCard({ result }: { result: BookingResult }) {
    const whatsappText = [
        `SafarLink e-ticket · PNR ${result.pnr}`,
        `${result.origin} → ${result.destination}`,
        ...result.segments.map(s => `${segmentMode(s.mode).label}: ${s.line_name}, ${s.from_stop} → ${s.to_stop}`),
        `Total paid: ${inr.format(result.total_fare_inr)}`,
        `Booked: ${result.booking_time}`,
    ].join("\n");

    return (
        <motion.article
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            aria-labelledby="ticket-title"
            className="overflow-hidden rounded-[var(--radius)] border border-line bg-raised"
        >
            {/* Header: status + PNR */}
            <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                    <Badge variant="success" size="lg">
                        <CheckCircle2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        Booking confirmed
                    </Badge>
                    <h2 id="ticket-title" className="mt-3 flex flex-wrap items-center gap-x-2 text-[18px] font-semibold text-ink">
                        <span className="break-words">{result.origin}</span>
                        <ArrowRight className="size-4 shrink-0 text-muted" strokeWidth={1.75} aria-hidden="true" />
                        <span className="sr-only">to</span>
                        <span className="break-words">{result.destination}</span>
                    </h2>
                    <p className="mt-0.5 text-[13px] capitalize text-muted">{result.route_type} route · SafarLink e-ticket</p>
                </div>
                <div className="shrink-0 sm:text-right">
                    <p className="text-[13px] text-muted">PNR</p>
                    <p className="text-[28px] font-semibold leading-tight tracking-wider text-ink tabular">{result.pnr}</p>
                </div>
            </div>

            {/* Segments */}
            <div className="border-t border-dashed border-line">
                <h3 className="sr-only">Journey segments</h3>
                <ul className="divide-y divide-rule">
                    {result.segments.map((seg, i) => {
                        const { label, Icon, color } = segmentMode(seg.mode);
                        return (
                            <li key={i} className="flex items-start gap-4 px-5 py-4">
                                <div className="min-w-0 flex-1">
                                    <p className={`flex items-center gap-1.5 text-[13px] font-medium ${color}`}>
                                        <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
                                        {label}
                                    </p>
                                    <p className="mt-0.5 text-[15px] font-semibold text-ink">{seg.line_name}</p>
                                    <p className="text-[15px] text-muted">
                                        {seg.from_stop} → {seg.to_stop}
                                        <span className="tabular"> · {seg.num_stops} stops</span>
                                    </p>
                                </div>
                                <p className="shrink-0 text-[15px] font-semibold text-ink tabular">{inr.format(seg.fare_inr)}</p>
                            </li>
                        );
                    })}
                </ul>
            </div>

            {/* Fare + details */}
            <div className="grid grid-cols-1 gap-4 border-t border-dashed border-line p-5 sm:grid-cols-2">
                <div>
                    <p className="text-[13px] text-muted">Total paid</p>
                    <p className="text-[32px] font-semibold leading-tight text-ink tabular">{inr.format(result.total_fare_inr)}</p>
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px] sm:justify-self-end">
                    <dt className="text-muted">Passenger</dt>
                    <dd className="text-ink">{result.passenger_name || "—"}</dd>
                    <dt className="text-muted">Booked</dt>
                    <dd className="text-ink tabular">{result.booking_time || "—"}</dd>
                    <dt className="text-muted">Payment ID</dt>
                    <dd className="break-all text-ink tabular">{result.payment_id || "—"}</dd>
                    <dt className="text-muted">Payment</dt>
                    <dd className="capitalize text-ink">{result.payment_status || "—"}</dd>
                </dl>
            </div>

            {/* Metro QR */}
            {result.qr_data && (
                <div className="flex flex-col items-center gap-2 border-t border-dashed border-line p-5 text-center">
                    <p className="text-[15px] font-semibold text-ink">Scan this QR code at the metro entry gate</p>
                    <img
                        src={result.qr_data}
                        alt={`Metro ticket QR code for PNR ${result.pnr}`}
                        width={176}
                        height={176}
                        className="rounded-[var(--radius-sm)] border border-line"
                    />
                    <p className="text-[13px] text-muted">Valid for one trip. Not transferable.</p>
                </div>
            )}

            {/* Actions */}
            <div className="flex flex-col gap-2 border-t border-line bg-panel p-4 sm:flex-row">
                <Button className="sm:flex-1" onClick={() => window.print()}>
                    <Download strokeWidth={1.75} aria-hidden="true" />
                    Download PDF
                </Button>
                <Button asChild variant="secondary" className="sm:flex-1">
                    <a href={`https://wa.me/?text=${encodeURIComponent(whatsappText)}`} target="_blank" rel="noopener noreferrer">
                        <Send strokeWidth={1.75} aria-hidden="true" />
                        Send to WhatsApp
                    </a>
                </Button>
            </div>
        </motion.article>
    );
}

// ── Auto booking panel ────────────────────────────────────────────────────────

function AutoBookingPanel({ fareInr }: { fareInr: number }) {
    const [phase, setPhase] = useState<AutoPhase>("idle");
    const [timeLeft, setTimeLeft] = useState(120);
    const [driver, setDriver] = useState<typeof MOCK_DRIVERS[0] | null>(null);
    const [cancelled, setCancelled] = useState(false);
    const [confirmCancel, setConfirmCancel] = useState(false);
    const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const matchRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const startSearch = () => {
        setPhase("searching");
        setTimeLeft(120);

        // Countdown
        timerRef.current = setInterval(() => {
            setTimeLeft(prev => {
                if (prev <= 1) {
                    clearInterval(timerRef.current!);
                    setPhase("timeout");
                    clearTimeout(matchRef.current!);
                    return 0;
                }
                return prev - 1;
            });
        }, 1000);

        // Mock driver match after 8–20s
        const matchDelay = 8000 + Math.random() * 12000;
        matchRef.current = setTimeout(() => {
            if (phase === "timeout") return;
            clearInterval(timerRef.current!);
            const d = MOCK_DRIVERS[Math.floor(Math.random() * MOCK_DRIVERS.length)];
            setDriver(d);
            setPhase("found");
        }, matchDelay);
    };

    useEffect(() => () => {
        if (timerRef.current) clearInterval(timerRef.current);
        if (matchRef.current) clearTimeout(matchRef.current);
    }, []);

    const mins = String(Math.floor(timeLeft / 60)).padStart(2, "0");
    const secs = String(timeLeft % 60).padStart(2, "0");
    const timerPct = (timeLeft / 120) * 100;

    return (
        <div aria-live="polite">
            {/* Idle: fare and rules */}
            {phase === "idle" && (
                <section className="flex flex-col gap-4 rounded-[var(--radius)] bg-panel p-5" aria-labelledby="auto-title">
                    <div className="flex items-start justify-between gap-4">
                        <div>
                            <h2 id="auto-title" className="text-[18px] font-semibold text-ink">Book an auto</h2>
                            <p className="text-[15px] text-muted">We'll ask drivers within 1 km of you.</p>
                        </div>
                        <div className="text-right">
                            <p className="text-[13px] text-muted">Estimated fare</p>
                            <p className="text-[28px] font-semibold leading-tight text-ink tabular">{inr.format(fareInr)}</p>
                        </div>
                    </div>
                    <p className="text-[13px] text-muted">The final fare can change slightly with the actual route.</p>
                    <div className="flex items-start gap-2 rounded-[var(--radius-sm)] bg-warn-soft px-3 py-2 text-[13px] text-ink">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" strokeWidth={1.75} aria-hidden="true" />
                        <span>Once a driver accepts, cancelling costs a ₹50 penalty.</span>
                    </div>
                    <Button size="lg" className="w-full" onClick={() => setPhase("confirming")}>
                        Request an auto
                    </Button>
                </section>
            )}

            {/* Confirming */}
            {phase === "confirming" && (
                <section className="flex flex-col gap-4 rounded-[var(--radius)] bg-panel p-5" aria-labelledby="auto-confirm-title">
                    <div>
                        <h2 id="auto-confirm-title" className="text-[18px] font-semibold text-ink">Find a driver now?</h2>
                        <p className="text-[15px] text-muted">Drivers within 1 km of you will get your request.</p>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                        <Button size="lg" className="sm:flex-1" onClick={startSearch}>Find a driver</Button>
                        <Button size="lg" variant="secondary" className="sm:flex-1" onClick={() => setPhase("idle")}>Go back</Button>
                    </div>
                </section>
            )}

            {/* Searching + countdown */}
            {phase === "searching" && (
                <section className="flex flex-col gap-4 rounded-[var(--radius)] bg-panel p-5" aria-labelledby="auto-search-title">
                    <div className="flex items-center gap-3">
                        <Loader2 className="size-5 shrink-0 animate-spin text-muted" strokeWidth={1.75} aria-hidden="true" />
                        <h2 id="auto-search-title" className="text-[18px] font-semibold text-ink">Looking for nearby drivers…</h2>
                    </div>
                    <div>
                        <div className="flex items-baseline justify-between text-[13px] text-muted">
                            <span>Request expires in</span>
                            <span className="text-[15px] font-semibold text-ink tabular" aria-hidden="true">{mins}:{secs}</span>
                        </div>
                        <div
                            className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-control"
                            role="progressbar"
                            aria-label="Time left for a driver to accept"
                            aria-valuemin={0}
                            aria-valuemax={120}
                            aria-valuenow={timeLeft}
                            aria-valuetext={`${Math.floor(timeLeft / 60)} min ${timeLeft % 60} s left`}
                        >
                            <div className="h-full rounded-full bg-accent transition-[width] duration-1000 ease-linear" style={{ width: `${timerPct}%` }} />
                        </div>
                    </div>
                    <p className="text-[13px] text-muted">If no one accepts within 2 minutes, the request ends and you can try again.</p>
                </section>
            )}

            {/* Driver found */}
            {phase === "found" && driver && (
                <section className="flex flex-col gap-4 rounded-[var(--radius)] bg-panel p-5" aria-labelledby="auto-found-title">
                    <div className="flex items-center gap-2">
                        <CheckCircle2 className="size-5 text-ok" strokeWidth={1.75} aria-hidden="true" />
                        <h2 id="auto-found-title" className="text-[18px] font-semibold text-ink">Driver on the way</h2>
                    </div>
                    <div className="flex items-start gap-4 rounded-[var(--radius-sm)] border border-line bg-raised p-4">
                        <div className="min-w-0 flex-1">
                            <p className="text-[15px] font-semibold text-ink">{driver.name}</p>
                            <p className="text-[15px] text-muted">{driver.vehicle}</p>
                            <p className="mt-1 inline-block rounded-[var(--radius-sm)] border border-line px-2 text-[13px] font-medium tracking-wide text-ink">{driver.plate}</p>
                            <p className="mt-2 flex flex-wrap items-center gap-x-3 text-[13px] text-muted">
                                <span className="flex items-center gap-1">
                                    <Star className="size-4" strokeWidth={1.75} aria-hidden="true" />
                                    <span className="tabular">{driver.rating}</span> rating
                                </span>
                                <span className="font-medium text-ink tabular">{driver.eta} min away</span>
                            </p>
                        </div>
                        <div className="shrink-0 text-right">
                            <p className="text-[24px] font-semibold leading-tight text-ink tabular">{inr.format(fareInr)}</p>
                            <p className="text-[13px] text-muted">Paid (demo)</p>
                        </div>
                    </div>
                    {!cancelled ? (
                        <div className="flex flex-col gap-2">
                            <p className="text-[13px] text-muted">Cancelling now costs a ₹50 penalty.</p>
                            <Button variant="outline" className="w-full text-danger" onClick={() => setConfirmCancel(true)}>
                                Cancel ride
                            </Button>
                        </div>
                    ) : (
                        <p role="status" className="rounded-[var(--radius-sm)] bg-danger-soft px-3 py-2 text-[15px] text-danger">
                            Ride cancelled. A ₹50 penalty was charged (demo).
                        </p>
                    )}

                    <Dialog open={confirmCancel} onOpenChange={setConfirmCancel}>
                        <DialogContent className="sm:max-w-sm">
                            <DialogHeader className="text-left">
                                <DialogTitle className="text-[18px] text-ink">Cancel this ride?</DialogTitle>
                                <DialogDescription className="text-[15px] text-muted">
                                    {driver.name} has already accepted. You'll be charged a ₹50 penalty.
                                </DialogDescription>
                            </DialogHeader>
                            <DialogFooter className="gap-2">
                                <Button variant="secondary" onClick={() => setConfirmCancel(false)}>Keep ride</Button>
                                <Button variant="destructive" onClick={() => { setCancelled(true); setConfirmCancel(false); }}>
                                    Cancel and pay ₹50
                                </Button>
                            </DialogFooter>
                        </DialogContent>
                    </Dialog>
                </section>
            )}

            {/* Timeout */}
            {phase === "timeout" && (
                <section className="flex flex-col items-start gap-3 rounded-[var(--radius)] bg-panel p-5" aria-labelledby="auto-timeout-title">
                    <h2 id="auto-timeout-title" className="text-[18px] font-semibold text-ink">No autos available nearby</h2>
                    <p className="text-[15px] text-muted">No driver accepted within 2 minutes. Try again in a few minutes.</p>
                    <Button onClick={() => { setPhase("idle"); setTimeLeft(120); }}>Try again</Button>
                </section>
            )}
        </div>
    );
}

// ── Main booking page ─────────────────────────────────────────────────────────

export default function BookingPage() {
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const [isDriverMode, setIsDriverMode] = useDriverMode();
    const navigate = useNavigate();
    const location = useLocation();
    const state = location.state as {
        routeData?: Root;
        origin?: string;
        destination?: string;
        routeType?: string;
        fareInr?: number;
        segments?: BookingSegment[];
    } | null;

    const [metroPhase, setMetroPhase] = useState<BookingPhase>("idle");
    const [busPhase, setBusPhase] = useState<BookingPhase>("idle");
    const [metroTicket, setMetroTicket] = useState<BookingResult | null>(null);
    const [busTicket, setBusTicket] = useState<BookingResult | null>(null);
    const [activeTab, setActiveTab] = useState<Tab>("metro");
    const [bookError, setBookError] = useState<Partial<Record<"metro" | "bus", boolean>>>({});

    const origin = state?.origin ?? state?.routeData?.routes?.origin ?? "Origin";
    const destination = state?.destination ?? state?.routeData?.routes?.destination ?? "Destination";
    const routeType = state?.routeType ?? "fastest";
    const fareInr = state?.fareInr ?? state?.routeData?.fares?.cheapest?.estimated_fare_inr ?? 30;

    // Determine which modes are in this journey
    const segments: BookingSegment[] = state?.segments ?? [];
    const hasMetro = segments.some(s => s.mode.toLowerCase().includes("metro") || s.mode.toLowerCase().includes("subway"));
    const hasBus = segments.some(s => s.mode.toLowerCase() === "bus");
    const hasAuto = segments.some(s => s.mode.toLowerCase().includes("auto") || s.mode.toLowerCase().includes("cab") || s.mode.toLowerCase().includes("driving"));

    // Fallback when no segments: show all if coming from fare data
    const showMetro = hasMetro || (!hasBus && !hasAuto);
    const showBus = hasBus || (!hasMetro && !hasAuto);
    const showAuto = hasAuto;

    const shownTabs: Tab[] = [
        ...(showBus ? ["bus" as const] : []),
        ...(showMetro ? ["metro" as const] : []),
        ...(showAuto ? ["auto" as const] : []),
    ];
    // Fallback: show all tabs if no segment info
    const tabs: Tab[] = shownTabs.length ? shownTabs : ["bus", "metro", "auto"];
    // The default "metro" tab may not exist for this journey (e.g. a bus-only route): fall back to the first shown tab
    const currentTab: Tab = tabs.includes(activeTab) ? activeTab : tabs[0];

    // Segments of this journey for a ticket type, and the fare to charge for it
    const isMetroSeg = (s: BookingSegment) => /metro|subway/i.test(s.mode);
    const isBusSeg = (s: BookingSegment) => s.mode.toLowerCase() === "bus";
    const segsFor = (mode: "metro" | "bus") => segments.filter(mode === "metro" ? isMetroSeg : isBusSeg);
    const fareFor = (mode: "metro" | "bus") => {
        const known = segsFor(mode).reduce((sum, s) => sum + (Number(s.fare_inr) || 0), 0);
        return known > 0 ? known : mode === "metro" ? 35 : 20;
    };
    const metroFare = fareFor("metro");
    const busFare = fareFor("bus");

    const bookTicket = async (
        mode: "metro" | "bus",
        setPhase: (p: BookingPhase) => void,
        setTicket: (r: BookingResult) => void
    ) => {
        setPhase("processing");
        setBookError(e => ({ ...e, [mode]: false }));
        const modeLabel = mode === "metro" ? "Metro / Subway" : "Bus";

        // Use the journey's real legs when the route provided them; otherwise one origin→destination ticket
        const journeySegs = segsFor(mode).map(s => ({ ...s, mode: modeLabel }));
        const transitSegments: BookingSegment[] = journeySegs.length ? journeySegs : [{
            mode: modeLabel,
            line_name: mode === "metro" ? "Pune Metro" : "PMPML City Bus",
            from_stop: origin,
            to_stop: destination,
            num_stops: 0,
            fare_inr: 0,
        }];

        try {
            await new Promise(res => setTimeout(res, 1800)); // mock payment delay
            const result = await bookJourney({
                origin,
                destination,
                route_type: routeType,
                transit_segments: transitSegments,
                passenger_name: "SafarLink User",
                estimated_fare_inr: fareFor(mode),
            });
            setTicket(result);
            setPhase("done");
        } catch {
            setPhase("idle");
            setBookError(e => ({ ...e, [mode]: true }));
        }
    };

    return (
        <div className="min-h-screen bg-ground">
            <Navbar isWomenOnly={isWomenOnly} setIsWomenOnly={setIsWomenOnly} isDriverMode={isDriverMode} setIsDriverMode={setIsDriverMode} />

            <Screen>
                <div className="mx-auto max-w-[720px]">
                    <Button variant="ghost" size="sm" className="-ml-3 mb-3 text-muted" onClick={() => navigate(-1)}>
                        <ArrowLeft strokeWidth={1.75} aria-hidden="true" />
                        Back
                    </Button>

                    <PageHeader
                        title="Book tickets"
                        subtitle={
                            <>
                                {origin} → {destination}
                                <span className="text-muted"> · <span className="capitalize">{routeType}</span> route · estimated <span className="tabular">{inr.format(fareInr)}</span></span>
                            </>
                        }
                    />

                    {/* Mode tabs */}
                    <div role="tablist" aria-label="Ticket type" className="mt-6 flex gap-1 rounded-[var(--radius-sm)] bg-control p-1">
                        {tabs.map(tab => {
                            const { label, Icon, color } = TAB_META[tab];
                            const selected = currentTab === tab;
                            return (
                                <button
                                    key={tab}
                                    type="button"
                                    role="tab"
                                    id={`tab-${tab}`}
                                    aria-selected={selected}
                                    aria-controls={`panel-${tab}`}
                                    onClick={() => setActiveTab(tab)}
                                    className={`flex h-10 flex-1 items-center justify-center gap-2 rounded-[6px] text-sm font-semibold transition-colors ${selected ? "bg-raised text-ink" : "text-muted hover:text-ink"}`}
                                >
                                    <Icon className={`size-4 ${selected ? color : ""}`} strokeWidth={1.75} aria-hidden="true" />
                                    {label}
                                </button>
                            );
                        })}
                    </div>

                    <div className="mt-6">
                        {/* BUS */}
                        {currentTab === "bus" && (
                            <div role="tabpanel" id="panel-bus" aria-labelledby="tab-bus" className="flex flex-col gap-4">
                                {busPhase === "idle" && (
                                    <section className="flex flex-col gap-4 rounded-[var(--radius)] bg-panel p-5" aria-labelledby="bus-title">
                                        <div className="flex items-start justify-between gap-4">
                                            <div>
                                                <p className="flex items-center gap-1.5 text-[13px] font-medium text-bus">
                                                    <Bus className="size-4" strokeWidth={1.75} aria-hidden="true" /> Bus
                                                </p>
                                                <h2 id="bus-title" className="mt-0.5 text-[18px] font-semibold text-ink">PMPML bus ticket</h2>
                                                <p className="text-[15px] text-muted">Fixed fare. Valid for one trip.</p>
                                            </div>
                                            <p className="text-[28px] font-semibold leading-tight text-ink tabular">{inr.format(busFare)}</p>
                                        </div>
                                        {bookError.bus && <ErrorNote>We couldn't book your ticket. Check your connection and try again.</ErrorNote>}
                                        <Button size="lg" className="w-full" onClick={() => bookTicket("bus", setBusPhase, setBusTicket)}>
                                            Pay {inr.format(busFare)} and get ticket
                                        </Button>
                                    </section>
                                )}
                                {busPhase === "processing" && <Processing detail="Booking your bus ticket" />}
                                {busPhase === "done" && busTicket && <ETicketCard result={busTicket} />}
                            </div>
                        )}

                        {/* METRO */}
                        {currentTab === "metro" && (
                            <div role="tabpanel" id="panel-metro" aria-labelledby="tab-metro" className="flex flex-col gap-4">
                                {metroPhase === "idle" && (
                                    <section className="flex flex-col gap-4 rounded-[var(--radius)] bg-panel p-5" aria-labelledby="metro-title">
                                        <div className="flex items-start justify-between gap-4">
                                            <div>
                                                <p className="flex items-center gap-1.5 text-[13px] font-medium text-metro">
                                                    <Train className="size-4" strokeWidth={1.75} aria-hidden="true" /> Metro
                                                </p>
                                                <h2 id="metro-title" className="mt-0.5 text-[18px] font-semibold text-ink">Pune Metro ticket</h2>
                                                <p className="text-[15px] text-muted">You'll get a QR code to scan at the entry gate.</p>
                                            </div>
                                            <p className="text-[28px] font-semibold leading-tight text-ink tabular">{inr.format(metroFare)}</p>
                                        </div>
                                        {bookError.metro && <ErrorNote>We couldn't book your ticket. Check your connection and try again.</ErrorNote>}
                                        <Button size="lg" className="w-full" onClick={() => bookTicket("metro", setMetroPhase, setMetroTicket)}>
                                            Pay {inr.format(metroFare)} and get QR ticket
                                        </Button>
                                    </section>
                                )}
                                {metroPhase === "processing" && <Processing detail="Generating your metro QR ticket" />}
                                {metroPhase === "done" && metroTicket && <ETicketCard result={metroTicket} />}
                            </div>
                        )}

                        {/* AUTO */}
                        {currentTab === "auto" && (
                            <div role="tabpanel" id="panel-auto" aria-labelledby="tab-auto">
                                <AutoBookingPanel fareInr={Math.round(fareInr * 0.6)} />
                            </div>
                        )}
                    </div>
                </div>
            </Screen>
        </div>
    );
}
