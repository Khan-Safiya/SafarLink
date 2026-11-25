import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Navigation, Ticket } from "lucide-react";
import JourneyTimeline from "../components/JourneyTimeline";
import Navbar from "../components/Navbar";
import PageHeader, { Screen } from "../components/PageHeader";
import TripStrip, { legsFromSteps, parseMinutes, type Leg, type LegMode } from "../components/TripStrip";
import type { Step as ChatbotStep } from "../types/chatbotRoute";
import type { BookingSegment } from "../types/booking";

const TYPE_LABEL: Record<string, string> = {
    fastest: "Fastest",
    cheapest: "Cheapest",
    safest: "Best value",
    eco: "Lowest emissions",
};

type TimelineStep = { type: 'walk' | 'metro' | 'bus' | 'auto' | 'bike'; duration: string; description: string; color?: string };

/** Strip legs for routes that did not come from the AI service (Dashboard routes). */
function legsFromTimelineSteps(steps: TimelineStep[]): Leg[] {
    const legs: Leg[] = [];
    for (const s of steps) {
        const mode: LegMode = s.type === "metro" || s.type === "bus" || s.type === "auto" ? s.type : "walk";
        const minutes = parseMinutes(s.duration || "");
        const last = legs[legs.length - 1];
        if (last && last.mode === mode) last.minutes += minutes;
        else legs.push({ mode, minutes });
    }
    return legs.filter((l) => l.minutes > 0);
}

/** Booking-friendly mode label (the AI service treats "Metro / Subway" as a metro ticket with a QR code). */
function bookingMode(raw: string): string {
    const m = raw.toLowerCase();
    if (/metro|subway|rail|train|tram/.test(m)) return "Metro / Subway";
    if (m.includes("bus")) return "Bus";
    if (/auto|cab|taxi|driv|car/.test(m)) return "Auto";
    return raw;
}

/**
 * Turn the route from either sender into booking segments:
 * - AI route assistant: route.chatbotRoute.steps (transit_info per transit step, DRIVING = auto)
 * - Dashboard: route.segments from GET /api/routes ({ mode, duration, cost, description })
 */
function buildBookingSegments(route: any, origin: string, destination: string): BookingSegment[] {
    const raw: ChatbotStep[] | undefined = route?.chatbotRoute?.steps;
    if (raw?.length) {
        const segs: BookingSegment[] = raw
            .filter((s) => s.travel_mode?.toUpperCase() === "TRANSIT" && s.transit_info)
            .map((s) => ({
                mode: bookingMode(s.transit_info!.vehicle_type || "bus"),
                line_name: s.transit_info!.line_name || bookingMode(s.transit_info!.vehicle_type || "bus"),
                from_stop: s.transit_info!.departure_stop,
                to_stop: s.transit_info!.arrival_stop,
                num_stops: s.transit_info!.num_stops ?? 0,
                fare_inr: 0, // filled in by the booking service
            }));
        if (!segs.length && raw.some((s) => s.travel_mode?.toUpperCase() === "DRIVING")) {
            segs.push({ mode: "Auto", line_name: "Auto / Cab", from_stop: origin, to_stop: destination, num_stops: 0, fare_inr: Number(route.price) || 0 });
        }
        return segs;
    }
    const dash: any[] = Array.isArray(route?.segments) ? route.segments : [];
    return dash
        .filter((s) => s && s.mode && s.mode !== "walking")
        .map((s) => {
            const desc: string = s.description || "";
            // Descriptions look like "Metro (Purple Line): Swargate to Shivajinagar"
            const stops = /:\s*(.+?)\s+to\s+(.+)$/i.exec(desc);
            return {
                mode: bookingMode(s.mode),
                line_name: desc.split(":")[0] || bookingMode(s.mode),
                from_stop: stops?.[1] ?? origin,
                to_stop: stops?.[2] ?? destination,
                num_stops: 0,
                fare_inr: Number(s.cost) || 0,
            };
        });
}

