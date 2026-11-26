import { CheckCircle2, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import KPIMetricsGrid from "./KPIMetricsGrid";
import TripStrip, { parseMinutes, type Leg, type LegMode } from "./TripStrip";

export interface RouteOption {
    id: string;
    type: 'fastest' | 'cheapest' | 'safest' | 'eco';
    duration: string;
    distance: string;
    price: number;
    calories: number;
    co2: number; // in grams
    safetyScore: number | null; // 0-100, null when the area has no incident reports
    tags: string[];
    steps?: any[]; // For timeline
    segments?: any[];
}

interface RouteCardProps {
    route: RouteOption;
    selected: boolean;
    onSelect: (route: RouteOption) => void;
    originStr: string;
    destStr: string;
    originCoords: string;
    destCoords: string;
}

const TYPE_LABEL: Record<RouteOption['type'], string> = {
    fastest: "Fastest",
    cheapest: "Cheapest",
    safest: "Safest",
    eco: "Lowest emissions",
};

/** Map a dashboard route step type ("walk", "metro", "auto", …) to a strip mode. */
function toLegMode(type: string = ""): LegMode {
    const t = type.toLowerCase();
    if (t.includes("walk")) return "walk";
    if (/metro|train|rail|subway|tram/.test(t)) return "metro";
    if (t.includes("bus")) return "bus";
    if (/car|cab|taxi/.test(t)) return "car";
    return "auto";
}

/** Build TripStrip legs from RouteOption steps, merging consecutive legs of the same mode. */
function legsFromRouteSteps(steps: any[] = []): Leg[] {
    const legs: Leg[] = [];
    for (const s of steps) {
        const mode = toLegMode(s?.type);
        const minutes = typeof s?.duration === "number" ? s.duration : parseMinutes(String(s?.duration ?? ""));
        const last = legs[legs.length - 1];
        if (last && last.mode === mode) last.minutes += minutes;
        else legs.push({ mode, minutes });
    }
    return legs.filter((l) => l.minutes > 0);
}

export default function RouteCard({ route, selected, onSelect, originStr, destStr, originCoords, destCoords }: RouteCardProps) {
    const legs = legsFromRouteSteps(route.steps);

    return (
        <Link
            to="/route-details"
            state={{ route, originStr, destStr, originCoords, destCoords }}
            onClick={() => onSelect(route)}
            className={`group block rounded-[var(--radius)] border p-4 transition-colors ${selected
                ? "border-accent bg-accent-soft"
                : "border-line bg-raised hover:border-faint"
                }`}
        >
            <div className="mb-3 flex items-center justify-between gap-3">
                <h3 className="text-[15px] font-semibold text-ink">{TYPE_LABEL[route.type] ?? "Route"}</h3>
                <span className="flex items-center gap-1 text-[13px] text-muted">
                    {selected && (
                        <>
                            <CheckCircle2 className="h-4 w-4 text-accent" strokeWidth={1.75} aria-hidden="true" />
                            <span className="sr-only">Selected.</span>
                        </>
                    )}
                    <span className="group-hover:text-ink">Details</span>
                    <ChevronRight className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                </span>
            </div>

            {legs.length > 0 && <TripStrip legs={legs} className="mb-4" />}

            <KPIMetricsGrid
                duration={route.duration}
                distance={route.distance}
                price={route.price}
                calories={route.calories}
                safetyScore={route.safetyScore}
                co2={route.co2}
            />
        </Link>
    );
}
