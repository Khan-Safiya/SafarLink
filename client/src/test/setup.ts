import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom may not provide crypto.randomUUID; the booking flow uses it for Idempotency-Key.
if (typeof globalThis.crypto?.randomUUID !== "function") {
    let n = 0;
    const randomUUID = () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`;
    if (globalThis.crypto) Object.defineProperty(globalThis.crypto, "randomUUID", { value: randomUUID, configurable: true });
    else Object.defineProperty(globalThis, "crypto", { value: { randomUUID }, configurable: true });
}

// framer-motion and responsive components query media features; jsdom has no matchMedia.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: (query: string): MediaQueryList => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: () => {},
            removeListener: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: () => false,
        }),
    });
}

afterEach(() => {
    cleanup();
    try { localStorage.clear(); } catch { /* storage blocked */ }
});
