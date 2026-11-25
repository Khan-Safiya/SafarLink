import { Check } from "lucide-react";
import { Badge } from "@/components/ui/badge";

interface Step {
    id: string;
    label: string;
    status: 'completed' | 'current' | 'pending';
}

const steps: Step[] = [
    { id: '1', label: 'Identity verification', status: 'completed' },
    { id: '2', label: 'Vehicle inspection', status: 'completed' },
    { id: '3', label: 'Background check', status: 'current' },
    { id: '4', label: 'Training module', status: 'pending' },
];

const STATUS_TEXT: Record<Step["status"], string> = {
    completed: "Done",
    current: "In progress",
    pending: "Not started",
};

export default function VerificationStatusStepper() {
    const doneCount = steps.filter((s) => s.status === 'completed').length;
    const allDone = doneCount === steps.length;

    return (
        <section aria-labelledby="verification-title" className="rounded-[var(--radius)] bg-panel p-5">
            <div className="flex items-start justify-between gap-3">
                <div>
                    <h2 id="verification-title" className="text-[18px] font-semibold text-ink">Verification</h2>
                    <p className="mt-1 text-[13px] text-muted">
                        {allDone ? "You're verified and can take rides." : "Finish every step to start taking rides."}
                    </p>
                </div>
                <Badge variant={allDone ? "success" : "warning"} className="text-[13px]">
                    {allDone ? "Verified" : "Pending"}
                </Badge>
            </div>

            <p className="mt-4 text-[13px] text-muted">
                <span className="tabular font-medium text-ink">{doneCount} of {steps.length}</span> steps done
            </p>

            <ol className="mt-4">
                {steps.map((step, i) => {
                    const isLast = i === steps.length - 1;
                    return (
                        <li
                            key={step.id}
                            aria-current={step.status === 'current' ? 'step' : undefined}
                            className="relative flex gap-3 pb-5 last:pb-0"
                        >
                            {/* Connector to the next step */}
                            {!isLast && (
                                <span
                                    aria-hidden="true"
                                    className={`absolute left-[11px] top-7 bottom-1 w-px ${step.status === 'completed' ? 'bg-ok' : 'bg-line'}`}
                                />
                            )}
                            <span
                                aria-hidden="true"
                                className={`relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold tabular ${step.status === 'completed'
                                    ? 'bg-ok text-on-accent'
                                    : step.status === 'current'
                                        ? 'border-2 border-accent bg-raised text-accent'
                                        : 'border border-line bg-raised text-muted'
                                    }`}
                            >
                                {step.status === 'completed' ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : i + 1}
                            </span>
                            <div className="min-w-0 pt-0.5">
                                <p className={`text-[15px] leading-tight ${step.status === 'pending' ? 'text-muted' : 'font-medium text-ink'}`}>
                                    {step.label}
                                </p>
                                <p className={`mt-1 text-[13px] ${step.status === 'current' ? 'text-accent' : 'text-muted'}`}>
                                    {STATUS_TEXT[step.status]}
                                    {step.status === 'current' && " · usually takes 24–48 hours"}
                                </p>
                            </div>
                        </li>
                    );
                })}
            </ol>
        </section>
    );
}
