import { useAuth, useUser } from "@clerk/clerk-react";
import { useWomenOnly, useDriverMode } from "../hooks/useWomenOnly";
import { useWeather, type WeatherData } from "../hooks/useWeather";
import { useState, useEffect, useRef, useMemo } from "react";
import { Link } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion, type Variants } from "framer-motion";
import {
    ArrowLeftRight, ArrowRight, ArrowUpDown, Car, Circle, Cloud, CloudFog, CloudLightning, CloudRain,
    History, LocateFixed, MapPin, Phone, RotateCw, Search, ShieldCheck, Sun, X,
} from "lucide-react";
import { useJsApiLoader } from '@react-google-maps/api';
import MapComponent from "../components/MapComponent";
import RouteCard from "../components/RouteCard";
import type { RouteOption } from "../components/RouteCard";
import api, { setupInterceptors } from "../api/axios";
import Navbar from "../components/Navbar";
import { Screen } from "../components/PageHeader";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import LocationInput from "../components/LocationInput";
import ServicesGrid from "../components/ServicesGrid";
import { formatIndianMobile, getEmergencyContact } from "@/lib/emergencyContact";

const libraries: ("places" | "geometry")[] = ["places", "geometry"];

const CURRENT_LOCATION = "Current Location";

type PlacePick = { label: string; coords: google.maps.LatLngLiteral };

const coordsStr = (c: google.maps.LatLngLiteral) => `${c.lat},${c.lng}`;

const pickFromPlace = (place: google.maps.places.PlaceResult): PlacePick | null =>
    place.geometry?.location
        ? {
            label: place.formatted_address || place.name || "",
            coords: { lat: place.geometry.location.lat(), lng: place.geometry.location.lng() },
        }
        : null;

/** "18.52,73.85" → coords, or null for free text. */
const parseCoords = (s: string): google.maps.LatLngLiteral | null => {
    const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(s.trim());
    return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
};

/* ── Recent searches (this device only) ─────────────────────────────── */

const RECENT_KEY = "safarlink.recentSearches";

type RecentSearch = { fromLabel: string; toLabel: string; from: string; to: string; at: number };

function loadRecent(): RecentSearch[] {
    try {
        const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
        if (!Array.isArray(raw)) return [];
        return raw
            .filter((r) => r && typeof r.fromLabel === "string" && typeof r.toLabel === "string" && typeof r.from === "string" && typeof r.to === "string")
            .slice(0, 5);
    } catch {
        return [];
    }
}

function storeRecent(list: RecentSearch[]) {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* storage blocked: keep in memory */ }
}

/** First part of an address: "Swargate, Pune, Maharashtra, India" → "Swargate". */
const shortPlace = (label: string) => label.split(",")[0].trim() || label;

/* ── Popular trips for the empty state ──────────────────────────────── */

const POPULAR: { label: string; query: string }[] = [
    { label: "Hinjewadi Phase 1", query: "Hinjewadi Phase 1, Pune" },
    { label: "Pune Railway Station", query: "Pune Railway Station, Pune" },
    { label: "Swargate", query: "Swargate, Pune" },
];

/* ── Weather helpers ────────────────────────────────────────────────── */

function weatherIcon(w: WeatherData) {
    const c = w.weather_code;
    if (c >= 95) return CloudLightning;
    if (w.is_raining || (c >= 51 && c <= 82)) return CloudRain;
    if (c === 45 || c === 48) return CloudFog;
    if (c >= 2) return Cloud;
    return Sun;
}

function greeting(d: Date) {
    const h = d.getHours();
    if (h >= 5 && h < 12) return "Good morning";
    if (h >= 12 && h < 17) return "Good afternoon";
    return "Good evening";
}

const cardStyle = { boxShadow: "var(--shadow-card)" };

