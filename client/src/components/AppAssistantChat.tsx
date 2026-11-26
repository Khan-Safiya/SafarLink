import React, { useState, useRef, useEffect } from "react";
import Markdown from "./Markdown";
import { motion, AnimatePresence } from "framer-motion";
import {
    X, Send, Loader2, AlertTriangle, MessageCircle, Check,
    Bus, Train, Car, Footprints, Navigation, CheckCircle2, Download,
} from "lucide-react";
import { fetchAppAssistant, fetchChatbotRoute, bookJourney } from "../api/chatbotApi";
import { plannerReply } from "../lib/plannerReply";
import type { Root, Route, Step } from "../types/chatbotRoute";
import type { BookingRequest, BookingResult, BookingSegment } from "../types/booking";
import type { AssistantSource } from "../types/appAssistant";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// ── Conversation state machine ───────────────────────────────────────────────────

type ChatPhase =
    | "idle"              // normal Q&A
    | "route_loading"     // fetching routes from /agent
    | "route_selection"   // showing 3 route cards
    | "booking_confirm"   // user chose a route, awaiting confirmation
    | "payment_loading"   // mocked 2-second payment
    | "booked";           // e-ticket shown

interface SelectedRoute {
    label: "fastest" | "cheapest" | "safest";
    fareOption: Root["fares"]["fastest"];
    rawRoute: Route | null;
    query: string;
    routeData: Root;
}

// ── Message types ────────────────────────────────────────────────────────────────

interface Message {
    id: string;
    role: "user" | "assistant" | "system";
    content: string;
    topic_allowed?: boolean;
    /** Doc chunks the answer cites as [n] (app Q&A only). */
    sources?: AssistantSource[];
    timestamp: Date;
    /** Special rendered payloads */
    payload?: {
        type: "routes" | "ticket";
        data: Root | BookingResult;
    };
}

// ── Quick suggestion chips ────────────────────────────────────────────────────────

const SUGGESTIONS = [
    "Take me from Shivajinagar to Hinjewadi",
    "How does live tracking work?",
    "What is Vehicle Pooling?",
    "How to use SOS feature?",
    "What are PMPML bus fares?",
    "Book from FC Road to Airport",
];

// ── Intent Detection ─────────────────────────────────────────────────────────────

// Trip requests ("from X to Y", "take me to …", "book from …"). A bare "to"/"book" is not enough:
// "How to use SOS feature?" or "How do I book a pool ride?" are app questions.
const ROUTE_INTENT_RE = /\bfrom\b.+\bto\b|\b(take me|get to|go to|travel to|directions?|route to|commute|how do i reach)\b/i;
const BOOK_INTENT_RE = /\b(book|confirm|yes|proceed|pay|done|ok lets go|book it|start journey)\b/i;

const LABEL_TITLE: Record<SelectedRoute["label"], string> = {
    fastest: "Fastest",
    cheapest: "Cheapest",
    safest: "Best value",
};

// ── Helpers ──────────────────────────────────────────────────────────────────────

/** The AI service decorates text with emoji; strip them for display. */
const clean = (s: string | null | undefined) =>
    (s ?? "").replace(/\p{Extended_Pictographic}/gu, "").replace(/️/g, "").replace(/[ \t]{2,}/g, " ").trim();

function modeMeta(mode: string): { icon: React.ElementType; text: string } {
    const m = mode.toLowerCase();
    if (/metro|subway|rail|train/.test(m)) return { icon: Train, text: "text-metro" };
    if (/bus/.test(m)) return { icon: Bus, text: "text-bus" };
    if (/auto|cab|taxi|car|driv/.test(m)) return { icon: Car, text: "text-auto" };
    if (/walk/.test(m)) return { icon: Footprints, text: "text-walk" };
    return { icon: Navigation, text: "text-muted" };
}

function ModeLabel({ mode }: { mode: string }) {
    const meta = modeMeta(mode);
    const Icon = meta.icon;
    return (
        <span className={`inline-flex min-w-0 items-center gap-1.5 text-[13px] font-medium ${meta.text}`}>
            <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">{clean(mode)}</span>
        </span>
    );
}

