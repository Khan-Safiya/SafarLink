import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import VehiclePooling from "../VehiclePooling";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const checkout = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("../../api/axios", () => ({ default: api }));
vi.mock("../../lib/razorpay", () => ({ openRazorpayCheckout: checkout.open }));
vi.mock("@clerk/clerk-react", () => ({
    useUser: () => ({
        isLoaded: true, isSignedIn: true,
        user: { id: "user_1", fullName: "Ravi Kumar", firstName: "Ravi", primaryPhoneNumber: { phoneNumber: "+919123456789" } },
    }),
    useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "user_1", getToken: async () => "token" }),
}));
vi.mock("../../components/Navbar", () => ({ default: () => null }));

const RIDE = {
    _id: "ride_1", hostId: "host", hostName: "Asha", hostPhone: "9876543210", vehicleType: "Car",
    vehicleDetails: "Swift", from: "Kothrud", to: "Hinjewadi",
    departureTime: new Date(Date.now() + 3_600_000).toISOString(),
    totalSeats: 3, availableSeats: 3, farePerSeat: 120, paymentDetails: "asha@upi", riders: [], status: "active",
};
const HELD = { ride: RIDE, holdExpiresAt: "x", checkout: { keyId: "rzp_test_k", orderId: "order_1", amountPaise: 1200, currency: "INR" } };
const SIGNED = { razorpay_order_id: "order_1", razorpay_payment_id: "pay_1", razorpay_signature: "sig" };

const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
const networkError = () => new AxiosError("Network Error", AxiosError.ERR_NETWORK, config);
const httpError = (status: number, data: unknown) =>
    new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, undefined, {
        status, statusText: "", headers: {}, config, data,
    } as AxiosResponse);

const posts = (url: string) => api.post.mock.calls.filter(([u]) => u === url);

async function openBooking(user: ReturnType<typeof userEvent.setup>) {
    render(<MemoryRouter><VehiclePooling /></MemoryRouter>);
    await user.click(await screen.findByRole("button", { name: "Book seat from Kothrud to Hinjewadi" }));
    return screen.findByRole("button", { name: /Pay .* and book/ });
}

describe("VehiclePooling booking", () => {
    beforeEach(() => {
        api.get.mockReset().mockResolvedValue({ data: [RIDE] });
        api.post.mockReset();
        checkout.open.mockReset();
    });

    it("holds the seat, opens checkout for the server's order, verifies, and confirms", async () => {
        const user = userEvent.setup();
        api.post.mockImplementation(async (url: string) => {
            if (url === "/pool-rides/ride_1/book") return { data: HELD };
            if (url === "/payments/verify") return { data: { payment: { status: "paid", amountPaise: 1200 }, ride: RIDE } };
            throw new Error(`unexpected ${url}`);
        });
        checkout.open.mockResolvedValue(SIGNED);

        await user.click(await openBooking(user));

        expect(await screen.findByText(/Seat confirmed\. You paid ₹12\.00 \(test mode\)/)).toBeInTheDocument();
        expect(checkout.open).toHaveBeenCalledWith(expect.objectContaining({ keyId: "rzp_test_k", orderId: "order_1", amountPaise: 1200 }));
        expect(posts("/payments/verify")[0][1]).toEqual({ orderId: "order_1", paymentId: "pay_1", signature: "sig" });
    });

    it("releases the hold when the rider closes the payment window", async () => {
        const user = userEvent.setup();
        api.post.mockImplementation(async (url: string) => (url === "/pool-rides/ride_1/book" ? { data: HELD } : { data: {} }));
        checkout.open.mockResolvedValue("dismissed");

        await user.click(await openBooking(user));

        expect(await screen.findByText("Payment cancelled. Your seat was released.")).toBeInTheDocument();
        expect(posts("/pool-rides/ride_1/cancel")).toHaveLength(1);
        expect(posts("/payments/verify")).toHaveLength(0);
    });

    it("reassures the rider when the payment went through but confirming it here failed", async () => {
        const user = userEvent.setup();
        api.post.mockImplementation(async (url: string) => {
            if (url === "/pool-rides/ride_1/book") return { data: HELD };
            throw httpError(502, { error: "Internal Server Error" });
        });
        checkout.open.mockResolvedValue(SIGNED);

        await user.click(await openBooking(user));

        expect(await screen.findByText(/Payment received\. We're confirming your seat/)).toBeInTheDocument();
        // The dialog closes and the key is cleared: pressing Book again must not reopen checkout for a paid order.
        expect(screen.queryByRole("button", { name: /Pay .* and book/ })).not.toBeInTheDocument();
    });

    it("still shows the server's reason when the hold itself fails", async () => {
        const user = userEvent.setup();
        api.post.mockRejectedValue(httpError(409, { error: "No seats available" }));

        await user.click(await openBooking(user));

        expect(await screen.findByText("No seats available")).toBeInTheDocument();
        expect(checkout.open).not.toHaveBeenCalled();
    });

    it("retries a failed hold with the same Idempotency-Key", async () => {
        const user = userEvent.setup();
        let bookCalls = 0;
        api.post.mockImplementation(async (url: string) => {
            if (url === "/pool-rides/ride_1/book") {
                if (++bookCalls === 1) throw networkError();
                return { data: HELD };
            }
            return { data: { payment: { status: "paid", amountPaise: 1200 }, ride: RIDE } };
        });
        checkout.open.mockResolvedValue(SIGNED);

        const pay = await openBooking(user);
        await user.click(pay);
        expect(await screen.findByText("Network error. Check your connection and try again.")).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: /Pay .* and book/ }));
        await screen.findByText(/Seat confirmed/);

        const keys = posts("/pool-rides/ride_1/book").map(([, , opts]) => (opts as { headers: Record<string, string> }).headers["Idempotency-Key"]);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toBe(keys[1]);
    });

    it("explains a late payment that was refunded", async () => {
        const user = userEvent.setup();
        api.post.mockImplementation(async (url: string) =>
            url === "/pool-rides/ride_1/book" ? { data: HELD } : { data: { payment: { status: "refunded", amountPaise: 1200 }, ride: RIDE } });
        checkout.open.mockResolvedValue(SIGNED);

        await user.click(await openBooking(user));

        await waitFor(() => expect(screen.getByText(/hold ran out .* being refunded/)).toBeInTheDocument());
    });
});
