import type { LucideIcon } from "lucide-react";
import { Footprints, TrainFront, CarFront, BusFront, Bike } from "lucide-react";

interface Step {
    type: 'walk' | 'metro' | 'bus' | 'auto' | 'bike';
    duration: string;
    description: string;
    color?: string;
    /** Optional extras shown when the route came from the AI service. */
    distance?: string;
    line?: string;
    from?: string;
    to?: string;
    stops?: number;
}

interface JourneyTimelineProps {
    steps: Step[];
}

const MODE: Record<string, { icon: LucideIcon; label: string; text: string; dot: string }> = {
    walk: { icon: Footprints, label: "Walk", text: "text-walk", dot: "bg-walk" },
    metro: { icon: TrainFront, label: "Metro", text: "text-metro", dot: "bg-metro" },
    bus: { icon: BusFront, label: "Bus", text: "text-bus", dot: "bg-bus" },
    auto: { icon: CarFront, label: "Auto / cab", text: "text-auto", dot: "bg-auto" },
    bike: { icon: Bike, label: "Bike", text: "text-walk", dot: "bg-walk" },
};

/** Vertical list of trip steps, one small mode-coloured marker per step. */
export default function JourneyTimeline({ steps }: JourneyTimelineProps) {
    if (!steps.length) {
        return <p className="text-[15px] text-muted">Step-by-step directions aren't available for this route.</p>;
    }

    return (
        <ol className="flex flex-col">
            {steps.map((step, idx) => {
                const meta = MODE[step.type] ?? MODE.walk;
                const Icon = meta.icon;
                const isLast = idx === steps.length - 1;
                const facts = [step.distance, step.duration].filter(Boolean).join(" · ");

                return (
                    <li key={idx} className="grid grid-cols-[20px_1fr] gap-x-3">
                        {/* Marker + plain connector */}
                        <div className="flex flex-col items-center pt-[7px]" aria-hidden="true">
                            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${meta.dot}`} />
                            {!isLast && <span className="mt-1.5 w-px flex-1 bg-line" />}
                        </div>

                        <div className={`min-w-0 ${isLast ? "" : "pb-6"}`}>
                            <p className={`flex items-center gap-1.5 text-[13px] font-medium ${meta.text}`}>
                                <Icon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                                {meta.label}
                                {step.line && <span className="text-ink">· {step.line}</span>}
                            </p>
                            <p className="mt-0.5 text-[15px] text-ink">{step.description}</p>
                            {(step.from || step.to) && (
                                <p className="mt-0.5 text-[13px] text-muted">
                                    {step.from ?? "—"} → {step.to ?? "—"}
                                    {typeof step.stops === "number" && step.stops > 0 && ` · ${step.stops} ${step.stops === 1 ? "stop" : "stops"}`}
                                </p>
                            )}
                            {facts && <p className="mt-0.5 text-[13px] tabular text-muted">{facts}</p>}
                        </div>
                    </li>
                );
            })}
        </ol>
    );
}