function buildSegmentsFromRoute(route: Route | null, fare: Root["fares"]["fastest"]): BookingSegment[] {
    if (!route) {
        return [{
            mode: fare.mode,
            line_name: fare.mode,
            from_stop: fare.origin,
            to_stop: fare.destination,
            num_stops: 1,
            fare_inr: fare.estimated_fare_inr,
        }];
    }
    const transitSteps = route.steps.filter(
        (s: Step) => s.travel_mode.toUpperCase() === "TRANSIT" && s.transit_info
    );
    if (transitSteps.length === 0) {
        return [{
            mode: fare.mode,
            line_name: fare.mode,
            from_stop: route.origin,
            to_stop: route.destination,
            num_stops: 1,
            fare_inr: fare.estimated_fare_inr,
        }];
    }
    return transitSteps.map((s: Step) => ({
        mode: s.transit_info!.vehicle_type,
        line_name: s.transit_info!.line_name || fare.mode,
        from_stop: s.transit_info!.departure_stop,
        to_stop: s.transit_info!.arrival_stop,
        num_stops: s.transit_info!.num_stops,
        fare_inr: 0, // will be calculated by backend
    }));
}

// ── Route Card (inside chat) ──────────────────────────────────────────────────────

function InlineFareCard({
    label,
    fare,
    onClick,
}: {
    label: string;
    fare: Root["fares"]["fastest"];
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="w-full rounded-[var(--radius-sm)] border border-line bg-raised p-3 text-left transition-colors hover:border-faint"
        >
            <div className="flex items-center justify-between gap-3">
                <span className="text-[15px] font-semibold text-ink">{label}</span>
                <span className="text-[15px] font-semibold tabular text-ink">₹{fare.estimated_fare_inr}</span>
            </div>
            <div className="mt-1 flex items-center justify-between gap-3">
                <ModeLabel mode={fare.mode} />
                <span className="shrink-0 text-[13px] tabular text-muted">
                    {fare.duration_minutes} min · {fare.distance_km} km
                </span>
            </div>
        </button>
    );
}

// ── Route Selection (inside chat bubble) ──────────────────────────────────────────

function RouteSelection({ data, onSelect }: { data: Root; onSelect: (r: SelectedRoute) => void }) {
    const query = data.query ?? "";
    const routeLookup: Record<string, Record<number, Route>> = {};
    data.routes.transit_options.forEach((opt) => {
        if (!opt.available) return;
        opt.routes.forEach((r) => {
            const key = clean(opt.mode); // heavy-rain labels carry an emoji
            if (!routeLookup[key]) routeLookup[key] = {};
            routeLookup[key][r.route_number] = r;
        });
    });

    const pick = (fare: Root["fares"]["fastest"], label: "fastest" | "cheapest" | "safest") => {
        const rawRoute = routeLookup[clean(fare.mode)]?.[fare.route_number] ?? null;
        onSelect({ label, fareOption: fare, rawRoute, query, routeData: data });
    };

    return (
        <div className="flex w-full flex-col gap-2">
            <p className="text-[13px] text-muted">
                {clean(data.routes.origin)} → {clean(data.routes.destination)}
            </p>
            <InlineFareCard label="Fastest" fare={data.fares.fastest} onClick={() => pick(data.fares.fastest, "fastest")} />
            <InlineFareCard label="Cheapest" fare={data.fares.cheapest} onClick={() => pick(data.fares.cheapest, "cheapest")} />
            <InlineFareCard label="Best value" fare={data.fares.best_value} onClick={() => pick(data.fares.best_value, "safest")} />
        </div>
    );
}

// ── Booking Confirm prompt ─────────────────────────────────────────────────────────