export default function RouteDetails() {
    const location = useLocation();
    const navigate = useNavigate();
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const [isDriverMode, setIsDriverMode] = useDriverMode();

    // Expecting route state to be passed from Dashboard navigation
    const route = location.state?.route;
    const originStr = location.state?.originStr;
    const destStr = location.state?.destStr;
    const originCoords = location.state?.originCoords;
    const destCoords = location.state?.destCoords;

    const navbar = (
        <Navbar
            isWomenOnly={isWomenOnly}
            setIsWomenOnly={setIsWomenOnly}
            isDriverMode={isDriverMode}
            setIsDriverMode={setIsDriverMode}
        />
    );

    if (!route) {
        return (
            <div className="min-h-screen">
                {navbar}
                <Screen>
                    <PageHeader title="No route selected" subtitle="Open this page from a route in your search results to see its steps." />
                    <div className="mt-6 flex flex-wrap gap-3">
                        <Button asChild>
                            <Link to="/dashboard">Plan a trip</Link>
                        </Button>
                        <Button asChild variant="secondary">
                            <Link to="/ai-route">Ask the route assistant</Link>
                        </Button>
                    </div>
                </Screen>
            </div>
        );
    }

    const rawSteps: ChatbotStep[] | undefined = route.chatbotRoute?.steps;
    const steps: TimelineStep[] = route.steps || [];

    // Enrich timeline steps with distance and transit details when the AI-service route is available
    const timelineSteps = steps.map((s, i) => {
        const raw = rawSteps && rawSteps.length === steps.length ? rawSteps[i] : undefined;
        const t = raw?.transit_info;
        return {
            ...s,
            distance: raw?.distance,
            line: t?.line_name || undefined,
            from: t?.departure_stop || undefined,
            to: t?.arrival_stop || undefined,
            stops: t?.num_stops,
        };
    });

    const legs = rawSteps ? legsFromSteps(rawSteps) : legsFromTimelineSteps(steps);
    const origin = originStr || 'Current location';
    const destination = destStr || 'Destination';
    const price = Number(route.price) || 0;
    const fare = price > 0 ? `₹${price}` : route.chatbotRoute ? "—" : "₹0";

    const figures: Array<{ label: string; value: string }> = [
        { label: "Travel time", value: route.duration || "—" },
        { label: "Distance", value: route.distance || "—" },
        { label: "Fare", value: fare },
    ];
    // CO2 and safety are only provided by Dashboard routes; the AI service doesn't return them.
    if (!route.chatbotRoute) {
        figures.push({ label: "CO₂", value: route.co2 != null ? `${route.co2} g` : "—" });
    }

    return (
        <div className="min-h-screen">
            {navbar}

            <Screen>
                <button
                    type="button"
                    onClick={() => navigate(-1)}
                    className="mb-4 inline-flex h-9 items-center gap-1.5 rounded-[var(--radius-sm)] px-2 -ml-2 text-[15px] text-muted transition-colors hover:bg-control hover:text-ink"
                >
                    <ArrowLeft className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    Back to routes
                </button>

                <PageHeader
                    title={`${origin} → ${destination}`}
                    subtitle="Check each step, then book your tickets or start live tracking."
                />

                {/* Summary */}
                <section aria-label="Trip summary" className="mt-8 rounded-[var(--radius)] bg-panel p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h2 className="text-[18px] font-semibold text-ink">Trip summary</h2>
                        {route.type && TYPE_LABEL[route.type] && (
                            <Badge variant="secondary" size="lg">{TYPE_LABEL[route.type]}</Badge>
                        )}
                    </div>

                    <dl className={`mt-4 grid grid-cols-2 gap-4 ${figures.length > 3 ? "sm:grid-cols-4" : "sm:grid-cols-3"}`}>
                        {figures.map((f) => (
                            <div key={f.label}>
                                <dt className="text-[13px] text-muted">{f.label}</dt>
                                <dd className="mt-0.5 text-[24px] font-semibold leading-tight tabular text-ink">{f.value}</dd>
                            </div>
                        ))}
                    </dl>

                    {legs.length > 0 && <TripStrip legs={legs} className="mt-5" />}

                    <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                        <Button
                            size="lg"
                            onClick={() => navigate('/booking', {
                                state: {
                                    origin,
                                    destination,
                                    routeType: route.type,
                                    fareInr: price > 0 ? price : undefined,
                                    segments: buildBookingSegments(route, origin, destination),
                                }
                            })}
                        >
                            <Ticket strokeWidth={1.75} aria-hidden="true" />
                            Book tickets
                        </Button>
                        <Button
                            size="lg"
                            variant="secondary"
                            onClick={() => navigate('/tracking', {
                                state: {
                                    route,
                                    // AI-assistant routes have no coordinates; the place names work for directions too
                                    origin: originCoords || originStr,
                                    destination: destCoords || destStr,
                                    originStr,
                                    destStr,
                                }
                            })}
                        >
                            <Navigation strokeWidth={1.75} aria-hidden="true" />
                            Start live tracking
                        </Button>
                    </div>
                </section>

                {/* Steps */}
                <section aria-labelledby="steps-title" className="mt-10">
                    <h2 id="steps-title" className="mb-5 text-[18px] font-semibold text-ink">Step by step</h2>
                    <JourneyTimeline steps={timelineSteps} />
                </section>
            </Screen>
        </div>
    );
}
