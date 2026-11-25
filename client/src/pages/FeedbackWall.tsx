import { useState, useEffect } from "react";
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import { Bus, Car, CarTaxiFront, Check, Copy, Footprints, Loader2, Star, TrainFront } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import Navbar from "../components/Navbar";
import PageHeader, { Screen } from "../components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useUser } from "@clerk/clerk-react";
import { SERVER_URL } from "../config";

const SERVER = SERVER_URL;

interface Feedback {
    _id: string;
    userId: string;
    journeyType: "bus" | "metro" | "auto" | "pool" | "walk";
    origin: string;
    destination: string;
    routeAccuracy: number;
    comfortRating: number;
    waitTimeRating: number;
    overallRating: number;
    journeyTimeMatch: boolean;
    fareMatch: boolean;
    actualFare?: number;
    estimatedFare?: number;
    hasDriverFeedback: boolean;
    driverName?: string;
    driverOverallRating?: number;
    comment?: string;
    createdAt: string;
}

interface UserStats {
    totalFeedbacks: number;
    earnedMilestones: number[];
    availableCoupons: { code: string; discountPct: number; milestone: number; expiresAt: string }[];
    nextMilestone: number | null;
    feedbacksUntilNext: number;
    progressPct: number;
    averages: {
        routeAccuracy: number;
        comfort: number;
        waitTime: number;
        fareMatchRate: number;
        timeMatchRate: number;
    };
}

const MODE_META: Record<Feedback["journeyType"], { label: string; icon: LucideIcon; color: string }> = {
    bus: { label: "Bus", icon: Bus, color: "text-bus" },
    metro: { label: "Metro", icon: TrainFront, color: "text-metro" },
    auto: { label: "Auto", icon: CarTaxiFront, color: "text-auto" },
    pool: { label: "Car pool", icon: Car, color: "text-muted" },
    walk: { label: "Walk", icon: Footprints, color: "text-walk" },
};

const FILTERS = ["all", "bus", "metro", "auto", "pool", "walk"] as const;

const MILESTONES = [25, 50, 75, 100];

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });

const fmtRating = (v: number | undefined | null) =>
    typeof v === "number" && !Number.isNaN(v) ? (Math.round(v * 10) / 10).toString() : "—";

/** A rating as plain text ("4 of 5") with one decorative star. */
function Rating({ value, className = "" }: { value: number | undefined; className?: string }) {
    return (
        <span className={`inline-flex items-center gap-1 tabular ${className}`}>
            <Star className="h-3.5 w-3.5 text-muted" strokeWidth={1.75} aria-hidden="true" />
            {fmtRating(value)}<span className="text-muted"> of 5</span>
        </span>
    );
}

