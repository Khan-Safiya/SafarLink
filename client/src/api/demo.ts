import { SERVER_URL } from "../config";

/** Asks the server for a one-time Clerk sign-in ticket for a throwaway guest account. */
export async function requestGuestTicket(): Promise<string> {
    let res: Response;
    try {
        res = await fetch(`${SERVER_URL}/api/demo/guest`, { method: "POST" });
    } catch {
        // The hosted server sleeps when idle; the first request after that can fail or time out while it boots.
        throw new Error("The demo server is waking up. Try again in a minute.");
    }
    const body = (await res.json().catch(() => ({}))) as { ticket?: string; error?: string };
    if (!res.ok || !body.ticket) throw new Error(body.error ?? "Demo login failed");
    return body.ticket;
}
