import type { Root } from "../types/chatbotRoute";

/**
 * When the trip planner did not return routes to pick from (it asked which place you meant, refused an
 * off-topic request, answered a places question, or found nothing), the text to show instead.
 * Null means "show the routes as usual".
 */
export function plannerReply(data: Root): string | null {
    if (data.buddy && data.buddy.type !== "route" && data.buddy.answer) return data.buddy.answer;
    if (!data.fares?.cheapest || data.fares.cheapest.mode === "N/A") {
        return "I couldn't find bus, metro or auto routes between those places. Try a nearby landmark or area.";
    }
    return null;
}
