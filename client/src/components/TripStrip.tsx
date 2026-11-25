import type { Step } from "../types/chatbotRoute";

/**
 * SafarLink's signature element: a whole trip as one segmented bar.
 * Each leg's width is proportional to its minutes; colour encodes the mode
 * (walk = grey, auto = amber, bus = blue, metro = petrol teal).
 */
export type LegMode = "walk" | "auto" | "bus" | "metro" | "car";

export interface Leg {
    mode: LegMode;
    minutes: number;
    label?: string;
}

const MODE_COLOR: Record<LegMode, string> = {
    walk: "var(--walk)",
    auto: "var(--auto)",
    car: "var(--auto)",
    bus: "var(--bus)",
    metro: "var(--metro)",
};

const MODE_NAME: Record<LegMode, string> = {
    walk: "Walk",
    auto: "Auto",
    car: "Cab",
    bus: "Bus",
    metro: "Metro",
};

/** Parse "1 hour 4 mins" / "12 mins" into minutes. */
export function parseMinutes(text: string): number {
    const h = /(\d+)\s*h/i.exec(text);
    const m = /(\d+)\s*m/i.exec(text);
    return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0) || 0;
}

/** Turn AI-service route steps into strip legs, merging consecutive legs of the same mode. */
export function legsFromSteps(steps: Step[] = []): Leg[] {
    const legs: Leg[] = [];
    for (const s of steps) {
        const vt = (s.transit_info?.vehicle_type || "").toLowerCase();
        let mode: LegMode = "walk";
        if (s.travel_mode === "DRIVING") mode = "auto";
        else if (s.travel_mode === "TRANSIT") mode = /subway|metro|rail|train|tram/.test(vt) ? "metro" : "bus";
        const minutes = parseMinutes(s.duration);
        const last = legs[legs.length - 1];
        if (last && last.mode === mode) last.minutes += minutes;
        else legs.push({ mode, minutes, label: s.transit_info?.line_name });
    }
    return legs.filter((l) => l.minutes > 0);
}

export default function TripStrip({ legs, showLabels = true, className = "" }: { legs: Leg[]; showLabels?: boolean; className?: string }) {
    const total = legs.reduce((a, l) => a + l.minutes, 0);
    if (!total) return null;
    const summary = legs.map((l) => `${MODE_NAME[l.mode]} ${l.minutes} min`).join(", then ");
    return (
        <div className={className} role="img" aria-label={`Trip: ${summary}. ${total} min in total.`}>
            <div className="flex h-2 w-full gap-[3px] overflow-hidden rounded-full">
                {legs.map((l, i) => (
                    <span
                        key={i}
                        className="h-full first:rounded-l-full last:rounded-r-full"
                        style={{ flexGrow: l.minutes, flexBasis: 0, minWidth: 6, background: MODE_COLOR[l.mode] }}
                    />
                ))}
            </div>
            {showLabels && (
                <div className="mt-1.5 flex w-full gap-[3px] text-[13px] tabular text-muted" aria-hidden="true">
                    {legs.map((l, i) => (
                        <span key={i} className="min-w-0 truncate" style={{ flexGrow: l.minutes, flexBasis: 0, minWidth: 6 }}>
                            {l.minutes >= 4 || legs.length < 4 ? `${MODE_NAME[l.mode]} ${l.minutes}′` : ""}
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}
