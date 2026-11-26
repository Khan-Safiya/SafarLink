import { render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { AxiosError, AxiosHeaders, type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DriverAutoPanel from "../DriverAutoPanel";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const socket = vi.hoisted(() => ({ emit: vi.fn(), on: vi.fn(), off: vi.fn() }));

vi.mock("../../api/axios", () => ({ default: api }));
vi.mock("../../context/SocketContext", () => ({ useSocket: () => ({ socket }) }));
vi.mock("@clerk/clerk-react", () => ({
    useUser: () => ({ isLoaded: true, isSignedIn: true, user: { id: "driver_1", fullName: "Ravi Kumar", firstName: "Ravi" } }),
    useAuth: () => ({ isLoaded: true, isSignedIn: true, userId: "driver_1", getToken: async () => "token" }),
}));

const AUTO = {
    _id: "auto_9",
    from: "Bibwewadi",
    to: "Swargate",
    farePerSeat: 40,
    totalSeats: 4,
    availableSeats: 4,
    passengers: [],
    status: "waiting",
};

const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
const httpError = (status: number, data: unknown) =>
    new AxiosError(`Request failed with status code ${status}`, AxiosError.ERR_BAD_REQUEST, config, undefined, {
        status, statusText: "", headers: {}, config, data,
    } as AxiosResponse);

const fillForm = async (user: UserEvent) => {
    await user.type(screen.getByLabelText("From"), "Bibwewadi");
    await user.type(screen.getByLabelText("To"), "Swargate");
    await user.type(screen.getByLabelText("Vehicle number"), "MH 12 AB 1234");
    await user.type(screen.getByLabelText("Your mobile number"), "98765 43210");
    await user.type(screen.getByLabelText("Fare per seat (₹)"), "40");
    await user.clear(screen.getByLabelText("Seats"));
    await user.type(screen.getByLabelText("Seats"), "4");
    await user.type(screen.getByLabelText("Distance (km)"), "4.5");
    await user.type(screen.getByLabelText("Trip time (minutes)"), "15");
};

describe("DriverAutoPanel", () => {
    beforeEach(() => {
        api.get.mockReset();
        api.post.mockReset();
    });

    it("shows the start form when the driver has no auto", async () => {
        api.get.mockResolvedValue({ data: null });
        render(<DriverAutoPanel />);

        expect(await screen.findByRole("button", { name: "Start filling seats" })).toBeInTheDocument();
        expect(api.get).toHaveBeenCalledWith("/shared-autos/mine");
        expect(screen.queryByRole("button", { name: "Depart now" })).not.toBeInTheDocument();
    });

    it("posts the form as numbers and then shows the auto", async () => {
        const user = userEvent.setup();
        api.get.mockResolvedValue({ data: null });
        api.post.mockResolvedValue({ data: AUTO });
        render(<DriverAutoPanel />);
        await screen.findByRole("button", { name: "Start filling seats" });

        await fillForm(user);
        await user.click(screen.getByRole("button", { name: "Start filling seats" }));

        expect(await screen.findByText("Bibwewadi to Swargate")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Depart now" })).toBeInTheDocument();
        expect(api.post).toHaveBeenCalledTimes(1);
        const [url, body] = api.post.mock.calls[0];
        expect(url).toBe("/shared-autos");
        expect(body).toEqual({
            driverName: "Ravi Kumar",
            driverPhone: "+919876543210",
            vehicleNumber: "MH 12 AB 1234",
            from: "Bibwewadi",
            to: "Swargate",
            farePerSeat: 40,
            totalSeats: 4,
            distanceKm: 4.5,
            estimatedMinutes: 15,
        });
    });

    it("departs the auto and goes back to the form", async () => {
        const user = userEvent.setup();
        api.get.mockResolvedValue({ data: AUTO });
        api.post.mockResolvedValue({ data: { ...AUTO, status: "departed" } });
        render(<DriverAutoPanel />);

        await user.click(await screen.findByRole("button", { name: "Depart now" }));

        expect(await screen.findByRole("button", { name: "Start filling seats" })).toBeInTheDocument();
        expect(api.post).toHaveBeenCalledWith("/shared-autos/auto_9/depart");
        expect(screen.queryByText("Bibwewadi to Swargate")).not.toBeInTheDocument();
    });

    it("shows the server's error message when the request fails", async () => {
        const user = userEvent.setup();
        api.get.mockResolvedValue({ data: null });
        api.post.mockRejectedValue(httpError(409, { error: "You already have an active auto" }));
        render(<DriverAutoPanel />);
        await screen.findByRole("button", { name: "Start filling seats" });

        await fillForm(user);
        await user.click(screen.getByRole("button", { name: "Start filling seats" }));

        expect(await screen.findByRole("alert")).toHaveTextContent("You already have an active auto");
        await waitFor(() => expect(screen.getByRole("button", { name: "Start filling seats" })).toBeEnabled());
    });
});
