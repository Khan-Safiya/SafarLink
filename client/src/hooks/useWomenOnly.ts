import { useCallback, useEffect, useState } from "react";

/**
 * App-wide boolean preferences, persisted on this device and synced across pages and tabs.
 * They also drive the colour "vibe" of the whole app (see VibeSync + index.css).
 */
const EVENT = "safarlink:prefs";

function read(key: string): boolean {
    try { return localStorage.getItem(key) === "1"; } catch { return false; }
}

function usePreference(key: string): [boolean, (value: boolean) => void] {
    const [value, setValue] = useState<boolean>(() => read(key));

    useEffect(() => {
        const sync = () => setValue(read(key));
        window.addEventListener(EVENT, sync);
        window.addEventListener("storage", sync);
        return () => {
            window.removeEventListener(EVENT, sync);
            window.removeEventListener("storage", sync);
        };
    }, [key]);

    const set = useCallback((next: boolean) => {
        try { localStorage.setItem(key, next ? "1" : "0"); } catch { /* storage blocked: keep in memory */ }
        setValue(next);
        window.dispatchEvent(new Event(EVENT));
    }, [key]);

    return [value, set];
}

/** Women-only rides: turns the app pink. */
export const useWomenOnly = () => usePreference("safarlink.womenOnly");

/** Driver mode: turns the app yellow. Takes precedence over women mode for the colour. */
export const useDriverMode = () => usePreference("safarlink.driverMode");

/** Keeps html[data-vibe] in sync with the preferences. Render once near the app root. */
export function VibeSync() {
    const [women] = useWomenOnly();
    const [driver] = useDriverMode();
    useEffect(() => {
        const root = document.documentElement;
        const preview = new URLSearchParams(window.location.search).get("vibe");
        const vibe = driver ? "driver" : women ? "women" : preview === "women" || preview === "driver" ? preview : null;
        if (vibe) root.setAttribute("data-vibe", vibe);
        else root.removeAttribute("data-vibe");
    }, [women, driver]);
    return null;
}
