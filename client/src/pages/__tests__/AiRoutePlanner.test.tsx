import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AiRoutePlanner from "../AiRoutePlanner";

const stream = vi.hoisted(() => ({ streamPlan: vi.fn() }));
vi.mock("../../api/planStream", () => stream);
vi.mock("../../components/Navbar", () => ({ default: () => null }));
vi.mock("../../hooks/useWeather", () => ({ useWeather: () => ({ weather: { is_raining: false } }) }));

const fare = (mode: string, inr: number, mins: number) => ({
    mode, route_number: 1, distance_km: 4, duration_minutes: mins, estimated_fare_inr: inr,
    origin: "Shivajinagar", destination: "Swargate", fare_source: "estimated",
});
const LEGACY = {
    query: "q",
    routes: {
        origin: "Shivajinagar", destination: "Swargate",
        transit_options: [{
            mode: "Bus", available: true,
            routes: [{ route_number: 1, total_distance: "4.2 km", total_duration: "25 mins", origin: "Shivajinagar",
                destination: "Swargate", steps: [] }],
        }],
    },
    fares: { origin: "Shivajinagar", destination: "Swargate", ranked_by_cost: [fare("Bus", 10, 25)],
        ranked_by_speed: [fare("Bus", 10, 25)], cheapest: fare("Bus", 10, 25), fastest: fare("Bus", 10, 25),
        best_value: fare("Bus", 10, 25) },
    buddy: { type: "route" },
};

async function ask(text: string) {
    const user = userEvent.setup();
    render(<MemoryRouter><AiRoutePlanner /></MemoryRouter>);
    await user.type(screen.getByLabelText("Where are you going?"), text);
    await user.click(screen.getByRole("button", { name: "Find routes" }));
}

describe("AiRoutePlanner", () => {
    beforeEach(() => { stream.streamPlan.mockReset(); });

    it("shows each planning step as it finishes, then the recommendation", async () => {
        let finish!: (v: unknown) => void;
        stream.streamPlan.mockImplementation((_q: string, opts: { onProgress: (p: unknown) => void }) => {
            opts.onProgress({ node: "parse", label: "Understanding your trip", ms: 10 });
            opts.onProgress({ node: "fetch_candidates", label: "Fetching routes", ms: 300 });
            return new Promise((resolve) => { finish = resolve; });
        });
        await ask("Shivajinagar to Swargate");
        // While the plan is still running, the finished steps are listed.
        expect(await screen.findByText("Understanding your trip")).toBeInTheDocument();
        expect(screen.getByText("Fetching routes")).toBeInTheDocument();

        finish({ status: "ok", query: "q", options: [], modes_unavailable: [], trace: [],
            explanation: "Take the bus: about 25 min for ₹10.", explanation_source: "llm", legacy: LEGACY });
        expect(await screen.findByText("Take the bus: about 25 min for ₹10.")).toBeInTheDocument();
        expect(screen.queryByText("Fetching routes")).not.toBeInTheDocument();
    });

    it("asks the planner's question instead of showing routes", async () => {
        stream.streamPlan.mockResolvedValue({
            status: "clarify", query: "q", options: [], modes_unavailable: [], trace: [],
            clarify: "Which 'Station' do you mean: A or B?",
            legacy: { ...LEGACY, routes: { ...LEGACY.routes, transit_options: [] },
                buddy: { type: "clarify", answer: "Which 'Station' do you mean: A or B?" } },
        });
        await ask("Station to Swargate");
        expect(await screen.findByText("Which 'Station' do you mean: A or B?")).toBeInTheDocument();
        expect(screen.queryByText("Take the bus: about 25 min for ₹10.")).not.toBeInTheDocument();
    });

    it("shows the planner's error message", async () => {
        stream.streamPlan.mockImplementation(() => Promise.reject(new Error("Upstream service error: RateLimitError")));
        await ask("Shivajinagar to Swargate");
        expect(await screen.findByRole("alert")).toHaveTextContent("couldn't plan");
    });
});

describe("AiRoutePlanner cleanup", () => {
    it("stops the running plan when you leave the page", async () => {
        let signal: AbortSignal | undefined;
        stream.streamPlan.mockImplementation((_q: string, opts: { signal: AbortSignal }) => {
            signal = opts.signal;
            return new Promise(() => {});
        });
        const user = userEvent.setup();
        const view = render(<MemoryRouter><AiRoutePlanner /></MemoryRouter>);
        await user.type(screen.getByLabelText("Where are you going?"), "Kothrud to Baner");
        await user.click(screen.getByRole("button", { name: "Find routes" }));
        expect(signal?.aborted).toBe(false);
        view.unmount();
        expect(signal?.aborted).toBe(true);
    });
});
