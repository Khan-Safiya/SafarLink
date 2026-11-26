import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { SignIn, SignUp } from "@clerk/clerk-react";
import { CheckCircle2 } from "lucide-react";
import Mark from "../components/Mark";
import ThemeToggle from "../components/ThemeToggle";
import RouteAnimation from "../components/RouteAnimation";
import AppFooter from "../components/AppFooter";
import DemoLoginButton from "../components/DemoLoginButton";
import { useClerkAppearance } from "../hooks/useThemeTokens";

const POINTS = [
    "Metro, bus and auto in one plan, door to door",
    "Compare fares before you leave",
    "Book a seat in a shared auto or car pool",
    "Women-only rides and one-tap SOS",
];

export default function AuthPage({ mode }: { mode: "sign-in" | "sign-up" }) {
    const appearance = useClerkAppearance();
    const isSignIn = mode === "sign-in";

    return (
        <div className="flex min-h-screen flex-col bg-ground text-ink">
            <header className="mx-auto flex h-16 w-full max-w-[1280px] items-center justify-between px-4 sm:px-8">
                <Link to="/" className="flex items-center gap-2.5" aria-label="SafarLink home">
                    <Mark className="size-8" />
                    <span className="text-lg font-bold tracking-tight">SafarLink</span>
                </Link>
                <div className="flex items-center gap-2">
                    <ThemeToggle />
                    <Link
                        to={isSignIn ? "/sign-up" : "/sign-in"}
                        className="rounded-[var(--radius-sm)] px-3 py-2 text-[14px] font-semibold text-ink transition-colors hover:bg-control"
                    >
                        {isSignIn ? "Create account" : "Sign in"}
                    </Link>
                </div>
            </header>

            <main id="main" className="mx-auto grid grid-cols-1 w-full max-w-[1280px] flex-1 items-center gap-10 px-4 py-8 sm:px-8 lg:grid-cols-2 lg:gap-16 lg:py-14">
                {/* Brand panel */}
                <motion.section
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: [0.2, 0.7, 0.2, 1] }}
                    className="relative hidden overflow-hidden rounded-[24px] border border-line bg-panel p-8 lg:block"
                    aria-label="About SafarLink"
                >
                    <h1 className="max-w-[16ch] text-[40px] font-extrabold leading-[1.05] tracking-[-0.03em]">
                        {isSignIn ? "Welcome back. Where to today?" : "Your whole commute, in one app."}
                    </h1>
                    <ul className="mt-6 flex flex-col gap-3">
                        {POINTS.map((p, i) => (
                            <motion.li
                                key={p}
                                initial={{ opacity: 0, x: -10 }}
                                animate={{ opacity: 1, x: 0 }}
                                transition={{ delay: 0.25 + i * 0.08, duration: 0.4 }}
                                className="flex items-center gap-2.5 text-[15px]"
                            >
                                <CheckCircle2 className="size-5 shrink-0 text-accent" strokeWidth={2} aria-hidden="true" />
                                {p}
                            </motion.li>
                        ))}
                    </ul>
                    <div className="mt-8 rounded-[18px] border border-line bg-ground p-2">
                        <RouteAnimation className="h-auto w-full" />
                    </div>
                </motion.section>

                {/* Form */}
                <section className="flex flex-col items-center" aria-label={isSignIn ? "Sign in" : "Create account"}>
                    <div className="mb-6 w-full max-w-[400px] text-center lg:hidden">
                        <h1 className="text-[30px] font-extrabold tracking-[-0.02em]">{isSignIn ? "Welcome back" : "Create your account"}</h1>
                        <p className="mt-1 text-[15px] text-muted">Plan, book and track trips across Pune.</p>
                    </div>
                    {isSignIn ? (
                        <SignIn routing="path" path="/sign-in" signUpUrl="/sign-up" fallbackRedirectUrl="/dashboard" appearance={appearance} />
                    ) : (
                        <SignUp routing="path" path="/sign-up" signInUrl="/sign-in" fallbackRedirectUrl="/dashboard" appearance={appearance} />
                    )}
                    <DemoLoginButton className="mt-6" />
                </section>
            </main>

            <AppFooter />
        </div>
    );
}
