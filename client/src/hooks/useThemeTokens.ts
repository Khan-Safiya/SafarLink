import { useEffect, useState } from "react";

const NAMES = ["ground", "panel", "raised", "control", "border", "ink", "muted", "accent", "on-accent", "danger", "ok"] as const;
export type Tokens = Record<(typeof NAMES)[number], string>;

function readTokens(): Tokens {
    const cs = getComputedStyle(document.documentElement);
    return Object.fromEntries(NAMES.map((n) => [n, cs.getPropertyValue(`--${n}`).trim()])) as Tokens;
}

/** Current resolved colour tokens; updates when the theme (class) or vibe (data-vibe) changes. */
export function useThemeTokens(): Tokens {
    const [tokens, setTokens] = useState<Tokens>(readTokens);
    useEffect(() => {
        const obs = new MutationObserver(() => setTokens(readTokens()));
        obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-vibe"] });
        return () => obs.disconnect();
    }, []);
    return tokens;
}

/** Clerk appearance built from the live tokens, so Clerk UI matches theme + vibe. */
export function useClerkAppearance() {
    const t = useThemeTokens();
    return {
        variables: {
            colorPrimary: t.accent,
            colorTextOnPrimaryBackground: t["on-accent"],
            colorBackground: t.raised,
            colorInputBackground: t.ground,
            colorInputText: t.ink,
            colorText: t.ink,
            colorTextSecondary: t.muted,
            colorNeutral: t.ink,
            colorDanger: t.danger,
            colorSuccess: t.ok,
            fontFamily: '"Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif',
            borderRadius: "10px",
        },
        elements: {
            card: { boxShadow: "none", border: `1px solid ${t.border}` },
            footer: { background: t.panel },
        },
    };
}
