import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowUpRight, CarTaxiFront, Map, MessageSquareText, Sparkles, Users, type LucideIcon } from "lucide-react";

/** Quick actions on the dashboard: one tile per service, coloured by the mode it leads to. */
const SERVICES: { title: string; desc: string; path: string; icon: LucideIcon; tone: string }[] = [
    { title: "Route assistant", desc: "Describe a trip in plain words.", path: "/ai-route", icon: Sparkles, tone: "text-accent" },
    { title: "Shared autos", desc: "Fixed routes, fixed fares.", path: "/shared-auto", icon: CarTaxiFront, tone: "text-auto" },
    { title: "Car pools", desc: "Share a ride, split the cost.", path: "/pooling", icon: Users, tone: "text-metro" },
    { title: "Live tracking", desc: "Follow a ride, reach SOS.", path: "/tracking", icon: Map, tone: "text-bus" },
    { title: "Rider feedback", desc: "What riders say about routes.", path: "/feedback-wall", icon: MessageSquareText, tone: "text-muted" },
];

const MotionLink = motion.create(Link);

export default function ServicesGrid() {
    const reduce = useReducedMotion();
    return (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {SERVICES.map(({ title, desc, path, icon: Icon, tone }, i) => (
                <li key={title} className={i === SERVICES.length - 1 ? "col-span-2 sm:col-span-1" : undefined}>
                    <MotionLink
                        to={path}
                        whileHover={reduce ? undefined : { y: -3 }}
                        whileTap={reduce ? undefined : { y: 0, scale: 0.99 }}
                        transition={{ type: "spring", stiffness: 420, damping: 30 }}
                        className="group relative flex h-full flex-col gap-3 rounded-[var(--radius)] border border-line bg-raised p-4 transition-colors hover:border-faint sm:p-5"
                        style={{ boxShadow: "var(--shadow-card)" }}
                    >
                        <span className="flex items-start justify-between">
                            <span className={`flex h-10 w-10 items-center justify-center rounded-[var(--radius-sm)] bg-panel ${tone}`}>
                                <Icon className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                            </span>
                            <ArrowUpRight
                                className="h-4 w-4 text-faint transition-colors group-hover:text-ink"
                                strokeWidth={1.9}
                                aria-hidden="true"
                            />
                        </span>
                        <span className="flex flex-col gap-0.5">
                            <span className="text-[15px] font-semibold text-ink">{title}</span>
                            <span className="text-[13px] leading-snug text-muted">{desc}</span>
                        </span>
                    </MotionLink>
                </li>
            ))}
        </ul>
    );
}
