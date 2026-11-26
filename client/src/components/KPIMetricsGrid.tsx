interface KPIMetricsGridProps {
    duration: string;
    distance: string;
    price: number;
    calories: number;
    /** 0–100 from reported incidents near the route; null when the area has no reports. */
    safetyScore: number | null;
    co2: number;
}

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/** "45 mins" → "45 min" */
const shortMinutes = (s: string) => s.replace(/\bmins?\b/gi, "min");

export default function KPIMetricsGrid({ duration, distance, price, calories, safetyScore, co2 }: KPIMetricsGridProps) {
    const hasDistance = distance && distance !== "Varies";
    return (
        <div>
            <dl className="grid grid-cols-2 gap-4">
                <div>
                    <dt className="text-[13px] text-muted">Time</dt>
                    <dd className="tabular text-[24px] font-semibold leading-tight text-ink">{duration ? shortMinutes(duration) : "—"}</dd>
                    <dd className="tabular text-[13px] text-muted">{hasDistance ? distance : "Distance varies"}</dd>
                </div>
                <div>
                    <dt className="text-[13px] text-muted">Fare</dt>
                    <dd className="tabular text-[24px] font-semibold leading-tight text-ink">
                        {Number.isFinite(price) ? inr.format(price) : "—"}
                    </dd>
                </div>
            </dl>

            <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 border-t border-rule pt-3 text-[13px]">
                <div className="flex gap-1.5">
                    <dt className="text-muted">CO₂</dt>
                    <dd className="tabular text-ink">{co2} g</dd>
                </div>
                <div className="flex gap-1.5">
                    <dt className="text-muted">Calories</dt>
                    <dd className="tabular text-ink">{calories} kcal</dd>
                </div>
                <div className="flex gap-1.5">
                    <dt className="text-muted">Safety score</dt>
                    {safetyScore === null ? (
                        <dd className="tabular text-muted" title="No incidents have been reported near this route">—</dd>
                    ) : (
                        <dd className={`tabular font-medium ${safetyScore > 80 ? "text-ok" : "text-warn"}`}>{safetyScore}/100</dd>
                    )}
                </div>
            </dl>
        </div>
    );
}
