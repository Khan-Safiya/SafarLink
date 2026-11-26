import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DemoLoginButton from "../DemoLoginButton";

const clerk = vi.hoisted(() => ({ create: vi.fn(), setActive: vi.fn() }));
const nav = vi.hoisted(() => ({ navigate: vi.fn() }));
const cfg = vi.hoisted(() => ({ demo: true }));

vi.mock("@clerk/clerk-react", () => ({
    useSignIn: () => ({ isLoaded: true, signIn: { create: clerk.create }, setActive: clerk.setActive }),
}));
vi.mock("react-router-dom", () => ({ useNavigate: () => nav.navigate }));
vi.mock("../../config", () => ({
    SERVER_URL: "http://server.test",
    get DEMO_MODE() { return cfg.demo; },
}));

const reply = (status: number, body: unknown) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

describe("DemoLoginButton", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        cfg.demo = true;
    });

    it("renders nothing when demo mode is off", () => {
        cfg.demo = false;
        const { container } = render(<DemoLoginButton />);
        expect(container).toBeEmptyDOMElement();
    });

    it("signs in with a ticket and goes to the dashboard", async () => {
        const fetchMock = vi.fn().mockResolvedValue(reply(201, { ticket: "t1" }));
        vi.stubGlobal("fetch", fetchMock);
        clerk.create.mockResolvedValue({ status: "complete", createdSessionId: "sess_1" });
        render(<DemoLoginButton />);
        await userEvent.click(screen.getByRole("button", { name: "Try the demo" }));
        await waitFor(() => expect(nav.navigate).toHaveBeenCalledWith("/dashboard"));
        expect(fetchMock.mock.calls[0][0]).toBe("http://server.test/api/demo/guest");
        expect(clerk.create).toHaveBeenCalledWith({ strategy: "ticket", ticket: "t1" });
        expect(clerk.setActive).toHaveBeenCalledWith({ session: "sess_1" });
    });

    it("shows the server error on failure", async () => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(503, { error: "Demo login is unavailable right now" })));
        render(<DemoLoginButton />);
        await userEvent.click(screen.getByRole("button", { name: "Try the demo" }));
        expect(await screen.findByText("Demo login is unavailable right now")).toBeInTheDocument();
        expect(nav.navigate).not.toHaveBeenCalled();
        expect(clerk.create).not.toHaveBeenCalled();
    });

    it("explains a network failure as the server waking up", async () => {
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
        render(<DemoLoginButton />);
        await userEvent.click(screen.getByRole("button", { name: "Try the demo" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("The demo server is waking up. Try again in a minute.");
    });

    it("treats an incomplete sign-in as an error", async () => {
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(reply(201, { ticket: "t1" })));
        clerk.create.mockResolvedValue({ status: "needs_first_factor", createdSessionId: null });
        render(<DemoLoginButton />);
        await userEvent.click(screen.getByRole("button", { name: "Try the demo" }));
        expect(await screen.findByRole("alert")).toBeInTheDocument();
        expect(clerk.setActive).not.toHaveBeenCalled();
    });
});
