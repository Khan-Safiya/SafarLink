/**
 * Route safety from real, crowd-reported incidents.
 *
 * The score is 100 minus a penalty for each active incident within `nearM` of the route. When nobody has
 * reported anything in the route's area there is no evidence either way, so the score is `null` and the
 * UI shows "—" instead of inventing a number.
 */

export type LatLng = [number, number]; // [lat, lng]
export type IncidentPoint = { lat: number; lng: number };

const PENALTY_PER_INCIDENT = 15;
const EARTH_M = 6_371_000;
const toRad = (d: number) => (d * Math.PI) / 180;

/** Decodes a Google encoded polyline into [lat, lng] points. */
export function decodePolyline(encoded: string): LatLng[] {
    const points: LatLng[] = [];
    let index = 0, lat = 0, lng = 0;
    while (index < encoded.length) {
        for (const axis of [0, 1]) {
            let result = 0, shift = 0, byte: number;
            do {
                byte = encoded.charCodeAt(index++) - 63;
                result |= (byte & 0x1f) << shift;
                shift += 5;
            } while (byte >= 0x20);
            const delta = result & 1 ? ~(result >> 1) : result >> 1;
            if (axis === 0) lat += delta;
            else lng += delta;
        }
        points.push([lat / 1e5, lng / 1e5]);
    }
    return points;
}

function haversineM(a: LatLng, b: LatLng): number {
    const dLat = toRad(b[0] - a[0]);
    const dLng = toRad(b[1] - a[1]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_M * Math.asin(Math.sqrt(h));
}

/** Distance from point p to segment ab, in metres (equirectangular projection; fine at city scale). */
function distanceToSegmentM(p: LatLng, a: LatLng, b: LatLng): number {
    const kx = Math.cos(toRad(p[0])) * (Math.PI / 180) * EARTH_M;
    const ky = (Math.PI / 180) * EARTH_M;
    const ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky;
    const bx = (b[1] - p[1]) * kx, by = (b[0] - p[0]) * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    return Math.hypot(ax + t * dx, ay + t * dy);
}

function distanceToRouteM(p: LatLng, route: LatLng[]): number {
    if (route.length === 1) return haversineM(p, route[0]);
    let best = Infinity;
    for (let i = 1; i < route.length; i++) best = Math.min(best, distanceToSegmentM(p, route[i - 1], route[i]));
    return best;
}

/** The route's bounding box, padded by `padM` metres on every side. */
export function boundingBox(route: LatLng[], padM: number) {
    const lats = route.map((p) => p[0]);
    const lngs = route.map((p) => p[1]);
    const dLat = padM / ((Math.PI / 180) * EARTH_M);
    const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
    const dLng = dLat / Math.cos(toRad(midLat));
    return {
        minLat: Math.min(...lats) - dLat,
        maxLat: Math.max(...lats) + dLat,
        minLng: Math.min(...lngs) - dLng,
        maxLng: Math.max(...lngs) + dLng,
    };
}

/**
 * @param route    the route's points
 * @param incidents active incidents in the route's area (e.g. its bounding box padded by 2 km)
 */
export function safetyScore(route: LatLng[], incidents: IncidentPoint[], nearM = 300): number | null {
    if (route.length === 0 || incidents.length === 0) return null;
    const near = incidents.filter((i) => distanceToRouteM([i.lat, i.lng], route) <= nearM).length;
    return Math.max(0, 100 - PENALTY_PER_INCIDENT * near);
}
