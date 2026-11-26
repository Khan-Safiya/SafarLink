import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import GuestBanner from "../GuestBanner";

const clerk = vi.hoisted(() => ({ user: null as null | { publicMetadata: Record<string, unknown> } }));
vi.mock("@clerk/clerk-react", () => ({ useUser: () => ({ user: clerk.user }) }));

describe("GuestBanner", () => {
    it("tells a guest what is deleted and when", () => {
        clerk.user = { publicMetadata: { guest: true } };
        render(<GuestBanner />);
        expect(screen.getByRole("status")).toHaveTextContent(/deleted after 24 hours/);
    });

    it("renders nothing for a normal user", () => {
        clerk.user = { publicMetadata: {} };
        const { container } = render(<GuestBanner />);
        expect(container).toBeEmptyDOMElement();
    });
});
