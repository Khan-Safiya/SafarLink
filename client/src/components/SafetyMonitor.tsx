import { ShieldCheck, AlertTriangle } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface SafetyMonitorProps {
    status: 'safe' | 'deviated' | 'stopped';
    lastUpdated: string;
    onSafeClick?: () => void;
    onCallClick?: () => void;
}

const COPY: Record<SafetyMonitorProps['status'], { title: string; body: string }> = {
    safe: {
        title: "Safety check on",
        body: "Your trip is following the planned route.",
    },
    deviated: {
        title: "You've left the planned route",
        body: "You're about 500 m off the suggested route. Are you okay?",
    },
    stopped: {
        title: "Unexpected stop",
        body: "The vehicle hasn't moved for 3 minutes outside a traffic area.",
    },
};

export default function SafetyMonitor({ status, lastUpdated, onSafeClick, onCallClick }: SafetyMonitorProps) {
    const [countdown, setCountdown] = useState(30);

    useEffect(() => {
        if (status === 'deviated') {
            setCountdown(30);
            if ('vibrate' in navigator) {
                // Vibrate device
                navigator.vibrate([500, 200, 500, 200, 500]);
            }
        }
    }, [status]);

    useEffect(() => {
        if (status === 'deviated' && countdown > 0) {
            const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
            return () => clearTimeout(timer);
        } else if (status === 'deviated' && countdown === 0) {
            if (onCallClick) onCallClick();
        }
    }, [status, countdown, onCallClick]);

    const alert = status !== 'safe';
    const { title, body } = COPY[status];

    return (
        <section
            aria-labelledby="safety-title"
            className={`rounded-[var(--radius)] p-5 ${alert ? 'bg-danger-soft' : 'bg-panel'}`}
        >
            <div aria-live="polite">
                <div className="flex items-center gap-2">
                    {alert
                        ? <AlertTriangle className="size-5 shrink-0 text-danger" strokeWidth={1.75} aria-hidden="true" />
                        : <ShieldCheck className="size-5 shrink-0 text-ok" strokeWidth={1.75} aria-hidden="true" />}
                    <h3 id="safety-title" className={`text-[15px] font-semibold ${alert ? 'text-danger' : 'text-ink'}`}>
                        {title}
                    </h3>
                </div>
                <p className="mt-1 text-[15px] text-ink">{body}</p>
                <p className="mt-1 text-[13px] text-muted">Updated {lastUpdated.toLowerCase()}</p>
            </div>

            {alert && (
                <div className="mt-4 flex flex-col gap-3">
                    {status === 'deviated' && (
                        <p className="text-[13px] font-medium text-danger tabular" aria-live="polite">
                            Calling your emergency contact in {countdown} s unless you tap "I'm safe".
                        </p>
                    )}
                    <div className="flex gap-2">
                        <Button variant="outline" className="flex-1" onClick={onSafeClick}>I'm safe</Button>
                        <Button variant="destructive" className="flex-1" onClick={onCallClick}>Call contact now</Button>
                    </div>
                </div>
            )}
        </section>
    );
}
