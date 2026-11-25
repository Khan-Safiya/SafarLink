/**
 * SafarLink mark: two stops joined by one route line. Uses the accent token, so it follows the theme.
 * `inverse` draws it in paper on accent-coloured grounds (the landing page field).
 */
export default function Mark({ className = "size-7", inverse = false }: { className?: string; inverse?: boolean }) {
    const bg = inverse ? "var(--on-field, #fff)" : "var(--accent)";
    const fg = inverse ? "var(--field, var(--accent))" : "var(--on-accent)";
    return (
        <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
            <rect width="32" height="32" rx="8" fill={bg} />
            <path d="M9 22.5c0-3.6 2.9-5.2 7-5.2s7-1.6 7-5.2" stroke={fg} strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="9" cy="22.5" r="2.6" fill={fg} />
            <circle cx="23" cy="12.1" r="2.6" fill={fg} />
        </svg>
    );
}
