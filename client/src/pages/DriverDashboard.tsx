import { useEffect, useState } from "react";
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import Navbar from "../components/Navbar";
import PageHeader, { Screen } from "../components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { MapPin } from "lucide-react";
import VerificationStatusStepper from "../components/VerificationStatusStepper";
import DriverAutoPanel from "../components/DriverAutoPanel";

// Sample areas shown until live demand data is connected.
const HEATMAP_ZONES = [
    { area: "Tech Park Phase 1", demand: "High", distance: "2 km" },
    { area: "Metro Station", demand: "Very high", distance: "0.5 km" },
    { area: "University Road", demand: "Moderate", distance: "4 km" },
];

const EARNING_PERIODS = ["Today", "This week", "This month"];

export default function DriverDashboard() {
    const [isDriverMode, setIsDriverMode] = useDriverMode();
    // Opening the driver screen switches the app into driver mode (yellow).
    useEffect(() => { setIsDriverMode(true); }, [setIsDriverMode]);
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const [isOnline, setIsOnline] = useState(false);
    const [referralCopied, setReferralCopied] = useState(false);

    // No referral-code backend yet: share the driver sign-up link (native share sheet, else copy it).
    const shareReferral = async () => {
        const url = `${window.location.origin}/sign-up`;
        const text = "Drive with SafarLink and get ride requests near you. Sign up here:";
        try {
            if (navigator.share) {
                await navigator.share({ title: "SafarLink driver sign-up", text, url });
                return;
            }
            await navigator.clipboard.writeText(`${text} ${url}`);
            setReferralCopied(true);
            setTimeout(() => setReferralCopied(false), 2000);
        } catch {
            /* share cancelled or clipboard unavailable */
        }
    };

    return (
        <>
            <Navbar
                isWomenOnly={isWomenOnly}
                setIsWomenOnly={setIsWomenOnly}
                isDriverMode={isDriverMode}
                setIsDriverMode={setIsDriverMode}
            />

            <Screen>
                <PageHeader
                    title="Driver mode"
                    subtitle="Finish verification, then go online to get ride requests."
                    action={
                        <label className="flex h-10 cursor-pointer items-center gap-3 rounded-[var(--radius-sm)] bg-panel px-4">
                            <span className="flex items-center gap-2 text-[15px] font-medium text-ink">
                                <span
                                    aria-hidden="true"
                                    className={`h-2 w-2 rounded-full ${isOnline ? "bg-ok" : "bg-faint"}`}
                                />
                                {isOnline ? "You're online" : "You're offline"}
                            </span>
                            <Switch checked={isOnline} onCheckedChange={setIsOnline} aria-label="Go online" />
                        </label>
                    }
                />

                <div className="mt-8 grid grid-cols-1 gap-4 lg:grid-cols-12">
                    {/* Left: earnings and demand */}
                    <div className="space-y-4 lg:col-span-8">
                        <DriverAutoPanel />

                        <section aria-labelledby="earnings-title" className="rounded-[var(--radius)] bg-panel p-5">
                            <h2 id="earnings-title" className="text-[18px] font-semibold text-ink">Earnings</h2>
                            <dl className="mt-4 grid grid-cols-3 gap-4">
                                {EARNING_PERIODS.map((label) => (
                                    <div key={label}>
                                        <dt className="text-[13px] text-muted">{label}</dt>
                                        <dd className="mt-1 text-[24px] font-semibold text-ink tabular">—</dd>
                                    </div>
                                ))}
                            </dl>
                            <p className="mt-4 text-[13px] text-muted">
                                Your earnings show here after your first completed ride.
                            </p>
                        </section>

                        <section aria-labelledby="demand-title" className="rounded-[var(--radius)] bg-panel p-5">
                            <h2 id="demand-title" className="text-[18px] font-semibold text-ink">Busy areas nearby</h2>
                            <p className="mt-1 text-[13px] text-muted">
                                Sample areas for now. Live demand appears once you're verified and online.
                            </p>
                            <ul className="mt-4 space-y-2">
                                {HEATMAP_ZONES.map((zone) => (
                                    <li
                                        key={zone.area}
                                        className="flex items-center justify-between gap-3 rounded-[var(--radius-sm)] border border-line bg-raised p-3"
                                    >
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <MapPin className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.75} aria-hidden="true" />
                                            <div className="min-w-0">
                                                <p className="truncate text-[15px] font-medium text-ink">{zone.area}</p>
                                                <p className="text-[13px] text-muted tabular">{zone.distance} away</p>
                                            </div>
                                        </div>
                                        <Badge variant={zone.demand === "Moderate" ? "secondary" : "warning"} className="text-[13px]">
                                            {zone.demand} demand
                                        </Badge>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    </div>

                    {/* Right: verification and referral */}
                    <div className="space-y-4 lg:col-span-4">
                        <VerificationStatusStepper />

                        <section aria-labelledby="refer-title" className="rounded-[var(--radius)] bg-panel p-5">
                            <h2 id="refer-title" className="text-[18px] font-semibold text-ink">Refer a driver</h2>
                            <p className="mt-1 text-[15px] text-muted">
                                Know someone who drives? Share your code so they can sign up.
                            </p>
                            <Button variant="secondary" className="mt-4 w-full" onClick={shareReferral}>
                                <span aria-live="polite">{referralCopied ? "Sign-up link copied" : "Share referral code"}</span>
                            </Button>
                        </section>
                    </div>
                </div>
            </Screen>
        </>
    );
}