function FeedbackCard({ fb, isOwn }: { fb: Feedback; isOwn: boolean }) {
    const [expanded, setExpanded] = useState(false);
    const mode = MODE_META[fb.journeyType] ?? MODE_META.walk;
    const ModeIcon = mode.icon;
    const detailsId = `fb-details-${fb._id}`;

    return (
        <li className="space-y-3 rounded-[var(--radius-sm)] border border-line bg-raised p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                    <span className={`flex items-center gap-1.5 text-[13px] font-medium ${mode.color}`}>
                        <ModeIcon className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                        {mode.label}
                    </span>
                    {isOwn && <Badge variant="default" className="text-[13px]">You</Badge>}
                    <span className="text-[13px] text-muted tabular">{dateFmt.format(new Date(fb.createdAt))}</span>
                </div>
                <Rating value={fb.overallRating} className="text-[15px] font-medium text-ink" />
            </div>

            <p className="text-[15px] font-medium text-ink">
                {fb.origin}
                <span className="mx-1.5 text-muted" aria-hidden="true">→</span>
                <span className="sr-only"> to </span>
                {fb.destination}
            </p>

            <div className="flex flex-wrap gap-2">
                <Badge variant={fb.journeyTimeMatch ? "success" : "warning"} className="text-[13px]">
                    {fb.journeyTimeMatch ? "Time as estimated" : "Took longer or shorter"}
                </Badge>
                <Badge variant={fb.fareMatch ? "success" : "warning"} className="text-[13px] tabular">
                    {fb.fareMatch
                        ? "Fare as estimated"
                        : `Paid ${typeof fb.actualFare === "number" ? inr.format(fb.actualFare) : "—"}`}
                </Badge>
            </div>

            <button
                type="button"
                onClick={() => setExpanded(!expanded)}
                aria-expanded={expanded}
                aria-controls={detailsId}
                className="text-[13px] font-medium text-accent hover:underline"
            >
                {expanded ? "Hide details" : "Show details"}
            </button>

            {expanded && (
                <div id={detailsId} className="space-y-3 border-t border-rule pt-3">
                    <dl className="grid grid-cols-3 gap-2 text-[13px]">
                        {[
                            { label: "Route accuracy", val: fb.routeAccuracy },
                            { label: "Comfort", val: fb.comfortRating },
                            { label: "Wait time", val: fb.waitTimeRating },
                        ].map(({ label, val }) => (
                            <div key={label}>
                                <dt className="text-muted">{label}</dt>
                                <dd className="mt-0.5 text-ink tabular">{fmtRating(val)} of 5</dd>
                            </div>
                        ))}
                    </dl>
                    {fb.hasDriverFeedback && fb.driverName && (
                        <p className="text-[13px] text-muted">
                            Driver: <span className="font-medium text-ink">{fb.driverName}</span>
                            {fb.driverOverallRating ? <>, rated <span className="text-ink tabular">{fmtRating(fb.driverOverallRating)} of 5</span></> : null}
                        </p>
                    )}
                    {fb.comment && (
                        <blockquote className="border-l-2 border-line pl-3 text-[15px] text-ink">
                            {fb.comment}
                        </blockquote>
                    )}
                </div>
            )}
        </li>
    );
}

function CouponRow({ code, discountPct, expiresAt }: { code: string; discountPct: number; expiresAt: string }) {
    const [copied, setCopied] = useState(false);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            /* clipboard unavailable: the code is still visible to copy by hand */
        }
    };
    const expiry = expiresAt ? new Date(expiresAt) : null;
    return (
        <li className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-line bg-raised p-3">
            <div className="min-w-0">
                <p className="text-[15px] font-semibold tracking-wide text-ink tabular">{code}</p>
                <p className="text-[13px] text-muted">
                    {discountPct}% off
                    {expiry && !Number.isNaN(expiry.getTime()) ? ` · expires ${dateFmt.format(expiry)}` : ""}
                </p>
            </div>
            <Button variant="ghost" size="sm" onClick={copy} aria-label={copied ? `Copied ${code}` : `Copy code ${code}`}>
                {copied
                    ? <Check className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    : <Copy className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />}
                <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
            </Button>
        </li>
    );
}

