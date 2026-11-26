import { describe, expect, it, vi } from "vitest";
import { streamPlan } from "../planStream";

/** A fetch whose body arrives in the given chunks (split anywhere, like a real network). */
function fakeFetch(chunks: string[], status = 200) {
    return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
                if (init?.signal?.aborted) { controller.error(new DOMException("Aborted", "AbortError")); return; }
                const next = chunks.shift();
                if (next === undefined) controller.close();
                else controller.enqueue(new TextEncoder().encode(next));
            },
        });
        return new Response(body, { status, headers: { "Content-Type": "text/event-stream" } });
    });
}

const RESULT = { status: "ok", query: "q", options: [], modes_unavailable: [], trace: [], legacy: null };

describe("streamPlan", () => {
    it("reports progress and resolves with the result, even when events are split across chunks", async () => {
        const sse = 'event: progress\ndata: {"node":"parse","label":"Understanding your trip","ms":12}\n\n'
            + 'event: progress\ndata: {"node":"rank","label":"Comparing options","ms":1}\n\n'
            + `event: result\ndata: ${JSON.stringify(RESULT)}\n\n`;
        const chunks = [sse.slice(0, 17), sse.slice(17, 70), sse.slice(70)];
        const progress: string[] = [];
        const result = await streamPlan("q", { onProgress: (p) => progress.push(p.label), fetchImpl: fakeFetch(chunks), token: async () => "t" });
        expect(progress).toEqual(["Understanding your trip", "Comparing options"]);
        expect(result.status).toBe("ok");
    });

    it("sends the query and the bearer token", async () => {
        const f = fakeFetch([`event: result\ndata: ${JSON.stringify(RESULT)}\n\n`]);
        await streamPlan("Kothrud to Baner", { fetchImpl: f, token: async () => "tok" });
        const [url, init] = f.mock.calls[0];
        expect(url).toMatch(/\/v2\/plan\/stream$/);
        expect(JSON.parse(init!.body as string)).toEqual({ query: "Kothrud to Baner" });
        expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    });

    it("rejects with the server's detail on an error event", async () => {
        const f = fakeFetch(['event: error\ndata: {"detail":"Upstream service error: RateLimitError"}\n\n']);
        await expect(streamPlan("q", { fetchImpl: f, token: async () => null })).rejects.toThrow("RateLimitError");
    });

    it("rejects on an HTTP error status", async () => {
        await expect(streamPlan("q", { fetchImpl: fakeFetch([], 401), token: async () => null })).rejects.toThrow(/401/);
    });

    it("rejects when the stream ends without a result", async () => {
        const f = fakeFetch(['event: progress\ndata: {"node":"parse","label":"x","ms":1}\n\n']);
        await expect(streamPlan("q", { fetchImpl: f, token: async () => null })).rejects.toThrow(/ended/);
    });

    it("stops when aborted", async () => {
        const controller = new AbortController();
        controller.abort();
        const f = fakeFetch(['event: progress\ndata: {"node":"parse","label":"x","ms":1}\n\n']);
        await expect(streamPlan("q", { fetchImpl: f, token: async () => null, signal: controller.signal }))
            .rejects.toThrow(/Abort/);
    });
});

describe("streamPlan parsing edge cases", () => {
    it("understands CRLF line endings (some proxies normalise them)", async () => {
        const sse = `event: progress\r\ndata: {"node":"parse","label":"Understanding your trip","ms":1}\r\n\r\n`
            + `event: result\r\ndata: ${JSON.stringify(RESULT)}\r\n\r\n`;
        const progress: string[] = [];
        const result = await streamPlan("q", { onProgress: (p) => progress.push(p.label), fetchImpl: fakeFetch([sse]), token: async () => null });
        expect(progress).toEqual(["Understanding your trip"]);
        expect(result.status).toBe("ok");
    });

    it("joins multi-line data fields", async () => {
        const json = JSON.stringify(RESULT, null, 1).split("\n");
        const sse = `event: result\n${json.map((l) => `data: ${l}`).join("\n")}\n\n`;
        expect((await streamPlan("q", { fetchImpl: fakeFetch([sse]), token: async () => null })).status).toBe("ok");
    });

    it("reads a final event that has no trailing blank line", async () => {
        const sse = `event: result\ndata: ${JSON.stringify(RESULT)}`;
        expect((await streamPlan("q", { fetchImpl: fakeFetch([sse]), token: async () => null })).status).toBe("ok");
    });
});
