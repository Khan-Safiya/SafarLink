import { describe, expect, it } from "vitest";
import type { FareOption, Root } from "../../types/chatbotRoute";
import { plannerReply } from "../plannerReply";

const fare = (mode: string): FareOption => ({
    mode, route_number: 1, distance_km: 3, duration_minutes: 20, estimated_fare_inr: 20,
    origin: "A", destination: "B", fare_source: "estimated",
});
const fares = { origin: "A", destination: "B", ranked_by_cost: [fare("Bus")], ranked_by_speed: [fare("Bus")],
    cheapest: fare("Bus"), fastest: fare("Bus"), best_value: fare("Bus") };
const root = (buddy: Root["buddy"], f = fares): Root => ({
    query: "q", routes: { origin: "A", destination: "B", transit_options: [] }, fares: f, buddy,
});

describe("plannerReply", () => {
    it("returns the planner's question when it needs to know which place", () => {
        expect(plannerReply(root({ type: "clarify", answer: "Which 'Station' do you mean: A or B?" })))
            .toBe("Which 'Station' do you mean: A or B?");
    });

    it("returns a refusal or places answer", () => {
        expect(plannerReply(root({ type: "general", answer: "I can help with travel in Pune." })))
            .toBe("I can help with travel in Pune.");
    });

    it("explains when there are no routes at all", () => {
        const none = { ...fares, cheapest: fare("N/A"), fastest: fare("N/A"), best_value: fare("N/A") };
        expect(plannerReply(root({ type: "route" }, none))).toMatch(/couldn't find/);
    });

    it("returns null when there are routes to show", () => {
        expect(plannerReply(root({ type: "route" }))).toBeNull();
    });
});
