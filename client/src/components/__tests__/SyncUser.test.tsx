import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SyncUser } from "../SyncUser";

const state = vi.hoisted(() => ({
    user: null as null | Record<string, unknown>,
    post: vi.fn(),
    setup: vi.fn(),
}));
vi.mock("@clerk/clerk-react", () => ({
    useUser: () => ({ user: state.user, isLoaded: true }),
    useAuth: () => ({ getToken: vi.fn() }),
}));
vi.mock("../../api/axios", () => ({ default: { post: state.post }, setupInterceptors: state.setup }));
vi.mock("../../api/chatbotApi", () => ({ setupChatbotInterceptors: vi.fn() }));

describe("SyncUser", () => {
    beforeEach(() => vi.clearAllMocks());

    it("syncs a normal user's profile", async () => {
        state.user = { publicMetadata: {}, primaryEmailAddress: { emailAddress: "a@b.in" }, fullName: "A" };
        render(<SyncUser />);
        await waitFor(() => expect(state.post).toHaveBeenCalledWith("/users/sync", { email: "a@b.in", name: "A" }));
    });

    it("does not sync a guest, who has no email address", async () => {
        state.user = { publicMetadata: { guest: true }, primaryEmailAddress: null, fullName: "Guest" };
        render(<SyncUser />);
        await waitFor(() => expect(state.setup).toHaveBeenCalled());
        expect(state.post).not.toHaveBeenCalled();
    });
});
