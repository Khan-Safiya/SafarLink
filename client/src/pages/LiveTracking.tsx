import { useState, useEffect, useCallback, useRef } from "react";
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import { callNumber, getEmergencyContact } from "@/lib/emergencyContact";
import Navbar from "../components/Navbar";
import MapComponent from "../components/MapComponent";
import { useJsApiLoader } from '@react-google-maps/api';
import { Button } from "@/components/ui/button";
import { X, AlertTriangle, RefreshCw, Navigation2, Loader2 } from "lucide-react";
import SOSButton from "../components/SOSButton";
import ShareTrackingWidget from "../components/ShareTrackingWidget";
import SafetyMonitor from "../components/SafetyMonitor";
import JourneyChecklist from "../components/JourneyChecklist";
import IncidentReporter, { type Incident } from "../components/IncidentReporter";
import { useLocation } from "react-router-dom";
import { useSocket } from "../context/SocketContext";
import WeatherBanner from "../components/WeatherBanner";
import PageHeader, { Screen } from "../components/PageHeader";
import TripStrip, { parseMinutes, type Leg, type LegMode } from "../components/TripStrip";
import { useWeather } from "../hooks/useWeather";
import JourneyFeedbackModal from "../components/JourneyFeedbackModal";
import { useUser } from "@clerk/clerk-react";
import { SERVER_URL } from "../config";

const SERVER = SERVER_URL;
const libraries: ("places" | "geometry")[] = ["places", "geometry"];

function buildRouteId(a: string, b: string) {
    return `${a}||${b}`.toLowerCase().replace(/\s+/g, '-').slice(0, 80);
}

const INCIDENT_LABELS: Record<string, { label: string }> = {
    road_blocked: { label: "Road blocked" },
    accident: { label: "Accident" },
    waterlogging: { label: "Waterlogging" },
    police_naka: { label: "Police checkpoint" },
    oil_spill: { label: "Oil spill" },
    other: { label: "Incident ahead" },
}

const incidentLabel = (type: string) => INCIDENT_LABELS[type]?.label ?? "Incident ahead";

const STEP_MODE: Record<string, LegMode> = { walk: "walk", bus: "bus", metro: "metro", auto: "auto", cab: "car", car: "car" };
const MODE_NAME: Record<LegMode, string> = { walk: "Walk", bus: "Bus", metro: "Metro", auto: "Auto", car: "Cab" };
const MODE_TEXT: Record<LegMode, string> = { walk: "text-walk", bus: "text-bus", metro: "text-metro", auto: "text-auto", car: "text-auto" };

type TrackStep = { type: string; description: string; duration: string };

/** Route steps from navigation state -> TripStrip legs (consecutive same-mode steps merged). */
function legsFromTrackSteps(steps: TrackStep[] = []): Leg[] {
    const legs: Leg[] = [];
    for (const s of steps) {
        const mode = STEP_MODE[(s.type || "").toLowerCase()] ?? "walk";
        const minutes = parseMinutes(s.duration || "");
        const last = legs[legs.length - 1];
        if (last && last.mode === mode) last.minutes += minutes;
        else legs.push({ mode, minutes });
    }
    return legs.filter((l) => l.minutes > 0);
}

// ── Haversine distance (km) between two lat/lng points ───────────────────────
function haversineKm(a: google.maps.LatLngLiteral, b: google.maps.LatLngLiteral) {
    const R = 6371;
    const dLat = (b.lat - a.lat) * Math.PI / 180;
    const dLng = (b.lng - a.lng) * Math.PI / 180;
    const x = Math.sin(dLat / 2) ** 2 +
        Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

// Min distance (km) from a route's overview path to a given point
function minDistToPoint(route: google.maps.DirectionsRoute, pt: google.maps.LatLngLiteral): number {
    const path = route.overview_path;
    let min = Infinity;
    for (const p of path) {
        const d = haversineKm({ lat: p.lat(), lng: p.lng() }, pt);
        if (d < min) min = d;
    }
    return min;
}

// Pick the alternative route that stays furthest from all incident points
function pickSafestRoute(
    result: google.maps.DirectionsResult,
    incidents: Array<{ lat: number; lng: number }>
): google.maps.DirectionsResult {
    if (!incidents.length || result.routes.length <= 1) return result;
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < result.routes.length; i++) {
        // Score = minimum distance to ANY incident point across ALL path points
        const score = Math.min(...incidents.map(inc =>
            minDistToPoint(result.routes[i], { lat: inc.lat, lng: inc.lng })
        ));
        if (score > bestScore) { bestScore = score; bestIdx = i; }
    }
    if (bestIdx === 0) return result;
    // Swap chosen route to index 0 so DirectionsRenderer shows it as primary
    const routes = [...result.routes];
    [routes[0], routes[bestIdx]] = [routes[bestIdx], routes[0]];
    return { ...result, routes };
}

