import { GoogleMap, Marker, DirectionsRenderer, Circle, OverlayView } from '@react-google-maps/api';
import { memo, useCallback, useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import type { Incident } from './IncidentReporter';

const containerStyle = { width: '100%', height: '100%', minHeight: '400px' };
const defaultCenter = { lat: 18.5204, lng: 73.8567 }; // Pune

/* Quiet basemaps. The Maps JS API only accepts literal colours, so these are the one place
   hex values live; they mirror the Monsoon ground/panel/rule tones from index.css. */
const QUIET_LIGHT: google.maps.MapTypeStyle[] = [
    { elementType: 'geometry', stylers: [{ color: '#F2F2F4' }] },
    { elementType: 'labels.text.fill', stylers: [{ color: '#5A5A66' }] },
    { elementType: 'labels.text.stroke', stylers: [{ color: '#FFFFFF' }] },
    { featureType: 'poi', stylers: [{ visibility: 'off' }] },
    { featureType: 'poi.park', elementType: 'geometry', stylers: [{ visibility: 'on' }, { color: '#ECEEF0' }] },
    { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
    { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#FFFFFF' }] },
    { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#E6E6EA' }] },
    { featureType: 'road', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
    { featureType: 'transit.line', elementType: 'geometry', stylers: [{ color: '#D4D4DA' }] },
    { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#DCE4F2' }] },
];

const QUIET_DARK: google.maps.MapTypeStyle[] = [
    { elementType: 'geometry', stylers: [{ color: '#121215' }] },
    { elementType: 'labels.text.fill', stylers: [{ color: '#A3A3AE' }] },
    { elementType: 'labels.text.stroke', stylers: [{ color: '#000000' }] },
    { featureType: 'poi', stylers: [{ visibility: 'off' }] },
    { featureType: 'poi.park', elementType: 'geometry', stylers: [{ visibility: 'on' }, { color: '#101013' }] },
    { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#1C1C21' }] },
    { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#26262C' }] },
    { featureType: 'road', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
    { featureType: 'transit.line', elementType: 'geometry', stylers: [{ color: '#232328' }] },
    { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0A1020' }] },
];

/** Read a design token (e.g. "--accent") as a literal colour for the Maps API. */
function token(name: string, fallback: string): string {
    if (typeof document === 'undefined') return fallback;
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Track the app theme (ThemeContext toggles the `dark` class on <html>). */
function useIsDark(): boolean {
    const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'));
    useEffect(() => {
        const el = document.documentElement;
        const obs = new MutationObserver(() => setIsDark(el.classList.contains('dark')));
        obs.observe(el, { attributes: true, attributeFilter: ['class'] });
        return () => obs.disconnect();
    }, []);
    return isDark;
}

const incidentLabel = (type: string) => {
    if (type === 'police_naka') return 'Police check';
    const s = type.replace(/_/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
};

interface MapComponentProps {
    isLoaded: boolean;
    directions?: google.maps.DirectionsResult | null;
    simulationLocation?: google.maps.LatLngLiteral | null;
    currentStepType?: string;
    /** Active incidents to display as danger-zone circles on the map */
    incidents?: Incident[];
}

function MapComponent({ isLoaded, directions, simulationLocation, currentStepType, incidents = [] }: MapComponentProps) {
    const [userLocation, setUserLocation] = useState<google.maps.LatLngLiteral | null>(null);
    const [map, setMap] = useState<google.maps.Map | null>(null);
    const isDark = useIsDark();

    useEffect(() => {
        if (!navigator.geolocation) return;
        const id = navigator.geolocation.watchPosition(
            (pos) => setUserLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
            (err) => console.warn("Geolocation error:", err)
        );
        return () => navigator.geolocation.clearWatch(id);
    }, []);

    // Pan to user location on first fix
    useEffect(() => {
        if (map && userLocation) map.panTo(userLocation);
    }, [map, userLocation]);

    const { socket } = useSocket();
    const [riders, setRiders] = useState<{ [key: string]: { lat: number; lng: number } }>({});

    useEffect(() => {
        if (!socket) return;
        const handler = (data: { rideId: string; lat: number; lng: number }) => {
            setRiders(prev => ({ ...prev, [data.rideId]: { lat: data.lat, lng: data.lng } }));
        };
        socket.on('location_update', handler);
        return () => { socket.off('location_update', handler); };
    }, [socket]);

    const onLoad = useCallback((m: google.maps.Map) => setMap(m), []);
    const onUnmount = useCallback(() => setMap(null), []);

    if (!isLoaded) {
        return (
            <div className="flex h-full min-h-[400px] items-center justify-center bg-panel text-[15px] text-muted" aria-live="polite">
                Loading map…
            </div>
        );
    }

    // Drive map center: prefer user GPS → then first incident → then directions start → default
    const center = userLocation
        ?? (incidents[0] ? { lat: incidents[0].lat, lng: incidents[0].lng } : null)
        ?? defaultCenter;

    // Re-read tokens on every render so colours follow the light/dark theme.
    const accent = token('--accent', '#2F5BFF');
    const alt = token('--faint', '#8C8C98');
    const danger = token('--danger', '#C8261E');
    const warn = token('--warn', '#9A5B00');
    const raised = token('--raised', '#FFFFFF');

    return (
        <GoogleMap
            mapContainerStyle={containerStyle}
            center={center}
            zoom={14}
            onLoad={onLoad}
            onUnmount={onUnmount}
            options={{
                mapTypeControl: false,
                streetViewControl: false,
                fullscreenControl: false,
                clickableIcons: false,
                styles: isDark ? QUIET_DARK : QUIET_LIGHT,
                backgroundColor: isDark ? '#121215' : '#F2F2F4',
            }}
        >
            {/* ── User GPS dot ─────────────────────────────────────────────── */}
            {userLocation && (
                <Marker
                    position={userLocation}
                    title="You are here"
                    zIndex={100}
                    icon={{
                        path: window.google.maps.SymbolPath.CIRCLE,
                        scale: 8,
                        fillColor: accent,
                        fillOpacity: 1,
                        strokeColor: raised,
                        strokeWeight: 3,
                    }}
                />
            )}

            {/* ── Simulation / transport-mode marker ───────────────────────── */}
            {simulationLocation && (
                <Marker
                    position={simulationLocation}
                    zIndex={50}
                    icon={{
                        url: currentStepType === 'walk'
                            ? 'https://maps.google.com/mapfiles/kml/shapes/man.png'
                            : currentStepType === 'metro' || currentStepType === 'train'
                                ? 'https://maps.google.com/mapfiles/kml/shapes/rail.png'
                                : currentStepType === 'bus'
                                    ? 'https://maps.google.com/mapfiles/kml/shapes/bus.png'
                                    : 'https://maps.google.com/mapfiles/kml/shapes/cabs.png',
                        scaledSize: new window.google.maps.Size(40, 40),
                    }}
                />
            )}

            {/* ── Route polylines: the suggested route in accent, alternatives quiet ── */}
            {directions && directions.routes.map((_r, idx) => (
                <DirectionsRenderer
                    key={idx}
                    directions={directions}
                    routeIndex={idx}
                    options={{
                        suppressMarkers: idx !== 0,
                        polylineOptions: {
                            strokeColor: idx === 0 ? accent : alt,
                            strokeWeight: idx === 0 ? 6 : 5,
                            strokeOpacity: idx === 0 ? 0.95 : 0.6,
                            zIndex: 10 - idx,
                        },
                    }}
                />
            ))}

            {/* ── Danger zone overlays for each active incident ──────────────
                 1. Filled danger Circle (200m radius = visible danger area)
                 2. Outer warning ring   (400m = awareness zone)
                 3. Label via OverlayView (floats over the map, so it may carry a soft shadow)
             */}
            {incidents.map((inc) => {
                const pos = { lat: inc.lat, lng: inc.lng };
                return (
                    <div key={inc.id}>
                        <Circle
                            center={pos}
                            radius={200}
                            options={{
                                fillColor: danger,
                                fillOpacity: 0.2,
                                strokeColor: danger,
                                strokeOpacity: 0.8,
                                strokeWeight: 2,
                                zIndex: 20,
                            }}
                        />
                        <Circle
                            center={pos}
                            radius={400}
                            options={{
                                fillColor: warn,
                                fillOpacity: 0.06,
                                strokeColor: warn,
                                strokeOpacity: 0.4,
                                strokeWeight: 1.5,
                                zIndex: 19,
                            }}
                        />
                        <OverlayView position={pos} mapPaneName={OverlayView.OVERLAY_MOUSE_TARGET}>
                            <div className="-mt-2 flex -translate-x-1/2 -translate-y-full select-none items-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-raised px-2.5 py-1 text-[13px] font-medium text-danger shadow-[0_4px_12px_-4px_rgb(0_0_0/0.25)]">
                                <AlertTriangle className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                                {incidentLabel(inc.type)}
                            </div>
                        </OverlayView>
                    </div>
                );
            })}

            {/* ── Other riders ─────────────────────────────────────────────── */}
            {Object.entries(riders).map(([id, loc]) => (
                <Marker
                    key={id}
                    position={loc}
                    icon={{
                        url: "https://maps.google.com/mapfiles/kml/shapes/cabs.png",
                        scaledSize: new window.google.maps.Size(30, 30),
                    }}
                />
            ))}
        </GoogleMap>
    );
}

export default memo(MapComponent);
