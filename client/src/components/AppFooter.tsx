import { Link } from "react-router-dom";
import Mark from "./Mark";

const GROUPS = [
    {
        title: "Travel",
        links: [
            { to: "/dashboard", label: "Plan a trip" },
            { to: "/ai-route", label: "Route assistant" },
            { to: "/shared-auto", label: "Shared autos" },
            { to: "/pooling", label: "Car pools" },
        ],
    },
    {
        title: "Community",
        links: [
            { to: "/feedback-wall", label: "Rider feedback" },
            { to: "/driver", label: "Drive with SafarLink" },
        ],
    },
    {
        title: "Company",
        links: [
            { to: "/", label: "About SafarLink" },
            { to: "/#faq", label: "Help & FAQ" },
        ],
    },
];

/** Footer shown at the bottom of every app screen and the auth pages. */
export default function AppFooter() {
    return (
        <footer className="mt-20 border-t border-line" aria-label="Site footer">
            <div className="mx-auto grid grid-cols-1 max-w-[1280px] gap-10 px-4 py-12 sm:px-8 md:grid-cols-[1.4fr_repeat(3,1fr)]">
                <div className="flex flex-col gap-3">
                    <Link to="/" className="flex items-center gap-2.5" aria-label="SafarLink home">
                        <Mark className="size-8" />
                        <span className="text-lg font-bold tracking-tight text-ink">SafarLink</span>
                    </Link>
                    <p className="max-w-xs text-[14px] leading-relaxed text-muted">
                        Door-to-door trips across Pune Metro, PMPML buses, shared autos and car pools, planned and booked in one place.
                    </p>
                </div>
                {GROUPS.map((g) => (
                    <nav key={g.title} aria-label={g.title}>
                        <p className="text-[13px] font-semibold text-ink">{g.title}</p>
                        <ul className="mt-3 flex flex-col gap-2 text-[14px]">
                            {g.links.map((l) => (
                                <li key={l.to + l.label}>
                                    <Link to={l.to} className="text-muted transition-colors hover:text-accent">{l.label}</Link>
                                </li>
                            ))}
                        </ul>
                    </nav>
                ))}
            </div>
            <div className="mx-auto flex max-w-[1280px] flex-col gap-2 px-4 pb-8 text-[13px] text-muted sm:flex-row sm:justify-between sm:px-8">
                <span>© {new Date().getFullYear()} SafarLink. Made in Pune.</span>
                <span>Emergency? Call 112.</span>
            </div>
        </footer>
    );
}
