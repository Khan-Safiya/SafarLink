import { CheckCircle2, Circle, PersonStanding, Bus, Train, Car, Navigation } from "lucide-react";

interface Step {
    type: string;
    description: string;
    duration: string;
}

interface JourneyChecklistProps {
    steps: Step[];
    currentStepIndex: number;
}

const MODE: Record<string, { label: string; color: string; Icon: typeof Bus }> = {
    walk: { label: "Walk", color: "text-walk", Icon: PersonStanding },
    bus: { label: "Bus", color: "text-bus", Icon: Bus },
    metro: { label: "Metro", color: "text-metro", Icon: Train },
    auto: { label: "Auto", color: "text-auto", Icon: Car },
};

function modeOf(type: string) {
    return MODE[type.toLowerCase()] ?? { label: "Travel", color: "text-muted", Icon: Navigation };
}

export default function JourneyChecklist({ steps, currentStepIndex }: JourneyChecklistProps) {
    const finished = currentStepIndex >= steps.length;

    return (
        <section aria-labelledby="checklist-title" className="rounded-[var(--radius)] bg-panel p-5">
            <div className="flex items-baseline justify-between gap-3">
                <h3 id="checklist-title" className="text-[15px] font-semibold text-ink">Trip steps</h3>
                <p className="text-[13px] text-muted tabular" aria-live="polite">
                    {finished ? `All ${steps.length} done` : `Step ${Math.min(currentStepIndex + 1, steps.length)} of ${steps.length}`}
                </p>
            </div>

            <ol className="mt-3 flex flex-col">
                {steps.map((step, idx) => {
                    const isCompleted = idx < currentStepIndex;
                    const isActive = idx === currentStepIndex;
                    const { label, color, Icon } = modeOf(step.type);

                    return (
                        <li
                            key={idx}
                            aria-current={isActive ? "step" : undefined}
                            className={`flex gap-3 rounded-[var(--radius-sm)] px-3 py-2.5 ${isActive ? "border border-line bg-raised" : "border border-transparent"}`}
                        >
                            <span className="mt-0.5 shrink-0">
                                {isCompleted ? (
                                    <CheckCircle2 className="size-5 text-ok" strokeWidth={1.75} aria-hidden="true" />
                                ) : isActive ? (
                                    <Icon className={`size-5 ${color}`} strokeWidth={1.75} aria-hidden="true" />
                                ) : (
                                    <Circle className="size-5 text-faint" strokeWidth={1.75} aria-hidden="true" />
                                )}
                            </span>
                            <div className="min-w-0 flex-1">
                                <p className={`text-[15px] ${isActive ? "font-semibold text-ink" : isCompleted ? "text-muted" : "text-ink"}`}>
                                    {step.description}
                                </p>
                                <p className="mt-0.5 text-[13px] text-muted">
                                    <span className={`font-medium ${color}`}>{label}</span>
                                    <span aria-hidden="true"> · </span>
                                    <span className="tabular">{step.duration}</span>
                                    {isCompleted && <span className="sr-only"> (done)</span>}
                                    {isActive && <span className="font-medium text-ink"> · Now</span>}
                                </p>
                            </div>
                        </li>
                    );
                })}
            </ol>

            {finished && (
                <div className="mt-4 flex items-start gap-2 rounded-[var(--radius-sm)] bg-ok-soft p-3" role="status">
                    <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" strokeWidth={1.75} aria-hidden="true" />
                    <p className="text-[15px] text-ink">
                        <span className="font-semibold text-ok">You've arrived.</span> Your trip is complete.
                    </p>
                </div>
            )}
        </section>
    );
}
