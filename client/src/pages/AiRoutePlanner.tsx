import React, { useEffect, useRef, useState } from "react";
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import Markdown from "../components/Markdown";
import {
    Bus,
    Train,
    Car,
    AlertCircle,
    Loader2,
    Navigation,
    ChevronRight,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { streamPlan } from "../api/planStream";
import { plannerReply } from "../lib/plannerReply";
import type { Root, TransitOption, Route, FareOption } from "../types/chatbotRoute";
import Navbar from "../components/Navbar";
import PageHeader, { Screen } from "../components/PageHeader";
import TripStrip, { legsFromSteps } from "../components/TripStrip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import WeatherBanner from "../components/WeatherBanner";
import { useWeather } from "../hooks/useWeather";

// ─── Helpers ────────────────────────────────────────────────────────────────────

/** The AI service decorates labels with emoji ("Metro / Subway 🌂"); strip them for display. */
const clean = (s: string | null | undefined) =>
    (s ?? "").replace(/\p{Extended_Pictographic}/gu, "").replace(/️/g, "").replace(/[ \t]{2,}/g, " ").trim();

type ModeKey = "bus" | "metro" | "auto" | "other";

const MODE_META: Record<ModeKey, { icon: React.ElementType; text: string }> = {
    bus: { icon: Bus, text: "text-bus" },
    metro: { icon: Train, text: "text-metro" },
    auto: { icon: Car, text: "text-auto" },
    other: { icon: Navigation, text: "text-muted" },
};

function modeKey(mode: string): ModeKey {
    const m = mode.toLowerCase();
    if (/metro|subway|rail|train/.test(m)) return "metro";
    if (/bus/.test(m)) return "bus";
    if (/auto|cab|taxi|car|driv/.test(m)) return "auto";
    return "other";
}

function getMeta(mode: string) {
    return { ...MODE_META[modeKey(mode)], label: clean(mode) || mode };
}

function ModeLabel({ mode, className = "" }: { mode: string; className?: string }) {
    const meta = getMeta(mode);
    const Icon = meta.icon;
    return (
        <span className={`inline-flex items-center gap-1.5 text-[13px] font-medium ${meta.text} ${className}`}>
            <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            {meta.label}
        </span>
    );
}

const EXAMPLES = [
    "Shivajinagar to Hinjewadi",
    "Koregaon Park to Pune Airport",
    "Swargate to Pune Station by bus",
];

// ─── Route card ─────────────────────────────────────────────────────────────────

function RouteCard({ route, index, activeMode, fare }: { route: Route; index: number; activeMode: string; fare?: FareOption }) {
    const navigate = useNavigate();

    // Build adapted route state for RouteDetails page
    const handleClick = () => {
        // Convert chatbot route steps into the format JourneyTimeline expects
        const adaptedSteps = route.steps.map((s) => {
            let type = "walk";
            const m = s.travel_mode.toUpperCase();
            if (m === "TRANSIT") {
                const vt = (s.transit_info?.vehicle_type || "").toLowerCase();
                if (vt.includes("metro") || vt.includes("subway")) type = "metro";
                else if (vt.includes("bus")) type = "bus";
                else type = "bus";
            } else if (m === "DRIVING") type = "auto";
            else if (m === "WALKING") type = "walk";
            return {
                type,
                duration: s.duration,
                description: s.instruction,
            };
        });

        const adaptedRoute = {
            type: index === 0 ? "fastest" : index === 1 ? "cheapest" : "safest",
            duration: route.total_duration,
            distance: route.total_distance,
            price: fare?.estimated_fare_inr ?? 0,
            calories: 0,
            co2: 0,
            safetyScore: null, // the AI planner has no incident data yet
            steps: adaptedSteps,
            // Keep raw chatbot route for reference
            chatbotRoute: route,
        };

        navigate("/route-details", {
            state: {
                route: adaptedRoute,
                originStr: route.origin,
                destStr: route.destination,
                originCoords: null,
                destCoords: null,
            },
        });
    };

    const legs = legsFromSteps(route.steps);

    return (
        <button
            type="button"
            onClick={handleClick}
            className="group block w-full rounded-[var(--radius-sm)] border border-line bg-raised p-4 text-left transition-colors hover:border-faint"
        >
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <ModeLabel mode={activeMode} />
                        <span className="text-[13px] text-muted">Option {index + 1}</span>
                    </div>
                    <p className="mt-1 text-[24px] font-semibold leading-tight tabular text-ink">{route.total_duration}</p>
                    <p className="mt-0.5 text-[13px] tabular text-muted">
                        {route.total_distance}
                        {" · "}
                        {fare ? `about ₹${fare.estimated_fare_inr}` : "fare not available"}
                        {" · "}
                        {route.steps.length} {route.steps.length === 1 ? "step" : "steps"}
                    </p>
                </div>
                <span className="mt-1 flex shrink-0 items-center gap-1 text-[13px] font-medium text-accent">
                    Details
                    <ChevronRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </span>
            </div>
            {legs.length > 0 && <TripStrip legs={legs} className="mt-4" />}
        </button>
    );
}

// ─── Transit Mode Panel ─────────────────────────────────────────────────────────

function TransitPanel({ option, fares }: { option: TransitOption; fares: Root["fares"] }) {
    if (!option.available) {
        return (
            <p className="rounded-[var(--radius-sm)] border border-line bg-raised p-4 text-[15px] text-muted">
                No {clean(option.mode).toLowerCase()} routes are available for this trip. Try another mode.
            </p>
        );
    }

    const fareFor = (r: Route) =>
        // Compare cleaned labels: in heavy rain the route agent adds an emoji to "Metro / Subway"
        fares.ranked_by_cost.find((f) => clean(f.mode) === clean(option.mode) && f.route_number === r.route_number);

    return (
        <div className="flex flex-col gap-3">
            {option.routes.map((route, i) => (
                <RouteCard key={route.route_number} route={route} index={i} activeMode={option.mode} fare={fareFor(route)} />
            ))}
        </div>
    );
}

// ─── Fare Row ───────────────────────────────────────────────────────────────────

function FareRow({ fare, rank }: { fare: FareOption; rank?: number }) {
    return (
        <li className="flex items-center gap-3 border-b border-rule py-3 last:border-0">
            {rank !== undefined && (
                <span className="w-5 shrink-0 text-[13px] tabular text-muted">{rank}</span>
            )}
            <div className="min-w-0 flex-1">
                <p className="truncate">
                    <ModeLabel mode={fare.mode} />
                    {fare.actual_fare && (
                        <span className="ml-2 text-[13px] text-muted">{clean(fare.actual_fare)}</span>
                    )}
                </p>
                <p className="text-[13px] tabular text-muted">
                    Route {fare.route_number} · {fare.distance_km} km · {fare.duration_minutes} min
                </p>
            </div>
            <div className="shrink-0 text-right">
                <p className="text-[15px] font-semibold tabular text-ink">₹{fare.estimated_fare_inr}</p>
                {fare.fare_source && <p className="text-[13px] text-muted">{clean(fare.fare_source)}</p>}
            </div>
        </li>
    );
}

// ─── Fare summary (cheapest / fastest / best value) ─────────────────────────────

function FareSummary({ fares, routes }: { fares: Root["fares"]; routes: Root["routes"] }) {
    const navigate = useNavigate();

    // Build a lookup: mode → route_number → Route object
    const routeLookup: Record<string, Record<number, Route>> = {};
    routes.transit_options.forEach((opt) => {
        if (!opt.available) return;
        opt.routes.forEach((r) => {
            const key = clean(opt.mode);
            if (!routeLookup[key]) routeLookup[key] = {};
            routeLookup[key][r.route_number] = r;
        });
    });

    const buildAdaptedRoute = (fare: Root["fares"]["best_value"], label: "fastest" | "cheapest" | "safest") => {
        const rawRoute = routeLookup[clean(fare.mode)]?.[fare.route_number];
        const adaptedSteps = rawRoute
            ? rawRoute.steps.map((s) => {
                let type = "walk";
                const m = s.travel_mode.toUpperCase();
                if (m === "TRANSIT") {
                    const vt = (s.transit_info?.vehicle_type || "").toLowerCase();
                    type = vt.includes("metro") || vt.includes("subway") ? "metro" : "bus";
                } else if (m === "DRIVING") type = "auto";
                return { type, duration: s.duration, description: s.instruction };
            })
            : [];

        return {
            type: label,
            duration: rawRoute?.total_duration ?? `${fare.duration_minutes} min`,
            distance: rawRoute?.total_distance ?? `${fare.distance_km} km`,
            price: fare.estimated_fare_inr,
            calories: 0,
            co2: 0,
            safetyScore: null, // the AI planner has no incident data yet
            steps: adaptedSteps,
            chatbotRoute: rawRoute,
        };
    };

    const handleNavigate = (fare: Root["fares"]["best_value"], label: "fastest" | "cheapest" | "safest") => {
        const adaptedRoute = buildAdaptedRoute(fare, label);
        navigate("/route-details", {
            state: {
                route: adaptedRoute,
                originStr: fare.origin,
                destStr: fare.destination,
                originCoords: null,
                destCoords: null,
            },
        });
    };

    const picks: Array<{ fare: FareOption; title: string; label: "fastest" | "cheapest" | "safest" }> = [
        { fare: fares.cheapest, title: "Cheapest", label: "cheapest" },
        { fare: fares.fastest, title: "Fastest", label: "fastest" },
        { fare: fares.best_value, title: "Best value", label: "safest" },
    ];

    return (
        <section aria-labelledby="fare-summary-title">
            <h2 id="fare-summary-title" className="sr-only">Fare summary</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                {picks.map(({ fare, title, label }) => (
                    <button
                        key={title}
                        type="button"
                        onClick={() => handleNavigate(fare, label)}
                        className="flex flex-col rounded-[var(--radius)] bg-panel p-5 text-left transition-colors hover:bg-control"
                    >
                        <span className="text-[15px] font-semibold text-ink">{title}</span>
                        <ModeLabel mode={fare.mode} className="mt-1" />
                        <span className="mt-4 flex items-baseline gap-4">
                            <span className="text-[28px] font-semibold leading-none tabular text-ink">₹{fare.estimated_fare_inr}</span>
                            <span className="text-[20px] font-semibold leading-none tabular text-ink">
                                {fare.duration_minutes}
                                <span className="ml-1 text-[13px] font-normal text-muted">min</span>
                            </span>
                        </span>
                        <span className="mt-2 text-[13px] tabular text-muted">
                            {fare.distance_km} km · route {fare.route_number}
                        </span>
                    </button>
                ))}
            </div>
        </section>
    );
}

// ─── Fares Panel ────────────────────────────────────────────────────────────────

function FaresPanel({ fares }: { fares: Root["fares"] }) {
    const [fareView, setFareView] = useState<"cost" | "speed">("cost");
    const list = fareView === "cost" ? fares.ranked_by_cost : fares.ranked_by_speed;

    return (
        <section aria-labelledby="all-fares-title" className="rounded-[var(--radius)] bg-panel p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h2 id="all-fares-title" className="text-[18px] font-semibold text-ink">All fares</h2>
                    <p className="text-[13px] text-muted">
                        {clean(fares.origin)} → {clean(fares.destination)}
                    </p>
                </div>
                <div role="group" aria-label="Sort fares" className="flex rounded-[var(--radius-sm)] bg-control p-0.5 text-[13px] font-medium">
                    {(["cost", "speed"] as const).map((v) => (
                        <button
                            key={v}
                            type="button"
                            aria-pressed={fareView === v}
                            onClick={() => setFareView(v)}
                            className={`h-8 rounded-[6px] px-3 transition-colors ${fareView === v ? "bg-raised text-ink" : "text-muted hover:text-ink"}`}
                        >
                            {v === "cost" ? "By cost" : "By speed"}
                        </button>
                    ))}
                </div>
            </div>

            <ul className="mt-3">
                {list.map((fare, i) => (
                    <FareRow key={`${fare.mode}-${fare.route_number}-${i}`} fare={fare} rank={i + 1} />
                ))}
            </ul>
        </section>
    );
}

// ─── Buddy Panel ────────────────────────────────────────────────────────────────

function BuddyPanel({ buddy }: { buddy: Root["buddy"] }) {
    const displayText =
        buddy.answer ??
        (buddy.type === "route"
            ? "Here are the best routes for your journey."
            : buddy.type === "fare"
                ? "Here's the fare comparison for your journey."
                : "Here is the information you requested.");

    return (
        <section aria-label="Assistant's answer" className="rounded-[var(--radius)] bg-panel p-5">
            <p className="text-[13px] text-muted">Route assistant</p>
            <Markdown className="mt-1 text-[15px] leading-relaxed text-ink">{clean(displayText)}</Markdown>
        </section>
    );
}

// ─── Main Page ──────────────────────────────────────────────────────────────────

export default function AiRoutePlanner() {
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const [isDriverMode, setIsDriverMode] = useDriverMode();

    const [query, setQuery] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [result, setResult] = useState<Root | null>(null);
    const [activeTab, setActiveTab] = useState(0);
    const [steps, setSteps] = useState<string[]>([]);
    const [recommendation, setRecommendation] = useState<string | null>(null);
    const inFlight = useRef<AbortController | null>(null);
    // Leaving the page stops a plan that's still streaming.
    useEffect(() => () => inFlight.current?.abort(), []);

    // ── Monsoon-adaptive weather ────────────────────
    const { weather } = useWeather();

    const handleSearch = async () => {
        const q = query.trim();
        if (!q) return;
        inFlight.current?.abort(); // a new search replaces one still running
        const controller = new AbortController();
        inFlight.current = controller;
        setLoading(true);
        setError(null);
        setNotice(null);
        setResult(null);
        setSteps([]);
        setRecommendation(null);
        try {
            const plan = await streamPlan(q, {
                signal: controller.signal,
                onProgress: (p) => setSteps((prev) => [...prev, p.label]),
            });
            const data = plan.legacy as unknown as Root;
            const instead = plan.status === "ok" ? plannerReply(data) : (plan.clarify ?? plan.answer ?? plannerReply(data));
            if (instead) {
                setNotice(instead); // the planner's question, refusal or "no routes"
                return;
            }
            setResult(data);
            setRecommendation(plan.explanation ?? null);

            // Default tab: first available mode
            const firstAvail = data.routes.transit_options.findIndex((t) => t.available);
            setActiveTab(firstAvail >= 0 ? firstAvail : 0);
        } catch (err) {
            if (controller.signal.aborted) return;
            const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
            setError(`We couldn't plan that trip right now${detail}. Try again in a moment.`);
        } finally {
            if (inFlight.current === controller) setLoading(false);
        }
    };

    const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        handleSearch();
    };

    const activeOption = result?.routes.transit_options[activeTab];

    return (
        <div className="min-h-screen">
            <Navbar
                isWomenOnly={isWomenOnly}
                setIsWomenOnly={setIsWomenOnly}
                isDriverMode={isDriverMode}
                setIsDriverMode={setIsDriverMode}
            />

            <Screen>
                <PageHeader
                    title="Route assistant"
                    subtitle="Describe your trip in your own words to compare bus, metro and auto routes with fares."
                />

                {/* Monsoon weather advisory */}
                {weather.is_raining && (
                    <div className="mt-6">
                        <WeatherBanner weather={weather} compact />
                    </div>
                )}

                {/* Query */}
                <form onSubmit={handleSubmit} className="mt-6 rounded-[var(--radius)] bg-panel p-5">
                    <Label htmlFor="route-query" className="text-[15px]">Where are you going?</Label>
                    <div className="mt-2.5 flex flex-col gap-3 sm:flex-row">
                        <Input
                            id="route-query"
                            name="route-query"
                            type="text"
                            autoComplete="off"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="Shivajinagar to Hinjewadi…"
                            className="sm:flex-1"
                        />
                        <Button type="submit" size="lg" disabled={loading || !query.trim()} className="h-11">
                            {loading && <Loader2 className="animate-spin" strokeWidth={1.75} aria-hidden="true" />}
                            {loading ? "Finding routes…" : "Find routes"}
                        </Button>
                    </div>
                </form>

                <p aria-live="polite" className="sr-only">
                    {loading
                        ? "Finding routes…"
                        : result
                            ? `Routes found from ${clean(result.routes.origin)} to ${clean(result.routes.destination)}.`
                            : ""}
                </p>

                <div className="mt-8">
                    {/* The planner asked which place you meant, or had nothing to plan */}
                    {notice && (
                        <p role="status" aria-live="polite" className="rounded-[var(--radius)] bg-panel p-5 text-[15px] text-ink">
                            {notice}
                        </p>
                    )}

                    {/* Error */}
                    {error && (
                        <div role="alert" className="flex flex-col gap-3 rounded-[var(--radius)] bg-danger-soft p-5 text-danger sm:flex-row sm:items-center sm:justify-between">
                            <p className="flex items-start gap-2.5 text-[15px]">
                                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                                {error}
                            </p>
                            <Button type="button" variant="secondary" onClick={handleSearch} disabled={!query.trim()}>
                                Try again
                            </Button>
                        </div>
                    )}

                    {/* Loading: each planning step as it finishes */}
                    {loading && (
                        <div>
                            <ol aria-label="Planning progress" className="space-y-1.5">
                                {steps.map((label) => (
                                    <li key={label} className="flex items-center gap-2 text-[15px] text-ink">
                                        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" />
                                        {label}
                                    </li>
                                ))}
                                <li className="flex items-center gap-2 text-[15px] text-muted">
                                    <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} aria-hidden="true" />
                                    {steps.length ? "Working…" : "Finding routes…"}
                                </li>
                            </ol>
                            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3" aria-hidden="true">
                                {[0, 1, 2].map((i) => (
                                    <div key={i} className="h-36 rounded-[var(--radius)] bg-control" />
                                ))}
                            </div>
                            <div className="mt-4 h-40 rounded-[var(--radius)] bg-control" aria-hidden="true" />
                        </div>
                    )}

                    {/* Results */}
                    {result && !loading && (
                        <div className="flex flex-col gap-8">
                            {recommendation && (
                                <section aria-labelledby="recommendation-title" className="rounded-[var(--radius)] bg-panel p-5">
                                    <h2 id="recommendation-title" className="text-[13px] font-medium text-muted">Recommendation</h2>
                                    <p className="mt-1.5 text-[16px] text-ink">{recommendation}</p>
                                </section>
                            )}
                            <BuddyPanel buddy={result.buddy} />

                            <FareSummary fares={result.fares} routes={result.routes} />

                            {/* Routes by mode */}
                            <section aria-labelledby="routes-title" className="rounded-[var(--radius)] bg-panel p-5">
                                <h2 id="routes-title" className="text-[18px] font-semibold text-ink">Routes by mode</h2>
                                <p className="text-[13px] text-muted">
                                    {clean(result.routes.origin)} → {clean(result.routes.destination)}
                                </p>

                                <div role="tablist" aria-label="Travel mode" className="mt-4 flex flex-wrap gap-2">
                                    {result.routes.transit_options.map((opt, idx) => {
                                        const meta = getMeta(opt.mode);
                                        const Icon = meta.icon;
                                        const isActive = idx === activeTab;
                                        return (
                                            <button
                                                key={opt.mode}
                                                type="button"
                                                role="tab"
                                                aria-selected={isActive}
                                                onClick={() => opt.available && setActiveTab(idx)}
                                                disabled={!opt.available}
                                                className={`flex h-10 items-center gap-2 rounded-[var(--radius-sm)] px-3.5 text-[15px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${isActive
                                                    ? "bg-accent-soft text-ink"
                                                    : "bg-raised text-ink hover:bg-control"
                                                    }`}
                                            >
                                                <Icon className={`h-4 w-4 ${meta.text}`} strokeWidth={1.75} aria-hidden="true" />
                                                {meta.label}
                                                <span className="text-[13px] tabular text-muted">
                                                    {opt.available ? opt.routes.length : "none"}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>

                                <div role="tabpanel" className="mt-4">
                                    {activeOption && <TransitPanel option={activeOption} fares={result.fares} />}
                                </div>
                            </section>

                            <FaresPanel fares={result.fares} />
                        </div>
                    )}

                    {/* Empty state */}
                    {!result && !loading && !error && !notice && (
                        <div className="rounded-[var(--radius)] border border-line p-5">
                            <h2 className="text-[15px] font-semibold text-ink">Type a start and an end point</h2>
                            <p className="mt-1 max-w-[60ch] text-[15px] text-muted">
                                Name two places in Pune, like a neighbourhood, landmark or station. You'll see the
                                cheapest, fastest and best-value options, then every bus, metro and auto route with its fare.
                            </p>
                            <div className="mt-4 flex flex-wrap gap-2">
                                {EXAMPLES.map((ex) => (
                                    <button
                                        key={ex}
                                        type="button"
                                        onClick={() => setQuery(ex)}
                                        className="h-9 rounded-[var(--radius-sm)] bg-control px-3 text-[13px] text-ink transition-colors hover:bg-control-hover"
                                    >
                                        {ex}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </Screen>
        </div>
    );
}
