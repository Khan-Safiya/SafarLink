import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import AppAssistantChat from "../AppAssistantChat";

const chatbot = vi.hoisted(() => ({
    fetchAppAssistant: vi.fn(),
    fetchChatbotRoute: vi.fn(),
    bookJourney: vi.fn(),
}));
vi.mock("../../api/chatbotApi", () => chatbot);

beforeAll(() => {
    // jsdom has no scrollIntoView; the chat scrolls to the newest message.
    Element.prototype.scrollIntoView = vi.fn();
});

beforeEach(() => vi.clearAllMocks());

async function ask(question: string) {
    const user = userEvent.setup();
    render(<AppAssistantChat />);
    await user.click(screen.getByRole("button", { name: "Open SafarLink help" }));
    await user.type(screen.getByLabelText("Message"), question);
    await user.click(screen.getByRole("button", { name: "Send message" }));
}

describe("AppAssistantChat sources", () => {
    it("lists the cited sources under the answer", async () => {
        chatbot.fetchAppAssistant.mockResolvedValue({
            answer: "Cancel from Car pools before the ride leaves [1].",
            topic_allowed: true,
            sources: [
                { n: 1, title: "FAQ", path: "chatbot/assistant/faq.md", heading: "Cancelling a pool seat and refunds" },
                { n: 3, title: "Architecture", path: "docs/ARCHITECTURE.md", heading: "Architecture" },
            ],
        });

        await ask("How do I cancel a pool seat?");

        expect(await screen.findByText(/Cancel from Car pools before the ride leaves/)).toBeInTheDocument();
        const list = screen.getByRole("list", { name: "Sources" });
        const items = within(list).getAllByRole("listitem");
        expect(items.map(li => li.textContent)).toEqual([
            "1. Cancelling a pool seat and refunds (FAQ)",
            "3. Architecture",
        ]);
        expect(chatbot.fetchAppAssistant).toHaveBeenCalledWith("How do I cancel a pool seat?");
    });

    it("shows no sources block when the answer has none", async () => {
        chatbot.fetchAppAssistant.mockResolvedValue({
            answer: "I'm SafarLink's help assistant, so I can only answer questions about the app.",
            topic_allowed: false,
        });

        await ask("Write me a poem");

        expect(await screen.findByText("Can't help with that here")).toBeInTheDocument();
        expect(screen.queryByRole("list", { name: "Sources" })).not.toBeInTheDocument();
    });
});
