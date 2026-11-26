import { CHATBOT_URL } from "../config";
import type { components } from "../types/generated/chatbot";
import { chatbotToken } from "./chatbotApi";

export type PlanResponse = components["schemas"]["PlanResponse"];
export type PlanProgress = { node: string; label: string; ms: number };

type Options = {
    onProgress?: (p: PlanProgress) => void;
    signal?: AbortSignal;
    /** Injected in tests. */
    fetchImpl?: typeof fetch;
    token?: () => Promise<string | null>;
};

/**
 * Runs the trip planner over Server-Sent Events: calls `onProgress` as each step finishes and resolves with
 * the final PlanResponse (which also carries `legacy`, the /agent body). Rejects with the server's detail on
 * an `error` event, on a non-2xx status, or if the stream ends without a result.
 */
export async function streamPlan(query: string, opts: Options = {}): Promise<PlanResponse> {
    const doFetch = opts.fetchImpl ?? fetch;
    const token = await (opts.token ?? chatbotToken)();
    const res = await doFetch(`${CHATBOT_URL}/v2/plan/stream`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ query }),
        signal: opts.signal,
    });
    if (!res.ok || !res.body) throw new Error(`Route planner request failed (${res.status})`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    /** Handles one SSE block; returns the result when it was the final one. */
    const handle = (block: string): PlanResponse | undefined => {
        let event = "";
        const data: string[] = [];
        for (const line of block.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (!event || data.length === 0) return undefined;
        const payload = JSON.parse(data.join("\n"));
        if (event === "progress") opts.onProgress?.(payload as PlanProgress);
        else if (event === "result") return payload as PlanResponse;
        else if (event === "error") throw new Error(payload.detail ?? "The route planner failed");
        return undefined;
    };

    try {
        for (;;) {
            const { done, value } = await reader.read();
            // Normalise CRLF (some proxies rewrite line endings) so blocks always end in a blank line.
            buffer = (buffer + (done ? decoder.decode() : decoder.decode(value, { stream: true }))).replace(/\r\n?/g, "\n");
            let end: number;
            while ((end = buffer.indexOf("\n\n")) !== -1) {
                const result = handle(buffer.slice(0, end));
                buffer = buffer.slice(end + 2);
                if (result) return result;
            }
            if (done) {
                const result = buffer.trim() ? handle(buffer) : undefined; // a last event without a blank line
                if (result) return result;
                break;
            }
        }
    } finally {
        reader.releaseLock();
    }
    throw new Error("The route planner stream ended without a result");
}