export default function FeedbackWall() {
    const { user } = useUser();
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const [isDriverMode, setIsDriverMode] = useDriverMode();

    const [feedbacks, setFeedbacks] = useState<Feedback[]>([]);
    const [userStats, setUserStats] = useState<UserStats | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [filter, setFilter] = useState<string>("all");

    useEffect(() => {
        // Fetch all feedbacks via route-accuracy endpoint + history
        Promise.all([
            fetch(`${SERVER}/api/feedback/history/${user?.id ?? "anonymous"}`).then(r => r.json()),
            user?.id ? fetch(`${SERVER}/api/feedback/stats/${user.id}`).then(r => r.json()) : Promise.resolve(null),
        ]).then(([myFeedbacks, stats]) => {
            setFeedbacks(Array.isArray(myFeedbacks) ? myFeedbacks : []);
            setUserStats(stats);
            setLoadError(false);
            setLoading(false);
        }).catch(() => { setLoadError(true); setLoading(false); });
    }, [user?.id]);

    const filtered = filter === "all" ? feedbacks : feedbacks.filter(f => f.journeyType === filter);
    const nextMilestone = userStats?.nextMilestone ?? 25;
    const total = userStats?.totalFeedbacks ?? 0;

    const progressPct = Math.min(100, Math.max(0, userStats?.progressPct ?? 0));
    const tripWord = (n: number) => `${n} ${n === 1 ? "trip" : "trips"}`;

    return (
        <>
            <Navbar isWomenOnly={isWomenOnly} setIsWomenOnly={setIsWomenOnly} isDriverMode={isDriverMode} setIsDriverMode={setIsDriverMode} />

            <Screen>
                <PageHeader
                    title="Rider feedback"
                    subtitle="Your trip reviews, how closely our estimates matched your trips, and the coupons you've earned."
                />

                {/* Stats and rewards */}
                {userStats !== null && userStats.earnedMilestones && (
                    <div className="mt-8 grid grid-cols-1 gap-4 lg:grid-cols-12">
                        <section aria-labelledby="progress-title" className="rounded-[var(--radius)] bg-panel p-5 lg:col-span-8">
                            <h2 id="progress-title" className="text-[15px] font-semibold text-ink">Reviews and rewards</h2>
                            <p className="mt-3 text-[32px] font-normal leading-none text-ink tabular">{total}</p>
                            <p className="mt-1 text-[13px] text-muted">{total === 1 ? "review given" : "reviews given"}</p>

                            {nextMilestone && (
                                <div className="mt-5">
                                    <div
                                        className="h-2 w-full overflow-hidden rounded-full bg-control"
                                        role="progressbar"
                                        aria-label="Progress to your next coupon"
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        aria-valuenow={Math.round(progressPct)}
                                    >
                                        <div className="h-full rounded-full bg-accent" style={{ width: `${progressPct}%` }} />
                                    </div>
                                    <p className="mt-2 text-[13px] text-muted">
                                        <span className="font-medium text-ink tabular">{userStats.feedbacksUntilNext}</span> more{" "}
                                        {userStats.feedbacksUntilNext === 1 ? "review" : "reviews"} until your next 25% coupon at{" "}
                                        <span className="tabular">{nextMilestone}</span>.
                                    </p>
                                </div>
                            )}
                            {total >= 100 && !nextMilestone && (
                                <p className="mt-4 text-[13px] text-ok">You've earned every coupon milestone.</p>
                            )}

                            <ol className="mt-5 flex flex-wrap gap-2" aria-label="Coupon milestones">
                                {MILESTONES.map(m => {
                                    const done = userStats.earnedMilestones.includes(m);
                                    return (
                                        <li key={m}>
                                            <Badge variant={done ? "success" : "outline"} className="text-[13px] tabular">
                                                {done && <Check className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />}
                                                {m} reviews{done ? <span className="sr-only">, earned</span> : null}
                                            </Badge>
                                        </li>
                                    );
                                })}
                            </ol>
                        </section>

                        <section aria-labelledby="coupons-title" className="rounded-[var(--radius)] bg-panel p-5 lg:col-span-4">
                            <h2 id="coupons-title" className="text-[15px] font-semibold text-ink">Your coupons</h2>
                            {(userStats.availableCoupons ?? []).length > 0 ? (
                                <ul className="mt-3 space-y-2">
                                    {userStats.availableCoupons.slice(0, 3).map(c => (
                                        <CouponRow key={c.code} code={c.code} discountPct={c.discountPct} expiresAt={c.expiresAt} />
                                    ))}
                                </ul>
                            ) : (
                                <p className="mt-2 text-[15px] text-muted">
                                    No coupons yet. You earn a 25% coupon every 25 reviews.
                                </p>
                            )}
                        </section>

                        {total > 0 && userStats.averages && (
                            <section aria-labelledby="accuracy-title" className="rounded-[var(--radius)] bg-panel p-5 lg:col-span-12">
                                <h2 id="accuracy-title" className="text-[15px] font-semibold text-ink">How your trips matched our estimates</h2>
                                <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-3 lg:grid-cols-5">
                                    {[
                                        { label: "Route accuracy", value: `${fmtRating(userStats.averages.routeAccuracy)}`, unit: "of 5" },
                                        { label: "Comfort", value: `${fmtRating(userStats.averages.comfort)}`, unit: "of 5" },
                                        { label: "Wait time", value: `${fmtRating(userStats.averages.waitTime)}`, unit: "of 5" },
                                        { label: "Fare as estimated", value: `${Math.round(userStats.averages.fareMatchRate ?? 0)}%`, unit: `of ${tripWord(total)}` },
                                        { label: "Time as estimated", value: `${Math.round(userStats.averages.timeMatchRate ?? 0)}%`, unit: `of ${tripWord(total)}` },
                                    ].map(({ label, value, unit }) => (
                                        <div key={label}>
                                            <dt className="text-[13px] text-muted">{label}</dt>
                                            <dd className="mt-1">
                                                <span className="text-[24px] font-normal leading-none text-ink tabular">{value}</span>
                                                <span className="ml-1 text-[13px] text-muted tabular">{unit}</span>
                                            </dd>
                                        </div>
                                    ))}
                                </dl>
                            </section>
                        )}
                    </div>
                )}

                {/* Reviews */}
                <section aria-labelledby="reviews-title" className="mt-10">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h2 id="reviews-title" className="text-[18px] font-semibold text-ink">Your reviews</h2>
                        <span className="text-[13px] text-muted tabular">
                            {filtered.length} {filtered.length === 1 ? "review" : "reviews"}
                        </span>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter by mode">
                        {FILTERS.map(t => (
                            <button
                                key={t}
                                type="button"
                                aria-pressed={filter === t}
                                onClick={() => setFilter(t)}
                                className={`h-9 rounded-[var(--radius-sm)] px-3.5 text-[15px] font-medium transition-colors ${filter === t
                                    ? "bg-accent-soft text-accent"
                                    : "bg-control text-ink hover:bg-control-hover"}`}
                            >
                                {t === "all" ? "All" : MODE_META[t].label}
                            </button>
                        ))}
                    </div>

                    <div className="mt-4">
                        {loading ? (
                            <p className="flex items-center justify-center gap-2 py-16 text-[15px] text-muted" role="status">
                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading your feedback…
                            </p>
                        ) : loadError ? (
                            <p role="alert" className="rounded-[var(--radius)] bg-danger-soft p-5 text-[15px] text-danger">
                                Couldn't load your feedback. Check your connection and reload the page.
                            </p>
                        ) : filtered.length === 0 ? (
                            <div className="rounded-[var(--radius)] bg-panel px-5 py-12 text-center">
                                <h3 className="text-[15px] font-semibold text-ink">
                                    {feedbacks.length === 0
                                        ? "You haven't reviewed a trip yet"
                                        : `No ${MODE_META[filter as Feedback["journeyType"]]?.label.toLowerCase() ?? ""} reviews yet`}
                                </h3>
                                <p className="mx-auto mt-1 max-w-[48ch] text-[15px] text-muted">
                                    {feedbacks.length === 0
                                        ? "When you finish a trip in live tracking, we'll ask how it went. Your reviews show up here."
                                        : "Pick another mode to see the rest of your reviews."}
                                </p>
                            </div>
                        ) : (
                            <ul className="grid grid-cols-1 gap-2 md:grid-cols-2">
                                {filtered.map(fb => (
                                    <FeedbackCard key={fb._id} fb={fb} isOwn={fb.userId === user?.id} />
                                ))}
                            </ul>
                        )}
                    </div>
                </section>
            </Screen>
        </>
    );
}
