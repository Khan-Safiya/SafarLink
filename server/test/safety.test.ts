import { describe, expect, it } from 'vitest';
import { boundingBox, decodePolyline, safetyScore } from '../services/safety';

describe('decodePolyline', () => {
    it("decodes Google's reference example", () => {
        const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
        expect(pts).toHaveLength(3);
        expect(pts[0][0]).toBeCloseTo(38.5, 5);
        expect(pts[0][1]).toBeCloseTo(-120.2, 5);
        expect(pts[2][0]).toBeCloseTo(43.252, 5);
        expect(pts[2][1]).toBeCloseTo(-126.453, 5);
    });
});

// A short straight route through Shivajinagar (lat, lng).
const route: [number, number][] = [
    [18.5300, 73.8400],
    [18.5305, 73.8450],
    [18.5310, 73.8500],
];

describe('safetyScore', () => {
    it('is null when there is no incident data for the area', () => {
        expect(safetyScore(route, [])).toBeNull();
    });

    it('is 100 when the area has reports but none near the route', () => {
        const farAway = [{ lat: 18.5450, lng: 73.8450 }]; // ~1.6 km north
        expect(safetyScore(route, farAway)).toBe(100);
    });

    it('drops with each incident within 300 m of the route', () => {
        const farAway = { lat: 18.5450, lng: 73.8450 };
        const near = [
            { lat: 18.5302, lng: 73.8420 },
            { lat: 18.5306, lng: 73.8455 },
            { lat: 18.5311, lng: 73.8495 },
        ];
        const one = safetyScore(route, [farAway, near[0]])!;
        const three = safetyScore(route, [farAway, ...near])!;
        expect(one).toBeLessThan(100);
        expect(three).toBeLessThan(one);
        expect(three).toBeGreaterThanOrEqual(0);
    });
});

describe('boundingBox', () => {
    it('pads the route box by the given distance', () => {
        const box = boundingBox(route, 1000);
        expect(box.minLat).toBeLessThan(18.5300);
        expect(box.maxLat).toBeGreaterThan(18.5310);
        expect(box.maxLat - 18.5310).toBeCloseTo(0.009, 3); // ~1 km of latitude
    });
});
