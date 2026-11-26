import { isAxiosError } from "axios";

/** The server's message for a failed request (field issue first), or a fallback. */
export function apiError(err: unknown, fallback: string): string {
    if (isAxiosError(err)) {
        const data = err.response?.data as { error?: string; issues?: { message: string }[] } | undefined;
        if (data) return data.issues?.[0]?.message ?? data.error ?? fallback;
        return "Network error. Check your connection and try again.";
    }
    return err instanceof Error && err.message ? err.message : fallback;
}

/** The HTTP status and server error text of a failed request, if it got a response. */
export function apiFailure(err: unknown): { status?: number; error?: string } {
    if (!isAxiosError(err)) return {};
    return { status: err.response?.status, error: (err.response?.data as { error?: string } | undefined)?.error };
}