export default function Dashboard() {
    const { getToken } = useAuth();
    const { user } = useUser();
    const [isDriverMode, setIsDriverMode] = useDriverMode();
    const [isWomenOnly, setIsWomenOnly] = useWomenOnly();
    const { weather, loading: weatherLoading, error: weatherError } = useWeather();
    const reduceMotion = useReducedMotion();

    // What the user typed, and the place they last picked from suggestions (if any).
    const [destination, setDestination] = useState("");
    const [startLocationAddress, setStartLocationAddress] = useState("");
    const [fromPick, setFromPick] = useState<PlacePick | null>(null);
    const [toPick, setToPick] = useState<PlacePick | null>(null);
    // The from/to actually sent to the server for the current results ("lat,lng" or free text).
    const [search, setSearch] = useState<{ from: string; to: string } | null>(null);
    const [directionsHelp, setDirectionsHelp] = useState<google.maps.DirectionsResult | null>(null);

    // Using the new RouteOption type
    const [routes, setRoutes] = useState<RouteOption[]>([]);
    const [routesError, setRoutesError] = useState<string | null>(null);
    const [selectedRoute, setSelectedRoute] = useState<RouteOption | null>(null);
    const [showRoutes, setShowRoutes] = useState(false);
    const requestIdRef = useRef(0);
    const resultsRef = useRef<HTMLElement>(null);

    const [recent, setRecent] = useState<RecentSearch[]>(loadRecent);
    const [emergencyContact] = useState<string | null>(() => getEmergencyContact());

    const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;

    const { isLoaded } = useJsApiLoader({
        id: 'google-map-script',
        googleMapsApiKey: apiKey || "",
        libraries
    });

    // Device location, used when "From" is left as "Current Location" (Pune centre until GPS answers)
    const [currentLocation, setCurrentLocation] = useState<google.maps.LatLngLiteral | null>({ lat: 18.5204, lng: 73.8567 });

    useEffect(() => {
        if (navigator.geolocation) {
            navigator.geolocation.getCurrentPosition(
                (position) => {
                    setCurrentLocation({
                        lat: position.coords.latitude,
                        lng: position.coords.longitude
                    });
                    // Keep a starting point the user already typed
                    setStartLocationAddress((prev) => prev || CURRENT_LOCATION);
                },
                () => console.log("Error getting location")
            );
        }
    }, []);

    /** Origin to send: picked place coords, device location, or the typed text. */
    const resolveOrigin = (): string | null => {
        const text = startLocationAddress.trim();
        if (fromPick && text === fromPick.label) return coordsStr(fromPick.coords);
        if (!text || text === CURRENT_LOCATION) return currentLocation ? coordsStr(currentLocation) : null;
        return text;
    };

    /** Destination to send: picked place coords, device location (after a swap), or the typed text. */
    const resolveDestination = (): string | null => {
        const text = destination.trim();
        if (toPick && text === toPick.label) return coordsStr(toPick.coords);
        if (text === CURRENT_LOCATION && currentLocation) return coordsStr(currentLocation);
        return text || null;
    };

    /** The label stored with a recent search for the current "From" field. */
    const originLabel = () => startLocationAddress.trim() || CURRENT_LOCATION;

    useEffect(() => {
        if (search && isLoaded && window.google) {
            const directionsService = new google.maps.DirectionsService();

            directionsService.route({
                origin: search.from,
                destination: search.to,
                travelMode: google.maps.TravelMode.DRIVING,
                provideRouteAlternatives: true
            }, (result, status) => {
                if (status === google.maps.DirectionsStatus.OK && result) {
                    setDirectionsHelp(result);
                } else {
                    console.error("Directions request failed due to " + status);
                }
            });
        }
    }, [search, isLoaded]);

    const rememberSearch = (entry: RecentSearch) => {
        setRecent((prev) => {
            const next = [
                entry,
                ...prev.filter((r) => !(r.fromLabel === entry.fromLabel && r.toLabel === entry.toLabel)),
            ].slice(0, 5);
            storeRecent(next);
            return next;
        });
    };

    const runSearch = async (fromStr: string, toStr: string, labels?: { from: string; to: string }) => {
        const requestId = ++requestIdRef.current;
        setSearch({ from: fromStr, to: toStr });
        setShowRoutes(true);
        setRoutes([]);
        setSelectedRoute(null);
        setRoutesError(null);

        try {
            setupInterceptors(getToken);

            // Fetch precision routes from our new Python/Node backend engine
            const params = new URLSearchParams({ from: fromStr, to: toStr });
            if (isWomenOnly) params.append("womenOnly", "true");
            const response = await api.get(`/routes?${params.toString()}`);
            if (requestId !== requestIdRef.current) return; // a newer search replaced this one

            if (response.data && response.data.length > 0) {
                // Map the backend JourneyRoute into the frontend RouteOption format expected by components
                const mappedRoutes: RouteOption[] = response.data.map((r: any) => ({
                    id: r.id,
                    type: r.type,
                    duration: `${r.totalDuration} mins`,
                    distance: r.segments.reduce((acc: number, seg: any) => {
                        // Attempt to extract distance from description (e.g. "Direct Auto Ride (15.5 km)")
                        const match = seg.description.match(/([\d.]+)\s*km/);
                        return acc + (match ? parseFloat(match[1]) : 0);
                    }, 0).toFixed(1) + ' km', // Approximate total if possible, or just string
                    price: r.totalCost,
                    calories: r.calories || 0,
                    co2: r.co2 || 0,
                    safetyScore: r.safetyScore,
                    tags: [], // Could be added from backend if needed
                    // Raw backend segments (mode, duration, cost, description): RouteDetails turns these into booking segments
                    segments: r.segments,
                    steps: r.segments.map((seg: any) => {
                        let iconType = seg.mode;
                        if (iconType === 'walking') iconType = 'walk';
                        if (iconType === 'shared-auto' || iconType === 'pooling') iconType = 'auto';

                        return {
                            type: iconType,
                            duration: `${seg.duration} mins`,
                            description: seg.description
                        };
                    })
                }));

                // Fallback for distance calculation if regex extraction fails:
                mappedRoutes.forEach(r => {
                    if (r.distance === "0.0 km") r.distance = "Varies"; // or calc from polyline natively
                });

                setRoutes(mappedRoutes);
                setSelectedRoute(mappedRoutes[0]);
                if (labels) rememberSearch({ fromLabel: labels.from, toLabel: labels.to, from: fromStr, to: toStr, at: Date.now() });
            } else {
                setRoutesError("No routes found to this destination. Try a nearby landmark or station.");
            }
        } catch (err: any) {
            if (requestId !== requestIdRef.current) return;
            console.error("Failed to fetch precision routes:", err);
            setRoutesError(err?.response?.status === 404
                ? "No routes found to this destination. Try a nearby landmark or station."
                : "We couldn't load routes right now. Check your connection and search again.");
        }
    };

    /** On phones the results sit below the quick actions, so bring them into view. */
    const revealResults = () => {
        if (typeof window === "undefined" || window.innerWidth >= 1024) return;
        requestAnimationFrame(() =>
            resultsRef.current?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" })
        );
    };

    const handleStartLocationSelect = (place: google.maps.places.PlaceResult) => {
        const p = pickFromPlace(place);
        if (!p) return;
        setFromPick(p);
        setStartLocationAddress(p.label);
    };

    // Picking a destination suggestion searches straight away
    const handleDestinationSelect = (place: google.maps.places.PlaceResult) => {
        const p = pickFromPlace(place);
        if (!p) return;
        setToPick(p);
        setDestination(p.label);
        const from = resolveOrigin();
        if (from) {
            runSearch(from, coordsStr(p.coords), { from: originLabel(), to: p.label });
            revealResults();
        }
    };

    // "Find routes": works with typed text as well as picked suggestions
    const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const from = resolveOrigin();
        const to = resolveDestination();
        if (!to) {
            setRoutesError("Enter a destination to find routes.");
            return;
        }
        if (!from) {
            setRoutesError("Enter a starting point to find routes.");
            return;
        }
        runSearch(from, to, { from: originLabel(), to: destination.trim() });
        revealResults();
    };

    /** Swap From and To, keeping any picked places with their text. */
    const handleSwap = () => {
        const from = startLocationAddress;
        const fp = fromPick;
        setStartLocationAddress(destination);
        setFromPick(toPick);
        setDestination(from);
        setToPick(fp);
    };

    /** A popular-trip chip: fill "To" and search from the current origin. */
    const searchPopular = (query: string) => {
        setDestination(query);
        setToPick(null);
        const from = resolveOrigin();
        if (!from) {
            setRoutesError("Enter a starting point to find routes.");
            return;
        }
        runSearch(from, query, { from: originLabel(), to: query });
    };

    /** Re-run a recent search with the same places. */
    const rerunRecent = (r: RecentSearch) => {
        const fromC = parseCoords(r.from);
        const toC = parseCoords(r.to);
        const fromIsDevice = r.fromLabel === CURRENT_LOCATION;
        setStartLocationAddress(r.fromLabel);
        setDestination(r.toLabel);
        setFromPick(!fromIsDevice && fromC ? { label: r.fromLabel, coords: fromC } : null);
        setToPick(toC ? { label: r.toLabel, coords: toC } : null);
        const from = fromIsDevice && currentLocation ? coordsStr(currentLocation) : r.from;
        runSearch(from, r.to, { from: r.fromLabel, to: r.toLabel });
        revealResults();
    };

    const clearRecent = () => {
        setRecent([]);
        storeRecent([]);
    };

    const findingRoutes = showRoutes && routes.length === 0 && !routesError;

    const firstName = user?.firstName?.trim();
    const hello = useMemo(() => greeting(new Date()), []);
    const weatherReady = !weatherLoading && !weatherError;
    const WeatherIcon = weatherIcon(weather);
    const roadLeg = directionsHelp?.routes[0]?.legs[0];
    const usingDevice = !startLocationAddress.trim() || startLocationAddress.trim() === CURRENT_LOCATION;

    /* Motion: one quick staggered entrance; nothing loops. */
    const container: Variants = {
        hidden: {},
        show: { transition: { staggerChildren: reduceMotion ? 0 : 0.05 } },
    };
    const item: Variants = reduceMotion
        ? { hidden: { opacity: 1 }, show: { opacity: 1 } }
        : {
            hidden: { opacity: 0, y: 10 },
            show: { opacity: 1, y: 0, transition: { duration: 0.28, ease: [0.2, 0.7, 0.2, 1] } },
        };

    return (
        <>
            <Navbar
                isWomenOnly={isWomenOnly}
                setIsWomenOnly={setIsWomenOnly}
                isDriverMode={isDriverMode}
                setIsDriverMode={setIsDriverMode}
            />

            <Screen wide>
                <motion.div variants={container} initial="hidden" animate="show" className="flex flex-col gap-6 lg:gap-8">
                    {/* ── 1. Greeting + live chips ─────────────────────────── */}
                    <motion.header variants={item} className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                        <div className="min-w-0">
                            <h1 className="text-[28px] font-bold leading-tight tracking-[-0.025em] text-ink sm:text-[34px]">
                                {hello}{firstName ? `, ${firstName}` : ""}
                            </h1>
                            <p className="mt-1.5 text-[15px] text-muted">
                                Plan a trip across Pune by metro, bus, auto and car pool.
                            </p>
                        </div>
                        <ul className="flex flex-wrap items-center gap-2" aria-label="Right now">
                            {weatherReady && (
                                <li
                                    className={`inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13px] font-medium ${weather.is_raining
                                        ? "border-transparent bg-warn-soft text-warn"
                                        : "border-line bg-raised text-ink"
                                        }`}
                                >
                                    <WeatherIcon className={`h-4 w-4 ${weather.is_raining ? "" : "text-muted"}`} strokeWidth={1.9} aria-hidden="true" />
                                    <span className="tabular">{Math.round(weather.temperature_c)}°C</span>
                                    <span className={weather.is_raining ? "" : "text-muted"}>{weather.weather_description}</span>
                                    <span className="sr-only">in Pune</span>
                                </li>
                            )}
                            {(isDriverMode || isWomenOnly) && (
                                <li className="inline-flex h-9 items-center gap-2 rounded-full bg-accent-soft px-3.5 text-[13px] font-semibold text-accent">
                                    {isDriverMode
                                        ? <Car className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                                        : <ShieldCheck className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />}
                                    {isDriverMode ? "Driver mode on" : "Women-only rides on"}
                                </li>
                            )}
                        </ul>
                    </motion.header>

                    {/* ── 2. Where to? (hero) ─────────────────────────────── */}
                    <motion.section
                        variants={item}
                        aria-labelledby="trip-form-title"
                        className="rounded-[var(--radius)] border border-line bg-raised p-5 sm:p-7"
                        style={cardStyle}
                    >
                        <div className="mb-5 flex items-baseline justify-between gap-3">
                            <h2 id="trip-form-title" className="text-[22px] font-bold tracking-[-0.02em] text-ink sm:text-[24px]">
                                Where to?
                            </h2>
                            <span className="hidden items-center gap-1.5 text-[13px] text-muted sm:inline-flex">
                                <LocateFixed className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                                {usingDevice ? "Starting from your location" : "Custom starting point"}
                            </span>
                        </div>

                        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                            <div className="grid grid-cols-1 items-end gap-3 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto]">
                                <div className="flex min-w-0 flex-col gap-1.5">
                                    <label htmlFor="trip-from" className="text-[13px] font-medium text-muted">From</label>
                                    <LocationInput
                                        id="trip-from"
                                        name="trip-from"
                                        size="lg"
                                        placeholder="Starting point"
                                        value={startLocationAddress}
                                        onChange={setStartLocationAddress}
                                        onPlaceSelected={handleStartLocationSelect}
                                        ready={isLoaded}
                                        icon={<Circle className="h-4 w-4 shrink-0 text-ink" strokeWidth={2.25} aria-hidden="true" />}
                                    />
                                </div>

                                <div className="flex justify-end lg:justify-center lg:pb-2">
                                    <button
                                        type="button"
                                        onClick={handleSwap}
                                        aria-label="Swap starting point and destination"
                                        title="Swap"
                                        className="-my-3 flex h-10 w-10 items-center justify-center rounded-full border border-line bg-raised text-muted transition-colors hover:bg-control hover:text-ink lg:my-0"
                                    >
                                        <ArrowUpDown className="h-4 w-4 lg:hidden" strokeWidth={1.9} aria-hidden="true" />
                                        <ArrowLeftRight className="hidden h-4 w-4 lg:block" strokeWidth={1.9} aria-hidden="true" />
                                    </button>
                                </div>

                                <div className="flex min-w-0 flex-col gap-1.5">
                                    <label htmlFor="trip-to" className="text-[13px] font-medium text-muted">To</label>
                                    <LocationInput
                                        id="trip-to"
                                        name="trip-to"
                                        size="lg"
                                        placeholder="Destination"
                                        value={destination}
                                        onChange={setDestination}
                                        onPlaceSelected={handleDestinationSelect}
                                        ready={isLoaded}
                                        icon={<MapPin className="h-[18px] w-[18px] shrink-0 text-accent" strokeWidth={2} aria-hidden="true" />}
                                    />
                                </div>

                                <Button type="submit" size="lg" className="mt-1 h-14 w-full px-7 text-[16px] lg:mt-0 lg:w-auto">
                                    <Search className="size-[18px]" strokeWidth={2.25} aria-hidden="true" />
                                    Find routes
                                </Button>
                            </div>

                            {isWomenOnly && (
                                <p className="flex items-center gap-2 rounded-[var(--radius-sm)] bg-accent-soft px-3.5 py-2.5 text-[13px] text-ink">
                                    <ShieldCheck className="h-4 w-4 shrink-0 text-accent" strokeWidth={1.9} aria-hidden="true" />
                                    Women-only rides are on. Routes will prefer women-only options where they exist.
                                </p>
                            )}
                        </form>
                    </motion.section>

                    {/* ── 3. Quick actions ────────────────────────────────── */}
                    <motion.section variants={item} aria-labelledby="actions-title">
                        <h2 id="actions-title" className="mb-3 text-[15px] font-semibold text-ink">Quick actions</h2>
                        <ServicesGrid />
                    </motion.section>

                    {/* ── 4. Results + map ────────────────────────────────── */}
                    <motion.div variants={item} className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
                        <section
                            ref={resultsRef}
                            aria-labelledby="routes-title"
                            className="flex min-w-0 scroll-mt-4 flex-col rounded-[var(--radius)] border border-line bg-raised p-5 sm:p-6 lg:col-span-5"
                            style={cardStyle}
                        >
                            <div className="mb-4 flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <h2 id="routes-title" className="text-[18px] font-semibold text-ink">Routes</h2>
                                    {showRoutes && search && (
                                        <p className="mt-0.5 truncate text-[13px] text-muted">
                                            {shortPlace(startLocationAddress || CURRENT_LOCATION)} to {shortPlace(destination || "destination")}
                                        </p>
                                    )}
                                </div>
                                {routes.length > 0 && showRoutes && (
                                    <Badge variant="secondary" className="tabular shrink-0">
                                        {routes.length} {routes.length === 1 ? "option" : "options"}
                                    </Badge>
                                )}
                            </div>

                            <div aria-live="polite" aria-busy={findingRoutes} className="flex flex-col gap-3 lg:max-h-[620px] lg:overflow-y-auto lg:pr-1">
                                {routesError && (
                                    <div role="alert" className="flex flex-col gap-3 rounded-[var(--radius-sm)] bg-danger-soft px-4 py-3.5">
                                        <p className="text-[15px] text-danger">{routesError}</p>
                                        {search && showRoutes && routesError.startsWith("We couldn't") && (
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="self-start"
                                                onClick={() => runSearch(search.from, search.to)}
                                            >
                                                <RotateCw aria-hidden="true" />
                                                Try again
                                            </Button>
                                        )}
                                    </div>
                                )}

                                {!showRoutes && !routesError && (
                                    <div className="flex flex-col gap-5 py-2">
                                        <div>
                                            <p className="text-[17px] font-semibold text-ink">Nothing planned yet</p>
                                            <p className="mt-1 text-[15px] text-muted">
                                                Enter a destination above, or start with a trip Pune riders take often.
                                            </p>
                                        </div>
                                        <div>
                                            <p className="mb-2.5 text-[13px] font-medium text-faint">Popular trips from where you are</p>
                                            <ul className="flex flex-col gap-2">
                                                {POPULAR.map((p) => (
                                                    <li key={p.label}>
                                                        <button
                                                            type="button"
                                                            onClick={() => searchPopular(p.query)}
                                                            className="group flex w-full items-center gap-3 rounded-[var(--radius-sm)] border border-line bg-raised px-3.5 py-3 text-left transition-colors hover:bg-panel"
                                                        >
                                                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-panel text-muted group-hover:text-accent">
                                                                <MapPin className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                                                            </span>
                                                            <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-ink">{p.label}</span>
                                                            <ArrowRight className="h-4 w-4 text-faint transition-colors group-hover:text-ink" strokeWidth={1.9} aria-hidden="true" />
                                                        </button>
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    </div>
                                )}

                                {findingRoutes && (
                                    <>
                                        <p className="text-[15px] text-muted">Finding routes…</p>
                                        {[0, 1].map((i) => (
                                            <div key={i} className="rounded-[var(--radius)] border border-line p-4" aria-hidden="true">
                                                <div className="h-3.5 w-24 rounded-full bg-control" />
                                                <div className="mt-4 h-2 w-full rounded-full bg-control" />
                                                <div className="mt-5 grid grid-cols-2 gap-4">
                                                    <div className="h-7 w-20 rounded-md bg-control" />
                                                    <div className="h-7 w-16 rounded-md bg-control" />
                                                </div>
                                            </div>
                                        ))}
                                    </>
                                )}

                                <AnimatePresence initial={false}>
                                    {showRoutes && routes.map((route, i) => (
                                        <motion.div
                                            key={route.id}
                                            layout={!reduceMotion}
                                            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                                            animate={{ opacity: 1, y: 0, transition: { duration: 0.25, delay: reduceMotion ? 0 : i * 0.04 } }}
                                            exit={reduceMotion ? undefined : { opacity: 0, transition: { duration: 0.12 } }}
                                        >
                                            <RouteCard
                                                route={route}
                                                selected={selectedRoute?.id === route.id}
                                                onSelect={setSelectedRoute}
                                                originStr={startLocationAddress}
                                                destStr={destination}
                                                originCoords={search?.from ?? ""}
                                                destCoords={search?.to ?? ""}
                                            />
                                        </motion.div>
                                    ))}
                                </AnimatePresence>
                            </div>
                        </section>

                        <section
                            aria-label="Map"
                            className="relative h-[360px] min-w-0 overflow-hidden rounded-[var(--radius)] border border-line bg-panel sm:h-[440px] lg:col-span-7 lg:h-full lg:min-h-[560px]"
                            style={cardStyle}
                        >
                            <MapComponent isLoaded={isLoaded} directions={directionsHelp} />
                            {roadLeg?.distance && roadLeg?.duration && (
                                <p className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-2 rounded-full border border-line bg-raised px-3 py-1.5 text-[13px] text-ink">
                                    <span className="text-muted">By road</span>
                                    <span className="tabular font-semibold">{roadLeg.distance.text}</span>
                                    <span className="text-faint" aria-hidden="true">·</span>
                                    <span className="tabular font-semibold">{roadLeg.duration.text}</span>
                                </p>
                            )}
                        </section>
                    </motion.div>

                    {/* ── 5. Today / safety / recent ──────────────────────── */}
                    <motion.div variants={item} className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-12 lg:gap-6">
                        {/* Today in Pune */}
                        <section
                            aria-labelledby="today-title"
                            className="flex flex-col rounded-[var(--radius)] border border-line bg-raised p-5 sm:p-6 lg:col-span-4"
                            style={cardStyle}
                        >
                            <h2 id="today-title" className="text-[15px] font-semibold text-ink">Today in Pune</h2>
                            {weatherLoading && <p className="mt-3 text-[15px] text-muted">Checking the weather…</p>}
                            {!weatherLoading && weatherError && (
                                <p className="mt-3 text-[15px] text-muted">Weather is unavailable right now. Routes still work as usual.</p>
                            )}
                            {weatherReady && (
                                <>
                                    <div className="mt-4 flex items-center gap-4">
                                        <span className={`flex h-12 w-12 items-center justify-center rounded-[var(--radius-sm)] ${weather.is_raining ? "bg-warn-soft text-warn" : "bg-panel text-ink"}`}>
                                            <WeatherIcon className="h-6 w-6" strokeWidth={1.75} aria-hidden="true" />
                                        </span>
                                        <div>
                                            <p className="tabular text-[28px] font-bold leading-none tracking-[-0.02em] text-ink">
                                                {Math.round(weather.temperature_c)}°C
                                            </p>
                                            <p className="mt-1 text-[13px] text-muted">{weather.weather_description}</p>
                                        </div>
                                    </div>
                                    <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-rule pt-4 text-[13px]">
                                        <div>
                                            <dt className="text-muted">Chance of rain</dt>
                                            <dd className="tabular mt-0.5 text-[15px] font-semibold text-ink">{weather.rain_probability_pct}%</dd>
                                        </div>
                                        <div>
                                            <dt className="text-muted">Rainfall</dt>
                                            <dd className="tabular mt-0.5 text-[15px] font-semibold text-ink">{weather.precipitation_mm} mm</dd>
                                        </div>
                                    </dl>
                                    {weather.monsoon_advisory ? (
                                        <p className="mt-4 rounded-[var(--radius-sm)] bg-warn-soft px-3.5 py-2.5 text-[13px] text-warn">
                                            {weather.monsoon_advisory}
                                        </p>
                                    ) : (
                                        <p className="mt-4 text-[13px] text-muted">No weather advisories for Pune right now.</p>
                                    )}
                                </>
                            )}
                        </section>

                        {/* Your safety */}
                        <section
                            aria-labelledby="safety-title"
                            className="flex flex-col rounded-[var(--radius)] border border-line bg-raised p-5 sm:p-6 lg:col-span-4"
                            style={cardStyle}
                        >
                            <h2 id="safety-title" className="text-[15px] font-semibold text-ink">Your safety</h2>
                            <div className="mt-4 flex items-start justify-between gap-4">
                                <div className="min-w-0">
                                    <label htmlFor="dash-women-only" className="text-[15px] font-medium text-ink">Women-only rides</label>
                                    <p className="mt-0.5 text-[13px] text-muted">
                                        {isWomenOnly
                                            ? "On. Searches prefer women-only autos and pools."
                                            : "Off. Turn on to prefer women-only autos and pools."}
                                    </p>
                                </div>
                                <Switch id="dash-women-only" checked={isWomenOnly} onCheckedChange={setIsWomenOnly} className="mt-0.5" />
                            </div>
                            <div className="mt-4 flex items-start gap-3 border-t border-rule pt-4">
                                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${emergencyContact ? "bg-ok-soft text-ok" : "bg-panel text-muted"}`}>
                                    <Phone className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                                </span>
                                <div className="min-w-0">
                                    <p className="text-[15px] font-medium text-ink">
                                        {emergencyContact ? "Emergency contact saved" : "No emergency contact yet"}
                                    </p>
                                    <p className="mt-0.5 text-[13px] text-muted">
                                        {emergencyContact
                                            ? <span className="tabular">{formatIndianMobile(emergencyContact)} is called from SOS.</span>
                                            : "Add one so SOS can call them in one tap."}
                                    </p>
                                    <Link
                                        to="/tracking"
                                        className="mt-2 inline-flex items-center gap-1 text-[13px] font-semibold text-accent underline-offset-4 hover:underline"
                                    >
                                        {emergencyContact ? "Manage in live tracking" : "Set it in live tracking"}
                                        <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                                    </Link>
                                </div>
                            </div>
                        </section>

                        {/* Recent searches */}
                        <section
                            aria-labelledby="recent-title"
                            className="flex flex-col rounded-[var(--radius)] border border-line bg-raised p-5 sm:p-6 md:col-span-2 lg:col-span-4"
                            style={cardStyle}
                        >
                            <div className="flex items-center justify-between gap-3">
                                <h2 id="recent-title" className="text-[15px] font-semibold text-ink">Recent searches</h2>
                                {recent.length > 0 && (
                                    <button
                                        type="button"
                                        onClick={clearRecent}
                                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[13px] text-muted transition-colors hover:text-ink"
                                    >
                                        <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                                        Clear
                                    </button>
                                )}
                            </div>
                            {recent.length === 0 ? (
                                <div className="mt-4 flex items-start gap-3">
                                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-panel text-muted">
                                        <History className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                                    </span>
                                    <p className="text-[13px] text-muted">
                                        Trips you search for show up here, so you can plan them again in one tap. They stay on this device.
                                    </p>
                                </div>
                            ) : (
                                <ul className="-mx-2 mt-2 flex flex-col">
                                    {recent.map((r) => (
                                        <li key={`${r.fromLabel}→${r.toLabel}`}>
                                            <button
                                                type="button"
                                                onClick={() => rerunRecent(r)}
                                                className="group flex w-full items-center gap-3 rounded-[var(--radius-sm)] px-2 py-2.5 text-left transition-colors hover:bg-panel"
                                            >
                                                <History className="h-4 w-4 shrink-0 text-faint" strokeWidth={1.9} aria-hidden="true" />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate text-[15px] font-medium text-ink">{shortPlace(r.toLabel)}</span>
                                                    <span className="block truncate text-[13px] text-muted">
                                                        From {r.fromLabel === CURRENT_LOCATION ? "your location" : shortPlace(r.fromLabel)}
                                                    </span>
                                                </span>
                                                <ArrowRight className="h-4 w-4 shrink-0 text-faint transition-colors group-hover:text-ink" strokeWidth={1.9} aria-hidden="true" />
                                                <span className="sr-only">Search again</span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </section>
                    </motion.div>
                </motion.div>
            </Screen>
        </>
    );
}