function BookingConfirm({
    selected,
    onConfirm,
    onCancel,
}: {
    selected: SelectedRoute;
    onConfirm: (phone: string) => void;
    onCancel: () => void;
}) {
    const [phone, setPhone] = useState("");
    return (
        <div className="flex w-full flex-col gap-3 rounded-[var(--radius-sm)] border border-line bg-raised p-4">
            <div className="flex items-center justify-between gap-3">
                <p className="text-[15px] font-semibold text-ink">Confirm booking</p>
                <span className="text-[13px] text-muted">{LABEL_TITLE[selected.label]}</span>
            </div>

            <div className="text-[13px] text-muted">
                <p className="text-ink">
                    {clean(selected.fareOption.origin)} → {clean(selected.fareOption.destination)}
                </p>
                <p className="mt-1 flex flex-wrap items-center gap-x-2 tabular">
                    <ModeLabel mode={selected.fareOption.mode} />
                    <span>{selected.fareOption.duration_minutes} min</span>
                    <span className="font-semibold text-ink">₹{selected.fareOption.estimated_fare_inr}</span>
                </p>
            </div>

            {/* Optional phone for WhatsApp */}
            <div className="flex flex-col gap-1.5">
                <Label htmlFor="assistant-phone" className="text-[13px] font-normal text-muted leading-snug">
                    Phone number (optional, to get the ticket on WhatsApp)
                </Label>
                <Input
                    id="assistant-phone"
                    name="phone"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={phone}
                    onChange={e => setPhone(e.target.value)}
                    placeholder="9876543210"
                    className="h-10"
                />
            </div>

            <div className="flex gap-2">
                <Button type="button" onClick={() => onConfirm(phone)} className="flex-1">
                    Book and pay ₹{selected.fareOption.estimated_fare_inr}
                </Button>
                <Button type="button" variant="ghost" onClick={onCancel}>
                    Cancel
                </Button>
            </div>
        </div>
    );
}

// ── E-Ticket Card (inside chat bubble) ────────────────────────────────────────────

function ETicketCard({ result }: { result: BookingResult }) {
    return (
        <div className="w-full overflow-hidden rounded-[var(--radius-sm)] border border-line bg-raised">
            {/* Header */}
            <div className="flex items-start gap-2.5 border-b border-rule px-4 py-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-ok" strokeWidth={1.75} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-semibold text-ink">Booking confirmed</p>
                    <p className="text-[13px] text-muted">SafarLink e-ticket</p>
                </div>
                <div className="text-right">
                    <p className="text-[18px] font-semibold tabular text-ink">{result.pnr}</p>
                    <p className="text-[13px] text-muted">PNR</p>
                </div>
            </div>

            <div className="flex flex-col gap-3 px-4 py-3">
                <p className="text-[13px] text-ink">
                    {clean(result.origin)} → {clean(result.destination)}
                </p>

                {/* Segments */}
                {result.segments.length > 0 && (
                    <ul className="flex flex-col gap-2">
                        {result.segments.map((seg, i) => (
                            <li key={i} className="flex items-start gap-3 rounded-[var(--radius-sm)] bg-panel px-3 py-2">
                                <div className="min-w-0 flex-1">
                                    <ModeLabel mode={seg.mode} />
                                    <p className="truncate text-[13px] font-medium text-ink">{clean(seg.line_name)}</p>
                                    <p className="truncate text-[13px] text-muted">
                                        {clean(seg.from_stop)} → {clean(seg.to_stop)} · {seg.num_stops} {seg.num_stops === 1 ? "stop" : "stops"}
                                    </p>
                                </div>
                                <span className="shrink-0 text-[13px] font-semibold tabular text-ink">₹{seg.fare_inr.toFixed(0)}</span>
                            </li>
                        ))}
                    </ul>
                )}

                {/* Payment summary */}
                <dl className="flex flex-col gap-1 border-t border-rule pt-3 text-[13px]">
                    <div className="flex items-center justify-between">
                        <dt className="text-muted">Total paid</dt>
                        <dd className="text-[18px] font-semibold tabular text-ink">₹{result.total_fare_inr.toFixed(0)}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <dt className="text-muted">Payment ID</dt>
                        <dd className="truncate tabular text-ink">{result.payment_id}</dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <dt className="text-muted">Ticket ID</dt>
                        <dd className="tabular text-ink">{result.ticket_id.slice(0, 12)}…</dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                        <dt className="text-muted">Booked at</dt>
                        <dd className="text-ink">{result.booking_time}</dd>
                    </div>
                </dl>

                {/* WhatsApp notice */}
                {result.phone && (
                    <p className="rounded-[var(--radius-sm)] bg-ok-soft px-3 py-2 text-[13px] text-ok">
                        Ticket sent to WhatsApp ({result.phone})
                    </p>
                )}

                {/* Metro QR Code */}
                {result.qr_data && (
                    <div className="flex flex-col items-center gap-2 rounded-[var(--radius-sm)] border border-line p-3">
                        <p className="text-[13px] font-medium text-ink">Metro QR ticket: scan at the entry gate</p>
                        {/* QR codes need a white quiet zone to scan, in both themes */}
                        <div className="rounded-[var(--radius-sm)] bg-white p-2">
                            <img
                                src={result.qr_data}
                                alt={`QR code for PNR ${result.pnr}`}
                                width={140}
                                height={140}
                                onError={(e) => {
                                    (e.target as HTMLImageElement).style.display = "none";
                                }}
                            />
                        </div>
                        <p className="text-[13px] tabular text-muted">{result.pnr}</p>
                        <p className="text-center text-[13px] text-muted">Valid for one journey. Not transferable.</p>
                    </div>
                )}

                {/* Print / save as PDF, same as the booking page */}
                <Button type="button" variant="secondary" size="sm" className="w-full" onClick={() => window.print()}>
                    <Download strokeWidth={1.75} aria-hidden="true" />
                    Download ticket (PDF)
                </Button>
            </div>
        </div>
    );
}

