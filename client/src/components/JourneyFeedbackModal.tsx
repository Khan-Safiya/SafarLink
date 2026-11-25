import { useId, useState } from "react";
import { Star, CheckCircle2, ThumbsUp, ThumbsDown } from "lucide-react";
import { SERVER_URL } from "../config";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const SERVER = SERVER_URL;

interface FeedbackModalProps {
    userId: string;
    journeyId: string;
    journeyType: "bus" | "metro" | "auto" | "pool" | "walk";
    origin: string;
    destination: string;
    estimatedJourneyMinutes?: number;
    estimatedFare?: number;
    // Driver info — only needed for auto/pool
    driverId?: string;
    driverName?: string;
    onClose: () => void;
}

function StarRating({ label, hint, value, onChange }: { label: string; hint?: string; value: number; onChange: (v: number) => void }) {
    const [hover, setHover] = useState(0);
    const id = useId();
    return (
        <div role="group" aria-labelledby={`${id}-label`} aria-describedby={hint ? `${id}-hint` : undefined}>
            <p id={`${id}-label`} className="text-[15px] font-medium text-ink">{label}</p>
            {hint && <p id={`${id}-hint`} className="text-[13px] text-muted">{hint}</p>}
            <div className="mt-1.5 flex gap-1" onMouseLeave={() => setHover(0)}>
                {[1, 2, 3, 4, 5].map(s => {
                    const filled = s <= (hover || value);
                    return (
                        <button
                            key={s}
                            type="button"
                            onClick={() => onChange(s)}
                            onMouseEnter={() => setHover(s)}
                            aria-label={`Rate ${s} out of 5`}
                            aria-pressed={value === s}
                            className="flex size-10 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-control"
                        >
                            <Star
                                className={`size-6 transition-colors ${filled ? "fill-accent text-accent" : "text-faint"}`}
                                strokeWidth={1.75}
                                aria-hidden="true"
                            />
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

function BoolPick({ label, value, onChange }: { label: string; value: boolean | null; onChange: (v: boolean) => void }) {
    const id = useId();
    const base = "flex h-10 flex-1 items-center justify-center gap-2 rounded-[var(--radius-sm)] border text-sm font-semibold transition-colors";
    const on = "border-accent bg-accent-soft text-accent";
    const off = "border-line bg-raised text-ink hover:border-faint";
    return (
        <div role="group" aria-labelledby={id}>
            <p id={id} className="text-[15px] font-medium text-ink">{label}</p>
            <div className="mt-1.5 flex gap-2">
                <button type="button" aria-pressed={value === true} onClick={() => onChange(true)} className={`${base} ${value === true ? on : off}`}>
                    <ThumbsUp className="size-4" strokeWidth={1.75} aria-hidden="true" /> Yes
                </button>
                <button type="button" aria-pressed={value === false} onClick={() => onChange(false)} className={`${base} ${value === false ? on : off}`}>
                    <ThumbsDown className="size-4" strokeWidth={1.75} aria-hidden="true" /> No
                </button>
            </div>
        </div>
    );
}

export default function JourneyFeedbackModal({
    userId, journeyId, journeyType, origin, destination,
    estimatedJourneyMinutes, estimatedFare,
    driverId, driverName, onClose,
}: FeedbackModalProps) {
    const hasDriver = (journeyType === "auto" || journeyType === "pool") && !!driverId;
    const totalSteps = hasDriver ? 3 : 2; // 1: journey, 2: driver (if applicable), 3: done

    const [step, setStep] = useState(1);
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [result, setResult] = useState<{ totalFeedbacks: number; newMilestone: any; nextMilestone: number | null; feedbacksUntilNext: number } | null>(null);

    // Journey ratings
    const [routeAccuracy, setRouteAccuracy] = useState(0);
    const [comfortRating, setComfortRating] = useState(0);
    const [waitTimeRating, setWaitTimeRating] = useState(0);
    const [overallRating, setOverallRating] = useState(0);
    const [journeyTimeMatch, setJourneyTimeMatch] = useState<boolean | null>(null);
    const [fareMatch, setFareMatch] = useState<boolean | null>(null);
    const [actualFare, setActualFare] = useState("");
    const [comment, setComment] = useState("");

    // Driver ratings
    const [driverPunctuality, setDriverPunctuality] = useState(0);
    const [driverBehavior, setDriverBehavior] = useState(0);
    const [vehicleCondition, setVehicleCondition] = useState(0);
    const [driverOverallRating, setDriverOverallRating] = useState(0);

    const journeyValid = routeAccuracy > 0 && comfortRating > 0 && waitTimeRating > 0 && overallRating > 0
        && journeyTimeMatch !== null && fareMatch !== null;
    const driverValid = driverPunctuality > 0 && driverBehavior > 0 && vehicleCondition > 0 && driverOverallRating > 0;

    const handleSubmit = async () => {
        setSubmitting(true);
        setSubmitError(null);
        try {
            const payload = {
                userId, journeyId, journeyType, origin, destination,
                routeAccuracy, comfortRating, waitTimeRating, overallRating,
                journeyTimeMatch: journeyTimeMatch!,
                fareMatch: fareMatch!,
                estimatedJourneyMinutes,
                estimatedFare: estimatedFare ?? undefined,
                actualFare: actualFare ? parseFloat(actualFare) : undefined,
                comment: comment || undefined,
                hasDriverFeedback: hasDriver,
                ...(hasDriver && {
                    driverId, driverName,
                    driverPunctuality, driverBehavior, vehicleCondition, driverOverallRating,
                }),
            };
            const r = await fetch(`${SERVER}/api/feedback/journey`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const data = await r.json().catch(() => ({}));
            if (!r.ok) {
                setSubmitError(data?.error ? `Couldn't send your feedback: ${data.error}` : "Couldn't send your feedback. Try again.");
                return;
            }
            setResult(data);
            setStep(totalSteps + 1); // done step
        } catch {
            setResult(null);
            setSubmitError("Couldn't send your feedback. Check your connection and try again.");
        } finally {
            setSubmitting(false);
        }
    };

    const done = step === totalSteps + 1;
    const formSteps = hasDriver ? 2 : 1;
    const progressPct = Math.min((step / (totalSteps + 1)) * 100, 95);

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="gap-0 p-0 sm:max-w-md">
                <DialogHeader className="px-6 pb-4 pt-6 text-left">
                    <DialogTitle className="pr-8 text-[18px] text-ink">Rate your trip</DialogTitle>
                    <DialogDescription className="text-[15px] text-muted">
                        {origin || "Start"} → {destination || "Destination"}
                    </DialogDescription>
                    {!done && (
                        <div className="pt-2">
                            <p className="text-[13px] text-muted tabular">Step {Math.min(step, formSteps)} of {formSteps}</p>
                            <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-control" aria-hidden="true">
                                <div className="h-full rounded-full bg-accent transition-[width] duration-200" style={{ width: `${progressPct}%` }} />
                            </div>
                        </div>
                    )}
                </DialogHeader>

                <div className="border-t border-rule px-6 py-5">
                    {submitError && !done && (
                        <p role="alert" className="mb-4 rounded-[var(--radius-sm)] bg-danger-soft px-3 py-2 text-[13px] text-danger">
                            {submitError}
                        </p>
                    )}
                    {/* Step 1: journey */}
                    {step === 1 && (
                        <div className="flex flex-col gap-5">
                            <StarRating label="Route accuracy" hint="Was the suggested route right?" value={routeAccuracy} onChange={setRouteAccuracy} />
                            <StarRating label="Comfort" hint="How comfortable was the trip?" value={comfortRating} onChange={setComfortRating} />
                            <StarRating label="Wait time" hint="Did the vehicle arrive when expected?" value={waitTimeRating} onChange={setWaitTimeRating} />
                            <StarRating label="Overall" value={overallRating} onChange={setOverallRating} />
                            <BoolPick label="Did the trip take as long as estimated?" value={journeyTimeMatch} onChange={setJourneyTimeMatch} />
                            <BoolPick label="Did the fare match the estimate?" value={fareMatch} onChange={setFareMatch} />
                            {fareMatch === false && (
                                <div className="flex flex-col gap-1.5">
                                    <Label htmlFor="actual-fare">Fare you paid (₹)</Label>
                                    <Input
                                        id="actual-fare"
                                        name="actual-fare"
                                        type="number"
                                        inputMode="decimal"
                                        min={0}
                                        autoComplete="off"
                                        value={actualFare}
                                        onChange={e => setActualFare(e.target.value)}
                                        placeholder="45"
                                    />
                                </div>
                            )}
                            <div className="flex flex-col gap-1.5">
                                <Label htmlFor="feedback-comment">Comments (optional)</Label>
                                <textarea
                                    id="feedback-comment"
                                    name="comment"
                                    value={comment}
                                    onChange={e => setComment(e.target.value)}
                                    rows={3}
                                    placeholder="What could be better?"
                                    className="w-full resize-none rounded-[var(--radius-sm)] border border-line bg-raised px-3 py-2 text-[15px] text-ink transition-[border-color] placeholder:text-faint hover:border-faint focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25"
                                />
                            </div>
                            <Button
                                size="lg"
                                className="w-full"
                                disabled={!journeyValid || submitting}
                                onClick={() => hasDriver ? setStep(2) : handleSubmit()}
                            >
                                {hasDriver ? "Next: rate your driver" : (submitting ? "Sending…" : "Send feedback")}
                            </Button>
                            {!journeyValid && (
                                <p className="-mt-3 text-center text-[13px] text-muted">Answer every question to continue.</p>
                            )}
                        </div>
                    )}

                    {/* Step 2: driver (auto/pool only) */}
                    {step === 2 && hasDriver && (
                        <div className="flex flex-col gap-5">
                            <div className="rounded-[var(--radius-sm)] border border-line bg-panel px-4 py-3">
                                <p className="text-[15px] font-semibold text-ink">{driverName ?? "Your driver"}</p>
                                <p className="text-[13px] text-muted">{journeyType === "pool" ? "Car pool driver" : "Auto driver"}</p>
                            </div>
                            <StarRating label="Punctuality" hint="Was the driver on time?" value={driverPunctuality} onChange={setDriverPunctuality} />
                            <StarRating label="Behaviour" hint="Was the driver courteous?" value={driverBehavior} onChange={setDriverBehavior} />
                            <StarRating label="Vehicle condition" hint="Clean and safe?" value={vehicleCondition} onChange={setVehicleCondition} />
                            <StarRating label="Overall" value={driverOverallRating} onChange={setDriverOverallRating} />
                            <div className="flex gap-2">
                                <Button variant="secondary" size="lg" className="flex-1" onClick={() => setStep(1)}>
                                    Back
                                </Button>
                                <Button size="lg" className="flex-1" disabled={!driverValid || submitting} onClick={handleSubmit}>
                                    {submitting ? "Sending…" : "Send feedback"}
                                </Button>
                            </div>
                        </div>
                    )}

                    {/* Done */}
                    {done && (
                        <div className="flex flex-col gap-4" aria-live="polite">
                            <div className="flex items-start gap-3">
                                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" strokeWidth={1.75} aria-hidden="true" />
                                <div>
                                    <p className="text-[15px] font-semibold text-ink">Thanks, your feedback was sent</p>
                                    <p className="text-[15px] text-muted">We use it to improve route suggestions.</p>
                                </div>
                            </div>

                            {result?.newMilestone && (
                                <div className="rounded-[var(--radius-sm)] bg-ok-soft p-4">
                                    <p className="text-[15px] font-semibold text-ink">
                                        You've sent {result.newMilestone.milestone} reviews: 25% off your next ride
                                    </p>
                                    <p className="mt-2 text-[13px] text-muted">Coupon code</p>
                                    <p className="text-[18px] font-semibold tracking-wider text-ink tabular">{result.newMilestone.coupon.code}</p>
                                    <p className="mt-1 text-[13px] text-muted">Valid for 3 months.</p>
                                </div>
                            )}

                            {result && !result.newMilestone && result.nextMilestone && (
                                <div className="rounded-[var(--radius-sm)] bg-panel p-4">
                                    <p className="text-[15px] text-ink">
                                        <span className="font-semibold tabular">{result.feedbacksUntilNext}</span> more reviews to get 25% off your next ride.
                                    </p>
                                    <div
                                        className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-control"
                                        role="progressbar"
                                        aria-label="Reviews towards your next reward"
                                        aria-valuemin={0}
                                        aria-valuemax={result.nextMilestone}
                                        aria-valuenow={result.totalFeedbacks}
                                    >
                                        <div
                                            className="h-full rounded-full bg-accent"
                                            style={{ width: `${Math.min(100, Math.round((result.totalFeedbacks / result.nextMilestone) * 100))}%` }}
                                        />
                                    </div>
                                    <p className="mt-1 text-[13px] text-muted tabular">{result.totalFeedbacks} of {result.nextMilestone}</p>
                                </div>
                            )}

                            <Button size="lg" className="w-full" onClick={onClose}>
                                Done
                            </Button>
                        </div>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
