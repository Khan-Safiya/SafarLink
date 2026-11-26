import { useState } from "react";
import { AlertTriangle, CarFront, CheckCircle2, Construction, Droplet, Send, ShieldAlert, Waves, type LucideIcon } from "lucide-react";
import api from "../api/axios";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type IncidentType =
    | "road_blocked"
    | "accident"
    | "waterlogging"
    | "police_naka"
    | "oil_spill"
    | "other";

export interface Incident {
    id: string;
    lat: number;
    lng: number;
    type: IncidentType;
    description: string;
    routeId: string;
    reportedBy: string;
    severity: "low" | "medium" | "high";
    createdAt: string;
}

const INCIDENT_TYPES: { key: IncidentType; label: string; icon: LucideIcon }[] = [
    { key: "road_blocked", label: "Road blocked", icon: Construction },
    { key: "accident", label: "Accident", icon: CarFront },
    { key: "waterlogging", label: "Waterlogging", icon: Waves },
    { key: "police_naka", label: "Police check", icon: ShieldAlert },
    { key: "oil_spill", label: "Oil spill", icon: Droplet },
    { key: "other", label: "Other", icon: AlertTriangle },
];

interface Props {
    routeId: string;
    userLat: number;
    userLng: number;
    onReport: (incident: Incident) => void;
}

export default function IncidentReporter({ routeId, userLat, userLng, onReport }: Props) {
    const [open, setOpen] = useState(false);
    const [selected, setSelected] = useState<IncidentType | null>(null);
    const [description, setDescription] = useState("");
    const [submitted, setSubmitted] = useState(false);

    const handleSubmit = async () => {
        if (!selected) return;

        const incident: Incident = {
            id: crypto.randomUUID(),
            lat: userLat,
            lng: userLng,
            type: selected,
            description,
            routeId,
            reportedBy: "user",
            severity: "medium",
            createdAt: new Date().toISOString(),
        };

        // The server stores it and alerts everyone watching this route.
        try {
            const { data } = await api.post<{ _id: string }>("/incidents", {
                lat: incident.lat,
                lng: incident.lng,
                type: incident.type,
                description: incident.description,
                routeId: incident.routeId,
                severity: incident.severity,
            });
            incident.id = data._id; // same id the live alert carries, so it isn't shown twice
        } catch { /* best-effort: still shown locally */ }

        onReport(incident);
        setSubmitted(true);
        setTimeout(() => {
            setSubmitted(false);
            setOpen(false);
            setSelected(null);
            setDescription("");
        }, 2000);
    };

    return (
        <>
            <Button variant="secondary" onClick={() => setOpen(true)}>
                <AlertTriangle className="text-warn" strokeWidth={1.75} aria-hidden="true" />
                Report an incident
            </Button>

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md">
                    <div aria-live="polite">
                        {submitted ? (
                            <div className="flex flex-col items-center gap-2 py-6 text-center">
                                <CheckCircle2 className="h-8 w-8 text-ok" strokeWidth={1.75} aria-hidden="true" />
                                <DialogTitle className="text-[18px]">Incident reported</DialogTitle>
                                <DialogDescription className="text-[15px]">
                                    Riders on this route have been alerted.
                                </DialogDescription>
                            </div>
                        ) : (
                            <form
                                className="flex flex-col gap-5"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    handleSubmit();
                                }}
                            >
                                <DialogHeader className="pr-8">
                                    <DialogTitle className="text-[18px]">Report an incident</DialogTitle>
                                    <DialogDescription className="text-[15px]">
                                        Choose what's ahead. Everyone on this route will see it on their map.
                                    </DialogDescription>
                                </DialogHeader>

                                <fieldset>
                                    <legend className="mb-2 text-[13px] font-medium text-ink">What's happening?</legend>
                                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                        {INCIDENT_TYPES.map(({ key, label, icon: Icon }) => {
                                            const isOn = selected === key;
                                            return (
                                                <button
                                                    key={key}
                                                    type="button"
                                                    aria-pressed={isOn}
                                                    onClick={() => setSelected(key)}
                                                    className={`flex min-h-[72px] flex-col items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border p-3 text-[13px] font-medium transition-colors ${isOn
                                                        ? "border-accent bg-accent-soft text-ink"
                                                        : "border-line bg-raised text-ink hover:border-faint"
                                                        }`}
                                                >
                                                    <Icon className={`h-5 w-5 ${isOn ? "text-accent" : "text-muted"}`} strokeWidth={1.75} aria-hidden="true" />
                                                    <span className="text-center leading-tight">{label}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </fieldset>

                                <div className="flex flex-col gap-2">
                                    <Label htmlFor="incident-note">Note (optional)</Label>
                                    <Input
                                        id="incident-note"
                                        name="incident-note"
                                        autoComplete="off"
                                        value={description}
                                        onChange={(e) => setDescription(e.target.value)}
                                        placeholder="For example, left lane closed near the flyover"
                                    />
                                </div>

                                <Button type="submit" disabled={!selected} className="w-full">
                                    <Send strokeWidth={1.75} aria-hidden="true" />
                                    Alert riders on this route
                                </Button>
                            </form>
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