// ── Message Bubble ────────────────────────────────────────────────────────────────

function MessageBubble({
    msg,
    onSelectRoute,
    selectedRoute,
    onConfirmBook,
    onCancelBook,
    phase,
}: {
    msg: Message;
    onSelectRoute: (r: SelectedRoute) => void;
    selectedRoute: SelectedRoute | null;
    onConfirmBook: (phone: string) => void;
    onCancelBook: () => void;
    phase: ChatPhase;
}) {
    const isUser = msg.role === "user";
    const isRefused = msg.role === "assistant" && msg.topic_allowed === false;
    const text = isUser ? msg.content : clean(msg.content);

    return (
        <div className={`flex ${isUser ? "justify-end" : "justify-start"}`}>
            <div className={`flex max-w-[88%] flex-col gap-1.5 ${isUser ? "items-end" : "items-start"}`}>
                {/* Route selection payload */}
                {msg.payload?.type === "routes" && (
                    <RouteSelection
                        data={msg.payload.data as Root}
                        onSelect={onSelectRoute}
                    />
                )}

                {/* Booking confirm */}
                {msg.payload?.type === "routes" && selectedRoute && phase === "booking_confirm" && selectedRoute.routeData === msg.payload.data && (
                    <BookingConfirm
                        selected={selectedRoute}
                        onConfirm={onConfirmBook}
                        onCancel={onCancelBook}
                    />
                )}

                {/* E-ticket */}
                {msg.payload?.type === "ticket" && (
                    <ETicketCard result={msg.payload.data as BookingResult} />
                )}

                {/* Text bubble */}
                {text && (
                    <div
                        className={`${isUser ? "whitespace-pre-wrap" : ""} min-w-0 rounded-[var(--radius)] px-3.5 py-2.5 text-[15px] leading-relaxed ${isUser
                            ? "rounded-br-[4px] bg-accent text-on-accent"
                            : isRefused
                                ? "rounded-bl-[4px] bg-warn-soft text-ink"
                                : "rounded-bl-[4px] bg-panel text-ink"
                            }`}
                    >
                        {isRefused && (
                            <p className="mb-1 flex items-center gap-1.5 text-[13px] font-medium text-warn">
                                <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                                Can't help with that here
                            </p>
                        )}
                        {isUser ? text : <Markdown>{text}</Markdown>}
                    </div>
                )}

                {!isUser && msg.sources && msg.sources.length > 0 && <SourceList sources={msg.sources} />}

                <span className="px-1 text-[13px] tabular text-muted">
                    {msg.timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
            </div>
        </div>
    );
}

// ── Sources under an answer ──────────────────────────────────────────────────────

/** "Sources: 1. Booking a pool seat (FAQ)": the numbers match the [n] markers in the answer. */
function SourceList({ sources }: { sources: AssistantSource[] }) {
    return (
        <div className="flex flex-col gap-0.5 px-1 text-[13px] text-muted">
            <p className="font-medium">Sources</p>
            <ol aria-label="Sources" className="flex flex-col gap-0.5">
                {sources.map(s => (
                    <li key={s.n}>
                        <span className="tabular">{s.n}.</span>{" "}
                        {s.heading === s.title ? s.title : `${s.heading} (${s.title})`}
                    </li>
                ))}
            </ol>
        </div>
    );
}

// ── Main Component ────────────────────────────────────────────────────────────────

export default function AppAssistantChat() {
    const [open, setOpen] = useState(false);
    const [input, setInput] = useState("");
    const [phase, setPhase] = useState<ChatPhase>("idle");
    const [selectedRoute, setSelectedRoute] = useState<SelectedRoute | null>(null);
    const [thinking, setThinking] = useState(false); // waiting for /app-assistant
    const [messages, setMessages] = useState<Message[]>([
        {
            id: "welcome",
            role: "assistant",
            content:
                "Hi, I'm the SafarLink assistant.\n\nAsk me how the app works, or tell me where you want to go and I'll plan the route and book your ticket.\n\nTry: \"Take me from FC Road to Pune Airport\"",
            topic_allowed: true,
            timestamp: new Date(),
        },
    ]);

    const bottomRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const launcherRef = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (open) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }, [messages, open]);

    useEffect(() => {
        if (open) setTimeout(() => inputRef.current?.focus(), 200);
    }, [open]);

    // Escape closes the panel and returns focus to the launcher
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                setOpen(false);
                launcherRef.current?.focus();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open]);

    const addMessage = (msg: Omit<Message, "id" | "timestamp">) =>
        setMessages(prev => [...prev, { ...msg, id: Date.now() + Math.random() + "", timestamp: new Date() }]);

    // ── Handle route selection ────────────────────────────────────────────────────

    const handleSelectRoute = (route: SelectedRoute) => {
        setSelectedRoute(route);
        setPhase("booking_confirm");
        addMessage({
            role: "assistant",
            content: `You picked the ${LABEL_TITLE[route.label].toLowerCase()} option by ${clean(route.fareOption.mode)}.\n\nFare: ₹${route.fareOption.estimated_fare_inr} · ${route.fareOption.duration_minutes} min · ${route.fareOption.distance_km} km\n\nReady to book?`,
        });
    };

    // ── Handle booking confirmation ───────────────────────────────────────────────

    const handleConfirmBook = async (phone: string) => {
        if (!selectedRoute) return;
        setPhase("payment_loading");
        addMessage({ role: "user", content: "Book and pay ₹" + selectedRoute.fareOption.estimated_fare_inr });
        addMessage({ role: "assistant", content: "Processing payment…" });

        // Mock 2-second payment delay
        await new Promise(res => setTimeout(res, 2000));

        const segments = buildSegmentsFromRoute(selectedRoute.rawRoute, selectedRoute.fareOption);
        const request: BookingRequest = {
            origin: selectedRoute.fareOption.origin,
            destination: selectedRoute.fareOption.destination,
            route_type: selectedRoute.label,
            transit_segments: segments,
            passenger_name: "SafarLink User",
            phone: phone || undefined,
            estimated_fare_inr: selectedRoute.fareOption.estimated_fare_inr,
        };

        try {
            const result = await bookJourney(request);
            setPhase("booked");
            setSelectedRoute(null);

            addMessage({
                role: "assistant",
                content: `Payment of ₹${result.total_fare_inr} received.\n\nYour ticket is confirmed. PNR: ${result.pnr}${phone ? "\n\nWe've sent the ticket to WhatsApp." : ""}`,
                payload: { type: "ticket", data: result },
            });
        } catch {
            setPhase("idle");
            addMessage({
                role: "assistant",
                content: "Booking failed. Check that the SafarLink server is running, then try again.",
            });
        }
    };

    const handleCancelBook = () => {
        setPhase("route_selection");
        setSelectedRoute(null);
        addMessage({ role: "assistant", content: "No problem. Pick a different option above." });
    };

    // ── Handle user message ───────────────────────────────────────────────────────

    const sendMessage = async (text: string) => {
        const q = text.trim();
        if (!q || thinking || phase === "route_loading" || phase === "payment_loading") return;

        addMessage({ role: "user", content: q });
        setInput("");

        // If user is confirming/cancelling during booking_confirm phase
        if (phase === "booking_confirm" && selectedRoute) {
            if (BOOK_INTENT_RE.test(q)) {
                await handleConfirmBook("");
            } else if (/\b(cancel|no|back|stop)\b/i.test(q)) {
                handleCancelBook();
            } else {
                addMessage({ role: "assistant", content: "Use \"Book and pay\" above to confirm, or \"Cancel\" to choose a different route." });
            }
            return;
        }

        // Detect route planning intent
        if (ROUTE_INTENT_RE.test(q)) {
            setPhase("route_loading");
            addMessage({ role: "assistant", content: "Finding routes…" });
            try {
                const data = await fetchChatbotRoute(q);
                const instead = plannerReply(data);
                if (instead) {
                    // A question ("Which 'Station' do you mean…?"), a refusal or no routes: nothing to book.
                    setPhase("idle");
                    addMessage({ role: "assistant", content: instead });
                    return;
                }
                setPhase("route_selection");
                addMessage({
                    role: "assistant",
                    content: `Here are your options from ${clean(data.routes.origin)} to ${clean(data.routes.destination)}. Pick one to book it:`,
                    payload: { type: "routes", data },
                });
            } catch {
                setPhase("idle");
                addMessage({
                    role: "assistant",
                    content: "Couldn't fetch routes. Check that the SafarLink AI service is running on port 8000, then try again.",
                    topic_allowed: false,
                });
            }
            return;
        }

        // Otherwise: general app Q&A
        setThinking(true);
        try {
            const resp = await fetchAppAssistant(q);
            addMessage({ role: "assistant", content: resp.answer, topic_allowed: resp.topic_allowed, sources: resp.sources });
        } catch {
            addMessage({
                role: "assistant",
                content: "Couldn't reach the assistant. Check that the server is running, then try again.",
                topic_allowed: false,
            });
        } finally {
            setThinking(false);
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(input); }
    };

    const isLoading = thinking || phase === "route_loading" || phase === "payment_loading";

    const loadingLabel =
        phase === "route_loading" ? "Finding routes…" :
            phase === "payment_loading" ? "Processing payment…" :
                "Thinking…";

    const showSuggestions = messages.length <= 1;

    const statusLine =
        phase === "route_selection" ? "Choose a route" :
            phase === "booking_confirm" ? "Ready to book" :
                phase === "booked" ? "Ticket confirmed" :
                    "Plan, book and get help";

    // Launcher sits above the bottom edge on phones so it never covers a page's primary action.
    const launcherPos = "right-[calc(env(safe-area-inset-right)+16px)] bottom-[calc(env(safe-area-inset-bottom)+80px)] sm:right-[calc(env(safe-area-inset-right)+24px)] sm:bottom-[calc(env(safe-area-inset-bottom)+24px)]";
    const panelPos = "right-[calc(env(safe-area-inset-right)+16px)] bottom-[calc(env(safe-area-inset-bottom)+140px)] sm:right-[calc(env(safe-area-inset-right)+24px)] sm:bottom-[calc(env(safe-area-inset-bottom)+84px)]";

    return (
        <>
            {/* ── Chat Panel ──────────────────────────────────────────────────── */}
            <AnimatePresence>
                {open && (
                    <motion.div
                        key="chat-panel"
                        id="safarlink-help-panel"
                        role="dialog"
                        aria-labelledby="safarlink-help-title"
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 12 }}
                        transition={{ duration: 0.18, ease: "easeOut" }}
                        className={`fixed z-50 flex w-[min(400px,calc(100vw-32px))] flex-col overflow-hidden rounded-[var(--radius)] border border-line bg-raised shadow-[0_16px_40px_-12px_rgb(0_0_0/0.25)] ${panelPos}`}
                        style={{ maxHeight: "min(640px, calc(100dvh - 180px))" }}
                    >
                        {/* Header */}
                        <div className="flex shrink-0 items-center gap-3 border-b border-rule px-4 py-3">
                            <div className="min-w-0 flex-1">
                                <h2 id="safarlink-help-title" className="text-[15px] font-semibold text-ink">SafarLink help</h2>
                                <p className="text-[13px] text-muted">{statusLine}</p>
                            </div>
                            <button
                                type="button"
                                onClick={() => setOpen(false)}
                                className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-sm)] text-muted transition-colors hover:bg-control hover:text-ink"
                                aria-label="Close help"
                            >
                                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                            </button>
                        </div>

                        {/* Messages */}
                        <div
                            role="log"
                            aria-live="polite"
                            aria-label="Conversation"
                            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4"
                        >
                            {messages.map(msg => (
                                <MessageBubble
                                    key={msg.id}
                                    msg={msg}
                                    onSelectRoute={handleSelectRoute}
                                    selectedRoute={selectedRoute}
                                    onConfirmBook={handleConfirmBook}
                                    onCancelBook={handleCancelBook}
                                    phase={phase}
                                />
                            ))}

                            {/* Loading indicator */}
                            {isLoading && (
                                <div className="flex justify-start">
                                    <p className="flex items-center gap-2 rounded-[var(--radius)] rounded-bl-[4px] bg-panel px-3.5 py-2.5 text-[15px] text-muted">
                                        <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} aria-hidden="true" />
                                        {loadingLabel}
                                    </p>
                                </div>
                            )}

                            {/* Quick suggestions on first open */}
                            {showSuggestions && !isLoading && (
                                <div className="flex flex-col gap-2 pt-1">
                                    <p className="text-[13px] text-muted">Try asking</p>
                                    <div className="flex flex-wrap gap-2">
                                        {SUGGESTIONS.map(s => (
                                            <button
                                                key={s}
                                                type="button"
                                                onClick={() => sendMessage(s)}
                                                className="rounded-[var(--radius-sm)] border border-line bg-raised px-3 py-1.5 text-left text-[13px] text-ink transition-colors hover:border-faint hover:bg-panel"
                                            >
                                                {s}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            <div ref={bottomRef} />
                        </div>

                        {/* Input */}
                        <form
                            className="flex shrink-0 items-center gap-2 border-t border-rule p-3"
                            onSubmit={(e) => { e.preventDefault(); sendMessage(input); }}
                        >
                            <Label htmlFor="assistant-message" className="sr-only">Message</Label>
                            <Input
                                id="assistant-message"
                                name="message"
                                ref={inputRef}
                                type="text"
                                autoComplete="off"
                                value={input}
                                onChange={e => setInput(e.target.value)}
                                onKeyDown={handleKeyDown}
                                placeholder={
                                    phase === "booking_confirm"
                                        ? "Type “book” to confirm or “cancel”…"
                                        : "Ask a question or say where you're going…"
                                }
                                disabled={isLoading}
                                className="h-10 flex-1"
                            />
                            <Button
                                type="submit"
                                size="icon"
                                disabled={isLoading || !input.trim()}
                                aria-label="Send message"
                            >
                                <Send strokeWidth={1.75} aria-hidden="true" />
                            </Button>
                        </form>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* ── Launcher ──────────────────────────────────────────────────────── */}
            <button
                ref={launcherRef}
                type="button"
                onClick={() => setOpen(v => !v)}
                className={`fixed z-50 flex h-12 w-12 items-center justify-center rounded-full bg-accent text-on-accent shadow-[0_8px_24px_-8px_rgb(0_0_0/0.35)] transition-[background-color,transform] duration-150 hover:bg-accent-hover active:scale-[0.96] ${launcherPos}`}
                aria-label={open ? "Close SafarLink help" : "Open SafarLink help"}
                aria-expanded={open}
                aria-controls="safarlink-help-panel"
            >
                {open
                    ? <X className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                    : <MessageCircle className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />}

                {/* Status mark when a ticket is booked */}
                {phase === "booked" && !open && (
                    <span className="absolute -right-0.5 -top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-ok text-ground ring-2 ring-ground">
                        <Check className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />
                    </span>
                )}
            </button>
        </>
    );
}
