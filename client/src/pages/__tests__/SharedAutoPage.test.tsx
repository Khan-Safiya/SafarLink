import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SharedAutoPage from "../SharedAutoPage";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const socket = vi.hoisted(() => ({ emit: vi.fn(), on: vi.fn(), off: vi.fn() }));

vi.mock("../../api/axios", () => ({ default: api }));
vi.mock("../../context/SocketContext", () => ({ useSocket: () => ({ socket }) }));
vi.mock("@clerk/clerk-react", () => ({
    useUser: () => ({ isLoaded: true, isSignedIn: true, user: { id: "user_1", fullName: "Asha Rider", firstName: "Asha" } }),
    useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1", getToken: async () => "token" }),
}));
// The navbar pulls in theme context and Clerk's UserButton; it isn't under test here.
vi.mock("../../components/Navbar", () => ({ default: () => null }));

const AUTO = {
    _id: "auto_1",
    driverName: "Ravi",
    driverPhone: "+919876543210",
    vehicleNumber: "MH 12 AB 1234",
    rating: 4.8,
    from: "Bibwewadi",
    to: "Swargate",
    farePerSeat: 40,
    estimatedMinutes: 15,
    distanceKm: 4.2,
    totalSeats: 3,
    availableSeats: 3,
    passengers: [] as { userId: string; userName: string; bookedAt: string }[],
    status: "waiting",
    departsAt: null,
};
const BOOKED = {
    ...AUTO,
    availableSeats: 2,
    passengers: [{ userId: "user_1", userName: "Asha Rider", bookedAt: "2026-11-25T10:00:00.000Z" }],
};

const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
const networkError = () => new AxiosError("Network Error", AxiosError.ERR_NETWORK, config);
const httpError = (status: number, data: unknown) =>
    new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, undefined, {
        status, statusText: "", headers: {}, config, data,
    } as AxiosResponse);

/** Idempotency-Key header of every POST to the book endpoint, in call order. */
const bookingKeys = () =>
    api.post.mock.calls
        .filter(([url]) => url === "/shared-autos/auto_1/book")
        .map(([, , options]) => (options as { headers: Record<string, string> }).headers["Idempotency-Key"]);

const renderPage = async () => {
    render(<MemoryRouter><SharedAutoPage /></MemoryRouter>);
    return screen.findByRole("button", { name: "Book seat with Ravi" });
};

describe("SharedAutoPage", () => {
    beforeEach(() => {
        api.get.mockReset().mockResolvedValue({ data: [AUTO] });
        api.post.mockReset();
    });

    it("retries a failed booking with the same Idempotency-Key", async () => {
        const user = userEvent.setup();
        api.post.mockRejectedValueOnce(networkError()).mockResolvedValueOnce({ data: BOOKED });

        await user.click(await renderPage());
        expect(await screen.findByText("Network error. Try again.")).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Book seat with Ravi" }));
        expect(await screen.findByText(/Seat booked for/)).toBeInTheDocument();

        const keys = bookingKeys();
        expect(keys).toHaveLength(2);
        expect(keys[0]).toEqual(expect.any(String));
        expect(keys[0]).not.toBe("");
        expect(keys[1]).toBe(keys[0]);
    });

    it("uses a new Idempotency-Key for the next booking after one succeeds", async () => {
        const user = userEvent.setup();
        api.post.mockImplementation(async (url: string) => {
            if (url === "/shared-autos/auto_1/book") return { data: BOOKED };
            if (url === "/shared-autos/auto_1/cancel") return { data: AUTO };
            throw new Error(`unexpected POST ${url}`);
        });

        // Book, cancel, then book the same auto again.
        await user.click(await renderPage());
        await user.click(await screen.findByRole("button", { name: "Cancel booking" }));
        await user.click(await screen.findByRole("button", { name: "Cancel seat" }));
        await user.click(await screen.findByRole("button", { name: "Book seat with Ravi" }));
        await waitFor(() => expect(bookingKeys()).toHaveLength(2));

        const [first, second] = bookingKeys();
        expect(first).toEqual(expect.any(String));
        expect(second).toEqual(expect.any(String));
        expect(second).not.toBe(first);
    });

    it("tells the rider they already have a seat when the server says Already booked", async () => {
        const user = userEvent.setup();
        api.post.mockRejectedValueOnce(httpError(409, { error: "Already booked" }));

        await user.click(await renderPage());

        expect(await screen.findByText("You already have a seat in this auto.")).toBeInTheDocument();
        // The page refreshes the list to show the existing booking.
        await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    });

    it("has no Reset demo auto button", async () => {
        await renderPage();
        expect(screen.queryByRole("button", { name: /reset demo auto/i })).not.toBeInTheDocument();
        expect(screen.queryByText(/reset demo/i)).not.toBeInTheDocument();
    });
});