export default function LiveTracking() {
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const [isDriverMode, setIsDriverMode] = useDriverMode();

    const locationState = useLocation();
    const navState = locationState.state || {};
    const { route, originStr, destStr } = navState;
    // RouteDetails passes coordinates (or place names) as origin/destination; Shared autos "Track ride" passes only names.
    const origin: string | undefined = navState.origin || originStr || undefined;
    const destination: string | undefined = navState.destination || destStr || undefined;

    const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
    const { isLoaded } = useJsApiLoader({ id: 'google-map-script', googleMapsApiKey: apiKey || "", libraries });

    // ── Monsoon-adaptive weather ──────────────────────────────────────────────
    const { weather } = useWeather();
    // ── Feedback modal state ──────────────────────────────────────────────────
    const { user } = useUser();
    const [showFeedback, setShowFeedback] = useState(false);

    const [directions, setDirections] = useState<google.maps.DirectionsResult | null>(null);
    const [currentStepIndex, setCurrentStepIndex] = useState(0);

    // ── GPS tracking ──────────────────────────────────────────────────────────
    // Use real device GPS via watchPosition. Fallback simulation only when
    // geolocation is unavailable (desktop/browser denied).
    const [markerLocation, setMarkerLocation] = useState<google.maps.LatLngLiteral | null>(null);
    const [usingSimulation, setUsingSimulation] = useState(false);
    const watchRef = useRef<number | null>(null);

    useEffect(() => {
        if (!navigator.geolocation) {
            setUsingSimulation(true);
            return;
        }
        // Try to get real GPS first
        navigator.geolocation.getCurrentPosition(
            () => {
                // GPS available — watch position
                watchRef.current = navigator.geolocation.watchPosition(
                    (pos) => {
                        setMarkerLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
                    },
                    () => setUsingSimulation(true), // denied mid-watch
                    { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 }
                );
            },
            () => setUsingSimulation(true), // denied on first ask
            { enableHighAccuracy: true, timeout: 5000 }
        );
        return () => {
            if (watchRef.current !== null) navigator.geolocation.clearWatch(watchRef.current);
        };
    }, []);

    // ── Simulation fallback (only when GPS is unavailable) ───────────────────
    useEffect(() => {
        if (!usingSimulation || !directions || !route?.steps) return;

        const path = directions.routes[0].overview_path;
        if (!path?.length) return;

        let startTime: number | null = null;
        const duration = 20000;
        let frame: number;

        const animate = (time: number) => {
            if (!startTime) startTime = time;
            const progress = Math.min((time - startTime) / duration, 1);
            const idx = Math.min(Math.floor(progress * path.length), path.length - 1);
            const pt = path[idx];
            if (pt) setMarkerLocation({ lat: pt.lat(), lng: pt.lng() });
            const step = Math.min(Math.floor(progress * route.steps.length), route.steps.length);
            setCurrentStepIndex(step);
            if (progress < 1) frame = requestAnimationFrame(animate);
        };
        frame = requestAnimationFrame(animate);
        return () => cancelAnimationFrame(frame);
    }, [usingSimulation, directions, route]);

    // ── Safety state ──────────────────────────────────────────────────────────
    const [safetyStatus, setSafetyStatus] = useState<'safe' | 'deviated' | 'stopped'>('safe');

    useEffect(() => {
        if (route?.steps?.[currentStepIndex]?.type === 'auto' && safetyStatus === 'safe') {
            const t = setTimeout(() => setSafetyStatus('deviated'), 3000);
            return () => clearTimeout(t);
        }
    }, [currentStepIndex, route, safetyStatus]);

    const handleSafe = () => setSafetyStatus('safe');
    // Auto-call only the rider's own saved contact; never auto-dial emergency services (false alarms).
    // Stable identity: SafetyMonitor's auto-call effect depends on it and would otherwise re-dial on every re-render.
    const handleCall = useCallback(() => {
        const contact = getEmergencyContact();
        if (contact) callNumber(contact);
    }, []);

    // ── Incident state ────────────────────────────────────────────────────────
    const [activeIncidents, setActiveIncidents] = useState<Incident[]>([]);
    const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
    const [showRerouteAlert, setShowRerouteAlert] = useState(false);
    const [rerouteIncident, setRerouteIncident] = useState<Incident | null>(null);
    const [rerouteLoading, setRerouteLoading] = useState(false);

    const { socket, joinRouteWatch, leaveRouteWatch, reportIncident } = useSocket();

    const routeId = buildRouteId(originStr || origin || "A", destStr || destination || "B");

    // ── FETCH existing active incidents on mount (persists after reload) ──────
    useEffect(() => {
        fetch(`${SERVER}/api/incidents?routeId=${encodeURIComponent(routeId)}`)
            .then(r => r.json())
            .then((data: any[]) => {
                const mapped: Incident[] = data.map(d => ({
                    id: d._id,
                    lat: d.lat,
                    lng: d.lng,
                    type: d.type,
                    description: d.description,
                    routeId: d.routeId,
                    reportedBy: d.reportedBy,
                    severity: d.severity,
                    createdAt: d.createdAt,
                }));
                setActiveIncidents(mapped);
            })
            .catch(() => { /* offline gracefully */ });
    }, [routeId]);

    // ── Join socket route room ────────────────────────────────────────────────
    useEffect(() => {
        if (!socket) return; // the socket connects after sign-in; join once it exists
        joinRouteWatch(routeId);
        return () => leaveRouteWatch(routeId);
    }, [routeId, socket]);

    // ── Real-time socket incident events ──────────────────────────────────────
    useEffect(() => {
        if (!socket) return;

        const handleAlert = (incident: Incident) => {
            setActiveIncidents(prev =>
                prev.find(i => i.id === incident.id) ? prev : [incident, ...prev]
            );
            if (["road_blocked", "accident"].includes(incident.type)) {
                setRerouteIncident(incident);
                setShowRerouteAlert(true);
            }
        };

        const handleResolved = ({ incidentId }: { incidentId: string }) =>
            setActiveIncidents(prev => prev.filter(i => i.id !== incidentId));

        socket.on('incident_alert', handleAlert);
        socket.on('incident_resolved', handleResolved);
        return () => {
            socket.off('incident_alert', handleAlert);
            socket.off('incident_resolved', handleResolved);
        };
    }, [socket]);

    // ── Reroute helper — fetches alternatives, picks route avoiding incidents ──
    const doReroute = useCallback(() => {
        if (!isLoaded || !origin || !destination) return;
        if (typeof window === 'undefined' || !window.google?.maps) return;
        setRerouteLoading(true);
        const ds = new window.google.maps.DirectionsService();
        ds.route(
            {
                origin,
                destination,
                travelMode: window.google.maps.TravelMode.DRIVING,
                provideRouteAlternatives: true,   // ask Google for alt routes
                avoidFerries: true,
            },
            (result, status) => {
                setRerouteLoading(false);
                if (status === window.google.maps.DirectionsStatus.OK && result) {
                    // Pick the route that stays furthest from active incidents
                    const safe = pickSafestRoute(result, activeIncidents);
                    setDirections(safe);
                    setShowRerouteAlert(false);
                } else {
                    console.warn('Reroute failed:', status);
                }
            }
        );
    }, [isLoaded, origin, destination, activeIncidents]);

    // ── Reporter callback — auto-reroute for the person who reported it ───────
    const handleReport = useCallback((incident: Incident) => {
        const enriched: Incident = { ...incident, routeId };
        reportIncident(enriched);
        setActiveIncidents(prev => [enriched, ...prev]);
        // AUTO-REROUTE immediately for the reporter
        if (["road_blocked", "accident"].includes(incident.type)) {
            doReroute();
        }
    }, [routeId, reportIncident, doReroute]);

    // ── Directions initial fetch ──────────────────────────────────────────────
    useEffect(() => {
        if (!isLoaded || !origin || !destination) return;
        if (typeof window === 'undefined' || !window.google?.maps) return;
        const ds = new window.google.maps.DirectionsService();
        ds.route(
            { origin, destination, travelMode: window.google.maps.TravelMode.DRIVING, provideRouteAlternatives: true },
            (result, status) => {
                if (status === window.google.maps.DirectionsStatus.OK && result) {
                    let selectedIdx = 0;
                    if (route?.type === 'cheapest') selectedIdx = 1;
                    if (route?.type === 'safest' || route?.type === 'eco') selectedIdx = 2;

                    if (result.routes.length > selectedIdx) {
                        result.routes = [result.routes[selectedIdx]];
                    } else if (result.routes.length > 0) {
                        result.routes = [result.routes[0]];
                    }
                    setDirections(result);
                }
            }
        );
    }, [isLoaded, origin, destination]);

    const visibleIncidents = activeIncidents.filter(i => !dismissedIds.has(i.id));

    // Derive journey type from route for feedback modal
    const journeyFeedbackType = (() => {
        const t = route?.type;
        if (t === 'pool') return 'pool';
        if (t === 'auto' || t === 'cab') return 'auto';
        if (t === 'metro') return 'metro';
        if (t === 'bus') return 'bus';
        // Planned routes use fastest/cheapest/safest: take the main transport mode from the steps
        const types: string[] = (route?.steps ?? []).map((s: TrackStep) => (s.type || '').toLowerCase());
        if (types.includes('metro')) return 'metro';
        if (types.includes('bus')) return 'bus';
        if (types.includes('auto') || types.includes('cab')) return 'auto';
        if (types.length && types.every((x) => x === 'walk')) return 'walk';
        // No steps: a shared-auto ride from "Track ride"
        if (!route) return 'auto';
        return 'bus';
    })();

    // Ends when the simulated trip finishes its steps, or when the rider says they've arrived (real GPS has no end signal).
    const [tripEnded, setTripEnded] = useState(false);
    const journeyCompleted = tripEnded || (!!route?.steps?.length && currentStepIndex >= route.steps.length);

    // ── Derived display values ────────────────────────────────────────────────
    const steps: TrackStep[] = route?.steps ?? [];
    const legs = legsFromTrackSteps(steps);
    const remainingMin: number | null = steps.length
        ? steps.slice(currentStepIndex).reduce((sum, s) => sum + parseMinutes(s.duration || ""), 0)
        : (() => {
            const secs = directions?.routes?.[0]?.legs?.[0]?.duration?.value;
            return typeof secs === "number" ? Math.round(secs / 60) : null;
        })();
    const arrivalTime = remainingMin !== null && !journeyCompleted
        ? new Date(Date.now() + remainingMin * 60000).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })
        : null;
    const currentStep: TrackStep | undefined = steps[currentStepIndex];
    const currentMode: LegMode | null = currentStep ? (STEP_MODE[(currentStep.type || "").toLowerCase()] ?? "walk") : null;

    const fromLabel = originStr || (typeof origin === "string" ? origin : "");
    const toLabel = destStr || (typeof destination === "string" ? destination : "");

    return (
        <div className="min-h-screen bg-ground">
            {/* Feedback dialog */}
            {showFeedback && (
                <JourneyFeedbackModal
                    userId={user?.id ?? 'anonymous'}
                    journeyId={`${originStr ?? ''}-${destStr ?? ''}-${Date.now()}`}
                    journeyType={journeyFeedbackType}
                    origin={fromLabel || 'Current location'}
                    destination={toLabel || 'Destination'}
                    driverId={journeyFeedbackType === 'auto' || journeyFeedbackType === 'pool' ? 'driver-001' : undefined}
                    driverName={journeyFeedbackType === 'auto' || journeyFeedbackType === 'pool' ? 'Your Driver' : undefined}
                    onClose={() => setShowFeedback(false)}
                />
            )}

            <Navbar isWomenOnly={isWomenOnly} setIsWomenOnly={setIsWomenOnly} isDriverMode={isDriverMode} setIsDriverMode={setIsDriverMode} />

            <Screen wide>
                <PageHeader
                    title={toLabel ? `On the way to ${toLabel}` : "Your trip"}
                    subtitle={
                        fromLabel && toLabel
                            ? `${fromLabel} → ${toLabel}`
                            : "Follow your trip, share your location and get help if you need it."
                    }
                    action={
                        <div className="flex flex-wrap items-center gap-2">
                            <Button variant="secondary" onClick={doReroute} disabled={rerouteLoading}>
                                {rerouteLoading
                                    ? <Loader2 className="animate-spin" strokeWidth={1.75} aria-hidden="true" />
                                    : <Navigation2 strokeWidth={1.75} aria-hidden="true" />}
                                {rerouteLoading ? "Finding a new route…" : "Change route"}
                            </Button>
                            <IncidentReporter
                                routeId={routeId}
                                userLat={markerLocation?.lat ?? 18.5204}
                                userLng={markerLocation?.lng ?? 73.8567}
                                onReport={handleReport}
                            />
                        </div>
                    }
                />

                {/* Weather / monsoon alert */}
                {weather.is_raining && (
                    <div className="mt-6">
                        <WeatherBanner weather={weather} />
                    </div>
                )}

                {/* Reroute alert (shown to everyone on the same route) */}
                {showRerouteAlert && rerouteIncident && (
                    <div role="alert" className="mt-6 flex flex-col gap-3 rounded-[var(--radius)] bg-warn-soft p-4 sm:flex-row sm:items-center">
                        <AlertTriangle className="hidden size-5 shrink-0 text-warn sm:block" strokeWidth={1.75} aria-hidden="true" />
                        <div className="min-w-0 flex-1">
                            <p className="text-[15px] font-semibold text-ink">{incidentLabel(rerouteIncident.type)} reported ahead</p>
                            <p className="text-[15px] text-muted">
                                {rerouteIncident.description || "Another rider reported a problem on your route. You can switch to a route that avoids it."}
                            </p>
                        </div>
                        <div className="flex shrink-0 gap-2">
                            <Button onClick={doReroute} disabled={rerouteLoading}>
                                <RefreshCw className={rerouteLoading ? "animate-spin" : ""} strokeWidth={1.75} aria-hidden="true" />
                                {rerouteLoading ? "Rerouting…" : "Reroute"}
                            </Button>
                            <Button variant="ghost" size="icon" onClick={() => setShowRerouteAlert(false)} aria-label="Dismiss alert">
                                <X strokeWidth={1.75} aria-hidden="true" />
                            </Button>
                        </div>
                    </div>
                )}

                <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
                    {/* Map */}
                    <div className="relative h-[420px] overflow-hidden rounded-[var(--radius)] border border-line bg-panel lg:col-span-8 lg:h-[680px]">
                        <MapComponent
                            isLoaded={isLoaded}
                            directions={directions}
                            simulationLocation={markerLocation}
                            currentStepType={route?.steps?.[currentStepIndex]?.type}
                            incidents={visibleIncidents}
                        />
                    </div>

                    {/* Side column */}
                    <div className="flex flex-col gap-4 lg:col-span-4">
                        {/* Trip status: ETA is the key figure */}
                        <section aria-labelledby="trip-status-title" className="rounded-[var(--radius)] bg-panel p-5">
                            <h2 id="trip-status-title" className="sr-only">Trip status</h2>
                            <p className="flex items-center gap-2 text-[13px] text-muted" aria-live="polite">
                                {usingSimulation ? (
                                    <>
                                        <span className="size-2 rounded-full bg-warn" aria-hidden="true" />
                                        Simulated location, GPS is unavailable
                                    </>
                                ) : markerLocation ? (
                                    <>
                                        <span className="size-2 rounded-full bg-ok" aria-hidden="true" />
                                        <span className="font-medium text-ok">Live</span> location
                                    </>
                                ) : (
                                    <>
                                        <span className="size-2 rounded-full bg-faint" aria-hidden="true" />
                                        Waiting for your location…
                                    </>
                                )}
                            </p>

                            <div className="mt-3" aria-live="polite">
                                {journeyCompleted ? (
                                    <p className="text-[28px] font-semibold leading-tight text-ink">You've arrived</p>
                                ) : (
                                    <>
                                        <p className="text-[13px] text-muted">Time remaining</p>
                                        <p className="text-[32px] font-semibold leading-tight text-ink tabular">
                                            {remainingMin !== null ? `${remainingMin} min` : "—"}
                                        </p>
                                        {arrivalTime && <p className="text-[15px] text-muted tabular">Arrive around {arrivalTime}</p>}
                                    </>
                                )}
                            </div>

                            {legs.length > 0 && <TripStrip legs={legs} className="mt-4" />}

                            {currentStep && currentMode && !journeyCompleted && (
                                <div className="mt-4 rounded-[var(--radius-sm)] border border-line bg-raised p-3">
                                    <p className="text-[13px]">
                                        <span className={`font-medium ${MODE_TEXT[currentMode]}`}>{MODE_NAME[currentMode]}</span>
                                        <span className="text-muted"> · now · <span className="tabular">{currentStep.duration}</span></span>
                                    </p>
                                    <p className="mt-0.5 text-[15px] text-ink">{currentStep.description}</p>
                                </div>
                            )}

                            <div className="mt-4 flex flex-col gap-2">
                                <ShareTrackingWidget />
                                {!journeyCompleted && (
                                    <Button variant="ghost" className="w-full" onClick={() => setTripEnded(true)}>
                                        I've arrived
                                    </Button>
                                )}
                            </div>
                        </section>

                        {/* Rate trip: shown after the trip completes */}
                        {journeyCompleted && !showFeedback && (
                            <section aria-labelledby="rate-title" className="rounded-[var(--radius)] bg-panel p-5">
                                <h3 id="rate-title" className="text-[15px] font-semibold text-ink">How was your trip?</h3>
                                <p className="mt-1 text-[15px] text-muted">Your ratings help improve route suggestions.</p>
                                <Button className="mt-4 w-full" onClick={() => setShowFeedback(true)}>
                                    Rate this trip
                                </Button>
                            </section>
                        )}

                        <SafetyMonitor status={safetyStatus} lastUpdated="Just now" onSafeClick={handleSafe} onCallClick={handleCall} />

                        {/* Active incidents */}
                        {visibleIncidents.length > 0 && (
                            <section aria-labelledby="incidents-title" className="rounded-[var(--radius)] bg-panel p-5">
                                <div className="flex items-center gap-2">
                                    <AlertTriangle className="size-4 text-warn" strokeWidth={1.75} aria-hidden="true" />
                                    <h3 id="incidents-title" className="text-[15px] font-semibold text-ink">
                                        Reported on your route <span className="font-normal text-muted tabular">({visibleIncidents.length})</span>
                                    </h3>
                                </div>
                                <ul className="mt-3 flex flex-col gap-2">
                                    {visibleIncidents.map(inc => (
                                        <li key={inc.id} className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-line bg-raised p-3">
                                            <div className="min-w-0 flex-1">
                                                <p className="text-[15px] font-medium text-ink">{incidentLabel(inc.type)}</p>
                                                {inc.description && <p className="text-[13px] text-muted">{inc.description}</p>}
                                                <p className="mt-0.5 text-[13px] text-muted tabular">
                                                    Reported {new Date(inc.createdAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}
                                                    {" · clears about 90 min after report"}
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setDismissedIds(s => new Set([...s, inc.id]))}
                                                aria-label={`Hide ${incidentLabel(inc.type).toLowerCase()} report`}
                                                className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-muted transition-colors hover:bg-control hover:text-ink"
                                            >
                                                <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                                <Button variant="secondary" className="mt-3 w-full" onClick={doReroute} disabled={rerouteLoading}>
                                    <RefreshCw className={rerouteLoading ? "animate-spin" : ""} strokeWidth={1.75} aria-hidden="true" />
                                    {rerouteLoading ? "Rerouting…" : "Reroute around these"}
                                </Button>
                            </section>
                        )}

                        {route?.steps && (
                            <JourneyChecklist steps={route.steps} currentStepIndex={currentStepIndex} />
                        )}

                        {/* Emergency */}
                        <section aria-labelledby="emergency-title" className="rounded-[var(--radius)] bg-panel p-5">
                            <h3 id="emergency-title" className="text-[15px] font-semibold text-ink">Emergency</h3>
                            <p className="mt-1 text-[15px] text-muted">
                                Call the police or your emergency contact. You'll confirm before anything is dialled.
                            </p>
                            <div className="mt-4">
                                <SOSButton />
                            </div>
                        </section>
                    </div>
                </div>
            </Screen>
        </div>
    );
}
