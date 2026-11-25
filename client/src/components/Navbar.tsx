import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { UserButton, useUser } from "@clerk/clerk-react";
import {
    Map, Route, CarTaxiFront, Users, MessageSquareText, IdCard, Menu, X, Moon, Sun, MapPin,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { useTheme } from "../context/ThemeContext";
import Mark from "./Mark";

interface NavbarProps {
    isWomenOnly: boolean;
    setIsWomenOnly: (value: boolean) => void;
    isDriverMode: boolean;
    setIsDriverMode: (value: boolean) => void;
}

const GROUPS = [
    {
        label: "Travel",
        items: [
            { to: "/dashboard", label: "Plan a trip", icon: Map },
            { to: "/ai-route", label: "Route assistant", icon: Route },
            { to: "/shared-auto", label: "Shared autos", icon: CarTaxiFront },
            { to: "/pooling", label: "Car pools", icon: Users },
        ],
    },
    {
        label: "Community",
        items: [{ to: "/feedback-wall", label: "Rider feedback", icon: MessageSquareText }],
    },
    {
        label: "Drive",
        items: [{ to: "/driver", label: "Driver mode", icon: IdCard }],
    },
];

const ALL_ITEMS = GROUPS.flatMap((g) => g.items);

function NavItems({ onNavigate, setIsDriverMode }: { onNavigate?: () => void; setIsDriverMode: (v: boolean) => void }) {
    return (
        <nav aria-label="Main" className="flex flex-col gap-6">
            {GROUPS.map((group) => (
                <div key={group.label}>
                    <p className="px-3 pb-1.5 text-[13px] text-muted">{group.label}</p>
                    <ul className="flex flex-col gap-0.5">
                        {group.items.map(({ to, label, icon: Icon }) => (
                            <li key={to}>
                                <NavLink
                                    to={to}
                                    onClick={() => {
                                        if (to === "/driver") setIsDriverMode(true);
                                        onNavigate?.();
                                    }}
                                    className={({ isActive }) =>
                                        `flex h-9 items-center gap-2.5 rounded-[var(--radius-sm)] px-3 text-[15px] transition-colors ${isActive
                                            ? "bg-control font-medium text-ink"
                                            : "text-muted hover:bg-panel hover:text-ink"
                                        }`
                                    }
                                >
                                    <Icon className="size-[18px] shrink-0" strokeWidth={1.75} aria-hidden="true" />
                                    {label}
                                </NavLink>
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
        </nav>
    );
}

function Preferences({ isWomenOnly, setIsWomenOnly, isDriverMode, setIsDriverMode }: NavbarProps) {
    const { theme, toggleTheme } = useTheme();
    const { user } = useUser();
    return (
        <div className="flex flex-col gap-1">
            <label className="flex h-10 cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-sm)] px-3 text-[15px] text-ink hover:bg-panel">
                <span>Women-only rides</span>
                <Switch checked={isWomenOnly} onCheckedChange={setIsWomenOnly} aria-label="Women-only rides" />
            </label>
            <label className="flex h-10 cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-sm)] px-3 text-[15px] text-ink hover:bg-panel">
                <span>Driver mode</span>
                <Switch checked={isDriverMode} onCheckedChange={setIsDriverMode} aria-label="Driver mode" />
            </label>
            <button
                type="button"
                onClick={toggleTheme}
                className="flex h-10 items-center gap-2.5 rounded-[var(--radius-sm)] px-3 text-left text-[15px] text-muted transition-colors hover:bg-panel hover:text-ink"
            >
                {theme === "dark" ? <Sun className="size-[18px]" strokeWidth={1.75} aria-hidden="true" /> : <Moon className="size-[18px]" strokeWidth={1.75} aria-hidden="true" />}
                {theme === "dark" ? "Light theme" : "Dark theme"}
            </button>
            <div className="mt-2 flex items-center gap-3 rounded-[var(--radius-sm)] px-3 py-2">
                <UserButton appearance={{ elements: { avatarBox: "w-8 h-8" } }} />
                <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-ink">{user?.fullName || user?.firstName || "Your account"}</p>
                    <p className="truncate text-[13px] text-muted">{user?.primaryEmailAddress?.emailAddress ?? "Signed in"}</p>
                </div>
            </div>
        </div>
    );
}

export default function Navbar({ isWomenOnly, setIsWomenOnly, isDriverMode, setIsDriverMode }: NavbarProps) {
    const [open, setOpen] = useState(false);
    const { pathname } = useLocation();
    const current = ALL_ITEMS.find((i) => pathname.startsWith(i.to))?.label ?? "SafarLink";

    useEffect(() => {
        document.body.style.overflow = open ? "hidden" : "";
        return () => { document.body.style.overflow = ""; };
    }, [open]);

    return (
        <>
            <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-[var(--radius-sm)] focus:bg-accent focus:px-4 focus:py-2 focus:text-on-accent">
                Skip to content
            </a>

            {/* Desktop sidebar (width reserved in index.css via .app-sidebar) */}
            <aside className="app-sidebar fixed inset-y-0 left-0 z-40 hidden w-[248px] flex-col justify-between overflow-y-auto bg-ground px-3 pb-4 pt-5 lg:flex">
                <div className="flex flex-col gap-7">
                    <div className="flex flex-col gap-3 px-3">
                        <NavLink to="/" className="flex items-center gap-2.5" aria-label="SafarLink home">
                            <Mark className="size-7" />
                            <span className="text-[17px] font-semibold tracking-tight text-ink">SafarLink</span>
                        </NavLink>
                        <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-panel px-2.5 py-1 text-[13px] text-muted">
                            <MapPin className="size-3.5" aria-hidden="true" /> Pune
                        </span>
                    </div>
                    <NavItems setIsDriverMode={setIsDriverMode} />
                </div>
                <Preferences isWomenOnly={isWomenOnly} setIsWomenOnly={setIsWomenOnly} isDriverMode={isDriverMode} setIsDriverMode={setIsDriverMode} />
            </aside>

            {/* Phone top bar */}
            <header className="sticky top-0 z-40 flex h-12 items-center justify-between bg-ground/95 px-4 lg:hidden" style={{ paddingTop: "env(safe-area-inset-top)" }}>
                <NavLink to="/" className="flex items-center gap-2" aria-label="SafarLink home">
                    <Mark className="size-6" />
                    <span className="text-[15px] font-semibold text-ink">{current}</span>
                </NavLink>
                <button
                    type="button"
                    onClick={() => setOpen(true)}
                    className="-mr-2 flex size-10 items-center justify-center rounded-[var(--radius-sm)] text-ink hover:bg-control"
                    aria-label="Open menu"
                    aria-expanded={open}
                >
                    <Menu className="size-5" aria-hidden="true" />
                </button>
            </header>

            {open && (
                <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto overscroll-contain bg-ground px-3 pb-6 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
                    <div className="flex h-12 items-center justify-between px-1">
                        <span className="flex items-center gap-2">
                            <Mark className="size-6" />
                            <span className="text-[15px] font-semibold text-ink">SafarLink</span>
                        </span>
                        <button
                            type="button"
                            onClick={() => setOpen(false)}
                            className="flex size-10 items-center justify-center rounded-[var(--radius-sm)] text-ink hover:bg-control"
                            aria-label="Close menu"
                        >
                            <X className="size-5" aria-hidden="true" />
                        </button>
                    </div>
                    <div className="mt-4 flex flex-1 flex-col justify-between gap-8">
                        <NavItems onNavigate={() => setOpen(false)} setIsDriverMode={setIsDriverMode} />
                        <Preferences isWomenOnly={isWomenOnly} setIsWomenOnly={setIsWomenOnly} isDriverMode={isDriverMode} setIsDriverMode={setIsDriverMode} />
                    </div>
                </div>
            )}
        </>
    );
}
