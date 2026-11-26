import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion, type Variants } from "framer-motion";
import { SignedIn, SignedOut } from "@clerk/clerk-react";
import {
    ArrowRight, Bus, CarTaxiFront, CheckCircle2, Footprints, MapPin, Menu, Route, Search,
    ShieldCheck, Ticket, TrainFront, Users, X,
} from "lucide-react";
import Mark from "../components/Mark";
import ThemeToggle from "../components/ThemeToggle";
import RouteAnimation from "../components/RouteAnimation";
import TripStrip, { type Leg } from "../components/TripStrip";
import AppFooter from "../components/AppFooter";
import DemoLoginButton from "../components/DemoLoginButton";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { useDriverMode, useWomenOnly } from "../hooks/useWomenOnly";
import credits from "../assets/photos/CREDITS.json";
import imgMetroWindow from "../assets/photos/metro-window.jpg";
import imgBus from "../assets/photos/pmpml-bus.jpg";
import imgAutos from "../assets/photos/autos-pune-station.jpg";
import imgStation from "../assets/photos/civil-court-station.jpg";
import imgSign from "../assets/photos/anand-nagar-sign.jpg";
import imgTraffic from "../assets/photos/pune-traffic.jpg";
import imgDusk from "../assets/photos/pune-station-metro-dusk.jpg";
import imgWada from "../assets/photos/shaniwar-wada-night.jpg";
import imgSkyline from "../assets/photos/pune-skyline-river.jpg";
import imgMap from "../assets/photos/pune-metro-map.jpg";

/* ── Content ─────────────────────────────────────────────────────────── */

const ROTATING = ["metro", "bus", "shared auto", "car pool"];

const STOPS_A = ["Swargate", "Shivajinagar", "Hinjewadi", "Kothrud", "Civil Court", "Viman Nagar", "Pimpri", "Kalyani Nagar", "Deccan", "Baner"];
const STOPS_B = ["Vanaz", "Ramwadi", "PCMC", "Pune Station", "Aundh", "Hadapsar", "Wakad", "Katraj", "Yerawada", "Magarpatta"];

const SERVICES = [
    { icon: TrainFront, color: "text-metro", title: "Metro, planned for you", body: "We add the metro when it saves time, walk you to the right station and tell you where to get off.", img: imgMetroWindow, alt: "Pune rooftops at sunset through a metro train window" },
    { icon: Bus, color: "text-bus", title: "Every PMPML bus", body: "Route numbers, the stop to board at and how many stops until yours, side by side with every other option.", img: imgBus, alt: "A PMPML city bus at a depot" },
    { icon: CarTaxiFront, color: "text-auto", title: "Shared autos that fill live", body: "Book one seat, split the fare and watch seats fill in real time before you walk over.", img: imgAutos, alt: "Auto rickshaws lined up outside Pune railway station" },
];

interface Option { mode: string; minutes: number; fare: number }
interface Trip { id: string; from: string; to: string; legs: Leg[]; options: Option[] }
const TRIPS: Trip[] = [
    { id: "swargate", from: "Swargate", to: "Civil Court", legs: [{ mode: "walk", minutes: 4 }, { mode: "metro", minutes: 12 }, { mode: "walk", minutes: 3 }], options: [{ mode: "Metro", minutes: 19, fare: 20 }, { mode: "Auto", minutes: 22, fare: 65 }, { mode: "Bus", minutes: 28, fare: 15 }] },
    { id: "vanaz", from: "Vanaz", to: "Pune Station", legs: [{ mode: "walk", minutes: 5 }, { mode: "metro", minutes: 24 }, { mode: "walk", minutes: 6 }], options: [{ mode: "Metro", minutes: 35, fare: 30 }, { mode: "Auto", minutes: 35, fare: 115 }, { mode: "Bus", minutes: 48, fare: 20 }] },
    { id: "pcmc", from: "PCMC", to: "Hinjewadi Ph 1", legs: [{ mode: "walk", minutes: 3 }, { mode: "auto", minutes: 27 }], options: [{ mode: "Shared auto", minutes: 30, fare: 40 }, { mode: "Cab", minutes: 28, fare: 180 }, { mode: "Bus", minutes: 45, fare: 20 }] },
];
TRIPS.forEach((t) => console.assert(t.legs.reduce((a, l) => a + l.minutes, 0) === t.options[0].minutes, `trip ${t.id}`));
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

const STEPS = [
    { icon: Search, title: "Say where you're going", body: "Type it like you'd say it: “Kothrud to Hinjewadi”." },
    { icon: Route, title: "Compare every way", body: "Metro, bus, auto and pools, ranked by time, fare and value." },
    { icon: Ticket, title: "Book in a tap", body: "Hold a shared-auto seat or a pool, and get one ticket for the trip." },
    { icon: MapPin, title: "Ride with confidence", body: "Follow each leg live and share your trip with family." },
];

const GALLERY = [
    { img: imgDusk, cap: "Pune Station metro at dusk" },
    { img: imgStation, cap: "Civil Court interchange" },
    { img: imgWada, cap: "Shaniwar Wada at night" },
    { img: imgSign, cap: "Anand Nagar, Aqua line" },
    { img: imgSkyline, cap: "Koregaon Park and the river" },
    { img: imgAutos, cap: "Autos at Pune Station" },
    { img: imgBus, cap: "PMPML, Nigdi depot" },
];

const FAQ = [
    { q: "Is SafarLink free to use?", a: "Planning and comparing trips is free. When you book a seat, you see the full fare before you confirm." },
    { q: "Which areas does it cover?", a: "Pune and Pimpri-Chinchwad: Pune Metro, PMPML buses and autos across both cities." },
    { q: "How do shared autos work?", a: "A driver lists an auto on a route. You book a seat and the fare is split between riders. When seats fill, the auto leaves and you can follow it live." },
    { q: "What does women mode change?", a: "Pools and shared autos are limited to women-only rides, the whole app turns pink so you always know it's on, and SOS stays one tap away." },
    { q: "Can I book on WhatsApp?", a: "Yes. Message SafarLink with where you're going, pick an option, and your ticket arrives as a PDF in the chat." },
    { q: "I drive an auto. Can I join?", a: "Yes. Switch on driver mode (the app turns yellow), finish verification and start listing seats on the routes you already drive." },
];

/* ── Motion helpers ──────────────────────────────────────────────────── */

const fadeUp: Variants = {
    hidden: { opacity: 0, y: 28 },
    show: (i: number = 0) => ({ opacity: 1, y: 0, transition: { duration: 0.6, delay: i * 0.08, ease: [0.2, 0.7, 0.2, 1] } }),
};
const inView = { initial: "hidden", whileInView: "show", viewport: { once: true, margin: "-80px" } } as const;

function SectionTitle({ title, body, center = false, id }: { title: string; body?: string; center?: boolean; id?: string }) {
    return (
        <div className={center ? "mx-auto max-w-2xl text-center" : "max-w-2xl"}>
            <motion.h2 id={id} variants={fadeUp} {...inView} className="text-[clamp(32px,4vw,52px)] font-extrabold leading-[1.05] tracking-[-0.035em] text-ink">
                {title}
            </motion.h2>
            {body && (
                <motion.p variants={fadeUp} custom={1} {...inView} className="mt-4 text-[17px] leading-relaxed text-muted sm:text-lg">
                    {body}
                </motion.p>
            )}
        </div>
    );
}

/* ── Nav ─────────────────────────────────────────────────────────────── */

function Nav() {
    const [open, setOpen] = useState(false);
    const [scrolled, setScrolled] = useState(false);
    useEffect(() => {
        const on = () => setScrolled(window.scrollY > 8);
        on();
        window.addEventListener("scroll", on, { passive: true });
        return () => window.removeEventListener("scroll", on);
    }, []);
    const links = [["#what", "What we do"], ["#how", "How it works"], ["#modes", "Modes"], ["#faq", "FAQ"]];
    return (
        <header className={`sticky top-0 z-50 transition-[background-color,border-color] duration-300 ${scrolled ? "border-b border-line bg-ground/85 backdrop-blur-md" : "border-b border-transparent"}`}>
            <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between px-4 sm:px-8">
                <Link to="/" className="flex items-center gap-2.5" aria-label="SafarLink home">
                    <Mark className="size-8" />
                    <span className="text-lg font-bold tracking-tight text-ink">SafarLink</span>
                </Link>
                <nav aria-label="Sections" className="hidden items-center gap-1 md:flex">
                    {links.map(([href, label]) => (
                        <a key={href} href={href} className="rounded-full px-3.5 py-2 text-[14px] font-medium text-muted transition-colors hover:bg-control hover:text-ink">{label}</a>
                    ))}
                </nav>
                <div className="flex items-center gap-1.5">
                    <ThemeToggle />
                    <SignedOut>
                        <Link to="/sign-in" className="hidden rounded-full px-3.5 py-2 text-[14px] font-semibold text-ink transition-colors hover:bg-control sm:block">Sign in</Link>
                    </SignedOut>
                    <Link to="/dashboard" className="hidden h-10 items-center gap-1.5 rounded-full bg-accent px-4 text-[14px] font-semibold text-on-accent transition-[background-color,transform] hover:bg-accent-hover active:scale-[0.98] sm:flex">
                        <SignedOut>Get started</SignedOut>
                        <SignedIn>Open app</SignedIn>
                        <ArrowRight className="size-4" aria-hidden="true" />
                    </Link>
                    <button type="button" onClick={() => setOpen(!open)} className="flex size-10 items-center justify-center rounded-full text-ink hover:bg-control md:hidden" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open}>
                        {open ? <X className="size-5" aria-hidden="true" /> : <Menu className="size-5" aria-hidden="true" />}
                    </button>
                </div>
            </div>
            <AnimatePresence>
                {open && (
                    <motion.nav
                        initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}
                        className="overflow-hidden border-t border-line bg-ground md:hidden" aria-label="Sections menu"
                    >
                        <div className="flex flex-col p-4">
                            {links.map(([href, label]) => (
                                <a key={href} href={href} onClick={() => setOpen(false)} className="rounded-[var(--radius-sm)] px-3 py-3 text-[16px] font-medium text-ink hover:bg-control">{label}</a>
                            ))}
                            <Link to="/dashboard" className="mt-2 flex h-12 items-center justify-center rounded-full bg-accent font-semibold text-on-accent">Get started</Link>
                        </div>
                    </motion.nav>
                )}
            </AnimatePresence>
        </header>
    );
}

/* ── Hero ────────────────────────────────────────────────────────────── */

function RotatingWord() {
    const reduce = useReducedMotion();
    const [i, setI] = useState(0);
    useEffect(() => {
        if (reduce) return;
        const t = setInterval(() => setI((n) => (n + 1) % ROTATING.length), 2200);
        return () => clearInterval(t);
    }, [reduce]);
    return (
        <span className="relative inline-flex overflow-hidden pb-[0.08em] align-bottom text-accent">
            <AnimatePresence mode="wait" initial={false}>
                <motion.span
                    key={ROTATING[i]}
                    initial={{ y: "100%", opacity: 0 }}
                    animate={{ y: "0%", opacity: 1 }}
                    exit={{ y: "-100%", opacity: 0 }}
                    transition={{ duration: 0.45, ease: [0.2, 0.7, 0.2, 1] }}
                    className="inline-block whitespace-nowrap"
                >
                    {ROTATING[i]}.
                </motion.span>
            </AnimatePresence>
        </span>
    );
}

function Floating({ children, className, delay = 0, amp = 10 }: { children: React.ReactNode; className: string; delay?: number; amp?: number }) {
    const reduce = useReducedMotion();
    return (
        <motion.div
            initial={reduce ? false : { opacity: 0, scale: 0.94, y: 12 }}
            animate={reduce ? { opacity: 1, scale: 1, y: 0 } : { opacity: 1, scale: 1, y: [0, -amp, 0] }}
            transition={reduce ? { duration: 0.4, delay } : { opacity: { duration: 0.5, delay }, scale: { duration: 0.5, delay }, y: { duration: 5 + delay, repeat: Infinity, ease: "easeInOut", delay } }}
            className={`absolute rounded-[14px] border border-line bg-raised p-3.5 ${className}`}
            style={{ boxShadow: "var(--shadow-card)" }}
        >
            {children}
        </motion.div>
    );
}

function Hero() {
    return (
        <section className="relative overflow-hidden" aria-labelledby="hero-title">
            <div className="mx-auto grid grid-cols-1 max-w-[1280px] items-center gap-12 px-4 pb-16 pt-10 sm:px-8 lg:min-h-[calc(100svh-64px)] lg:grid-cols-[1.05fr_1fr] lg:pb-24 lg:pt-6">
                <div>
                    <motion.p variants={fadeUp} initial="hidden" animate="show" className="inline-flex items-center gap-2 rounded-full border border-line bg-panel px-3 py-1.5 text-[13px] font-medium text-muted">
                        <MapPin className="size-3.5 text-accent" aria-hidden="true" /> Made for Pune &amp; Pimpri-Chinchwad
                    </motion.p>
                    <motion.h1 id="hero-title" variants={fadeUp} custom={1} initial="hidden" animate="show" className="mt-5 text-[clamp(44px,6.6vw,92px)] font-extrabold leading-[0.98] tracking-[-0.045em] text-ink">
                        Get anywhere in Pune by
                        <br />
                        <RotatingWord />
                    </motion.h1>
                    <motion.p variants={fadeUp} custom={2} initial="hidden" animate="show" className="mt-6 max-w-[34rem] text-[18px] leading-relaxed text-muted">
                        SafarLink plans your whole trip across Pune Metro, PMPML buses, shared autos and car pools, compares the fares, and books your seat. One app, door to door.
                    </motion.p>
                    <motion.div variants={fadeUp} custom={3} initial="hidden" animate="show" className="mt-8 flex flex-wrap gap-3">
                        <Link to="/dashboard" className="group flex h-12 items-center gap-2 rounded-full bg-accent px-6 text-[16px] font-semibold text-on-accent transition-[background-color,transform] hover:bg-accent-hover active:scale-[0.98]">
                            Plan a trip
                            <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                        </Link>
                        <a href="#how" className="flex h-12 items-center rounded-full border border-line bg-raised px-6 text-[16px] font-semibold text-ink transition-colors hover:bg-control">
                            See how it works
                        </a>
                        <SignedOut>
                            <DemoLoginButton />
                        </SignedOut>
                    </motion.div>
                    <motion.ul variants={fadeUp} custom={4} initial="hidden" animate="show" className="mt-10 flex flex-wrap gap-x-6 gap-y-3 text-[14px] font-medium text-muted" aria-label="Ways to travel">
                        <li className="flex items-center gap-2"><TrainFront className="size-4 text-metro" aria-hidden="true" />Pune Metro</li>
                        <li className="flex items-center gap-2"><Bus className="size-4 text-bus" aria-hidden="true" />PMPML bus</li>
                        <li className="flex items-center gap-2"><CarTaxiFront className="size-4 text-auto" aria-hidden="true" />Shared auto</li>
                        <li className="flex items-center gap-2"><Users className="size-4 text-accent" aria-hidden="true" />Car pool</li>
                    </motion.ul>
                </div>

                <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.8, ease: [0.2, 0.7, 0.2, 1] }} className="relative">
                    <div className="overflow-hidden rounded-[28px] border border-line bg-panel p-3" style={{ boxShadow: "var(--shadow-card)" }}>
                        <div className="rounded-[20px] bg-ground">
                            <RouteAnimation className="h-auto w-full" />
                        </div>
                    </div>
                    <Floating className="left-3 top-8 w-[210px] lg:-left-8" delay={0.4}>
                        <p className="flex items-center gap-1.5 text-[12px] font-semibold text-metro"><TrainFront className="size-3.5" aria-hidden="true" />Purple line</p>
                        <p className="mt-1 text-[15px] font-bold text-ink">Swargate → Civil Court</p>
                        <p className="mt-0.5 text-[13px] text-muted tabular">12 min · ₹20</p>
                    </Floating>
                    <Floating className="right-3 top-1/2 w-[200px] lg:-right-6" delay={1.1} amp={8}>
                        <p className="flex items-center gap-1.5 text-[12px] font-semibold text-auto"><CarTaxiFront className="size-3.5" aria-hidden="true" />Shared auto</p>
                        <div className="mt-2 flex gap-1" aria-hidden="true">
                            <span className="h-2 flex-1 rounded-full bg-auto" /><span className="h-2 flex-1 rounded-full bg-auto" /><span className="h-2 flex-1 rounded-full bg-control" />
                        </div>
                        <p className="mt-1.5 text-[13px] text-muted">1 of 3 seats left</p>
                    </Floating>
                    <Floating className="bottom-6 left-6 w-[230px]" delay={1.8} amp={6}>
                        <p className="flex items-center gap-1.5 text-[13px] font-semibold text-ok"><CheckCircle2 className="size-4" aria-hidden="true" />Ticket confirmed</p>
                        <p className="mt-1 text-[13px] text-muted tabular">PNR Y53BIA · walk, metro, walk</p>
                    </Floating>
                </motion.div>
            </div>
        </section>
    );
}

/* ── Marquee of places ───────────────────────────────────────────────── */

function MarqueeRow({ items, reverse }: { items: string[]; reverse?: boolean }) {
    return (
        <div className="marquee" style={{ ["--marquee-duration" as string]: "45s" }}>
            <div className={`marquee-track ${reverse ? "reverse" : ""}`}>
                {[...items, ...items].map((s, i) => (
                    <span key={i} aria-hidden={i >= items.length} className="mx-2 flex items-center gap-2 whitespace-nowrap rounded-full border border-line bg-raised px-5 py-2.5 text-[15px] font-semibold text-ink">
                        <span className="size-2 rounded-full bg-accent" aria-hidden="true" />{s}
                    </span>
                ))}
            </div>
        </div>
    );
}

function PlaceMarquee() {
    return (
        <section aria-label="Places SafarLink covers" className="border-y border-line bg-panel py-6">
            <div className="flex flex-col gap-3">
                <MarqueeRow items={STOPS_A} />
                <MarqueeRow items={STOPS_B} reverse />
            </div>
        </section>
    );
}

/* ── What we do ──────────────────────────────────────────────────────── */

function WhatWeDo() {
    return (
        <section id="what" className="scroll-mt-20 py-24 md:py-32" aria-labelledby="what-title">
            <div className="mx-auto max-w-[1280px] px-4 sm:px-8">
                <div className="grid grid-cols-1 gap-8 lg:grid-cols-2 lg:items-end">
                    <motion.h2 id="what-title" variants={fadeUp} {...inView} className="text-[clamp(32px,4vw,52px)] font-extrabold leading-[1.05] tracking-[-0.035em] text-ink">
                        One plan for every way across Pune
                    </motion.h2>
                    <motion.p variants={fadeUp} custom={1} {...inView} className="text-[17px] leading-relaxed text-muted sm:text-lg">
                        Most trips in Pune mix modes: a walk, an auto to the station, the metro, a bus for the last stretch. SafarLink stitches them into one door-to-door plan, shows what each way costs and how long it takes, and lets you book the parts that need a seat.
                    </motion.p>
                </div>
                <div className="mt-14 grid grid-cols-1 gap-5 md:grid-cols-3">
                    {SERVICES.map((s, i) => (
                        <motion.article key={s.title} variants={fadeUp} custom={i} {...inView} whileHover={{ y: -6 }}
                            className="group overflow-hidden rounded-[var(--radius)] border border-line bg-raised" style={{ boxShadow: "var(--shadow-card)" }}>
                            <div className="aspect-[4/3] overflow-hidden">
                                <img src={s.img} alt={s.alt} width={1200} height={900} loading="lazy" className="size-full object-cover transition-transform duration-700 group-hover:scale-[1.06]" />
                            </div>
                            <div className="p-6">
                                <s.icon className={`size-6 ${s.color}`} strokeWidth={1.75} aria-hidden="true" />
                                <h3 className="mt-3 text-xl font-bold tracking-tight text-ink">{s.title}</h3>
                                <p className="mt-2 text-[15px] leading-relaxed text-muted">{s.body}</p>
                            </div>
                        </motion.article>
                    ))}
                </div>
            </div>
        </section>
    );
}

/* ── Why (problem → solution) ────────────────────────────────────────── */

function Why() {
    const before = ["Metro timings in one app, buses in another", "Haggling with autos for the last kilometre", "No idea which way is actually cheapest", "Nobody at home knows where you are"];
    const after = ["Every mode in one door-to-door plan", "Shared-auto seats at a fixed, split fare", "Fares compared before you leave", "Live trip sharing and one-tap SOS"];
    return (
        <section className="bg-panel py-24 md:py-32" aria-labelledby="why-title">
            <div className="mx-auto grid grid-cols-1 max-w-[1280px] items-center gap-12 px-4 sm:px-8 lg:grid-cols-2">
                <motion.figure variants={fadeUp} {...inView} className="relative overflow-hidden rounded-[24px]">
                    <img src={imgTraffic} alt="Trucks, cars and scooters sharing a busy Pune road" width={1600} height={900} loading="lazy" className="aspect-[4/3] w-full object-cover" />
                    <figcaption className="absolute bottom-3 left-3 rounded-full bg-ground/90 px-3 py-1.5 text-[13px] font-medium text-ink">A weekday on Pune's roads</figcaption>
                </motion.figure>
                <div>
                    <motion.h2 id="why-title" variants={fadeUp} {...inView} className="text-[clamp(32px,4vw,52px)] font-extrabold leading-[1.05] tracking-[-0.035em] text-ink">
                        Your commute shouldn't need four apps
                    </motion.h2>
                    <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2">
                        <motion.div variants={fadeUp} custom={1} {...inView}>
                            <p className="text-[14px] font-semibold text-muted">Today</p>
                            <ul className="mt-3 flex flex-col gap-3">
                                {before.map((b) => <li key={b} className="flex gap-2.5 text-[15px] text-muted"><X className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />{b}</li>)}
                            </ul>
                        </motion.div>
                        <motion.div variants={fadeUp} custom={2} {...inView}>
                            <p className="text-[14px] font-semibold text-accent">With SafarLink</p>
                            <ul className="mt-3 flex flex-col gap-3">
                                {after.map((a) => <li key={a} className="flex gap-2.5 text-[15px] font-medium text-ink"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />{a}</li>)}
                            </ul>
                        </motion.div>
                    </div>
                </div>
            </div>
        </section>
    );
}

/* ── Try it: interactive trip card ───────────────────────────────────── */

const LEG_ICON = { walk: Footprints, metro: TrainFront, bus: Bus, auto: CarTaxiFront, car: CarTaxiFront } as const;

function TryIt() {
    const [tripId, setTripId] = useState(TRIPS[0].id);
    const trip = TRIPS.find((t) => t.id === tripId)!;
    const best = trip.options[0];
    return (
        <section className="py-24 md:py-32" aria-labelledby="try-title">
            <div className="mx-auto grid grid-cols-1 max-w-[1280px] items-center gap-12 px-4 sm:px-8 lg:grid-cols-[0.9fr_1.1fr]">
                <div>
                    <motion.h2 id="try-title" variants={fadeUp} {...inView} className="text-[clamp(32px,4vw,52px)] font-extrabold leading-[1.05] tracking-[-0.035em] text-ink">
                        See a trip, before you take it
                    </motion.h2>
                    <motion.p variants={fadeUp} custom={1} {...inView} className="mt-4 text-[17px] leading-relaxed text-muted sm:text-lg">
                        Pick a route. SafarLink shows every leg to scale, then lines up the alternatives so the choice is obvious.
                    </motion.p>
                    <motion.div variants={fadeUp} custom={2} {...inView} className="mt-8 flex flex-col gap-2" role="group" aria-label="Example trips">
                        {TRIPS.map((t) => (
                            <button key={t.id} type="button" aria-pressed={t.id === tripId} onClick={() => setTripId(t.id)}
                                className={`flex items-center justify-between rounded-[var(--radius-sm)] border px-4 py-3.5 text-left text-[15px] font-semibold transition-colors ${t.id === tripId ? "border-accent bg-accent-soft text-ink" : "border-line bg-raised text-ink hover:bg-control"}`}>
                                <span>{t.from} → {t.to}</span>
                                <ArrowRight className={`size-4 transition-transform ${t.id === tripId ? "translate-x-0.5 text-accent" : "text-faint"}`} aria-hidden="true" />
                            </button>
                        ))}
                    </motion.div>
                </div>

                <motion.div variants={fadeUp} custom={1} {...inView} className="rounded-[24px] border border-line bg-raised p-6 sm:p-8" style={{ boxShadow: "var(--shadow-card)" }} aria-live="polite">
                    <AnimatePresence mode="wait">
                        <motion.div key={trip.id} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }} transition={{ duration: 0.3 }}>
                            <div className="flex items-start justify-between gap-4">
                                <div>
                                    <p className="text-[14px] font-medium text-muted">{trip.from} to {trip.to}</p>
                                    <p className="mt-1 text-[clamp(34px,4vw,44px)] font-extrabold leading-none tracking-[-0.03em] text-ink tabular">{best.minutes} min</p>
                                </div>
                                <div className="text-right">
                                    <p className="text-[14px] font-medium text-muted">Best: {best.mode.toLowerCase()}</p>
                                    <p className="mt-1 text-[clamp(34px,4vw,44px)] font-extrabold leading-none tracking-[-0.03em] text-accent tabular">{inr.format(best.fare)}</p>
                                </div>
                            </div>
                            <TripStrip legs={trip.legs} className="mt-6" />
                            <ol className="mt-6 flex flex-wrap items-center gap-2 text-[14px] font-medium text-ink">
                                {trip.legs.map((l, i) => {
                                    const Icon = LEG_ICON[l.mode];
                                    return (
                                        <li key={i} className="flex items-center gap-2">
                                            <span className="flex items-center gap-1.5 rounded-full bg-control px-3 py-1.5"><Icon className="size-4" aria-hidden="true" />{l.minutes} min</span>
                                            {i < trip.legs.length - 1 && <ArrowRight className="size-3.5 text-faint" aria-hidden="true" />}
                                        </li>
                                    );
                                })}
                            </ol>
                            <ul className="mt-7 flex flex-col divide-y divide-rule rounded-[var(--radius-sm)] border border-line">
                                {trip.options.map((o, i) => (
                                    <li key={o.mode} className="flex items-center justify-between px-4 py-3 text-[15px]">
                                        <span className={`flex items-center gap-2 text-ink ${i === 0 ? "font-bold" : ""}`}>
                                            {o.mode}{i === 0 && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[12px] font-semibold text-accent">Best</span>}
                                        </span>
                                        <span className="tabular text-muted">{o.minutes} min · {inr.format(o.fare)}</span>
                                    </li>
                                ))}
                            </ul>
                            <p className="mt-4 text-[13px] text-muted">Example trips. Times and fares are estimates; you see live ones when you plan.</p>
                        </motion.div>
                    </AnimatePresence>
                </motion.div>
            </div>
        </section>
    );
}

/* ── How it works ────────────────────────────────────────────────────── */

function HowItWorks() {
    return (
        <section id="how" className="scroll-mt-20 bg-panel py-24 md:py-32" aria-labelledby="how-title">
            <div className="mx-auto grid grid-cols-1 max-w-[1280px] gap-12 px-4 sm:px-8 lg:grid-cols-[1fr_1.2fr] lg:items-center">
                <div>
                    <SectionTitle id="how-title" title="Four steps, door to door" body="From the moment you type a destination to the moment you arrive, SafarLink handles the switching between modes." />
                    <motion.figure variants={fadeUp} custom={2} {...inView} className="mt-10 overflow-hidden rounded-[20px] border border-line bg-raised p-3">
                        <img src={imgMap} alt="Map of the Pune Metro network showing the Purple and Aqua lines" width={1600} height={1068} loading="lazy" className="w-full rounded-[12px]" />
                        <figcaption className="px-1 pt-2 text-[13px] text-muted">The Pune Metro network, 2025</figcaption>
                    </motion.figure>
                </div>
                <ol className="relative flex flex-col gap-4">
                    <motion.span aria-hidden="true" initial={{ scaleY: 0 }} whileInView={{ scaleY: 1 }} viewport={{ once: true, margin: "-80px" }} transition={{ duration: 1.2, ease: "easeInOut" }}
                        className="absolute bottom-10 left-[35px] top-10 w-[2px] origin-top bg-accent" />
                    {STEPS.map((s, i) => (
                        <motion.li key={s.title} variants={fadeUp} custom={i} {...inView} className="relative flex gap-5 rounded-[var(--radius)] border border-line bg-raised p-5" style={{ boxShadow: "var(--shadow-card)" }}>
                            <span className="relative z-10 flex size-[30px] shrink-0 items-center justify-center rounded-full bg-accent text-on-accent">
                                <s.icon className="size-4" strokeWidth={2} aria-hidden="true" />
                            </span>
                            <div>
                                <h3 className="text-lg font-bold tracking-tight text-ink">{s.title}</h3>
                                <p className="mt-1 text-[15px] leading-relaxed text-muted">{s.body}</p>
                            </div>
                        </motion.li>
                    ))}
                </ol>
            </div>
        </section>
    );
}

/* ── Modes: women (pink) and driver (yellow) ─────────────────────────── */

function ModePreview({ vibe, title, body, chip, rows, on, onToggle, icon: Icon }: {
    vibe: "women" | "driver"; title: string; body: string; chip: string; rows: [string, string][];
    on: boolean; onToggle: () => void; icon: React.ElementType;
}) {
    const name = vibe === "women" ? "women" : "driver";
    return (
        <motion.article variants={fadeUp} {...inView} className={`vibe-${vibe} overflow-hidden rounded-[24px] border border-line bg-ground`}>
            <div className="p-7 sm:p-8">
                <span className="inline-flex items-center gap-2 rounded-full bg-accent-soft px-3 py-1.5 text-[13px] font-semibold text-accent">
                    <Icon className="size-4" aria-hidden="true" />{chip}
                </span>
                <h3 className="mt-4 text-[28px] font-extrabold leading-tight tracking-[-0.03em] text-ink">{title}</h3>
                <p className="mt-2 text-[15px] leading-relaxed text-muted">{body}</p>
                <button type="button" onClick={onToggle} aria-pressed={on}
                    className="mt-6 inline-flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-[15px] font-semibold text-on-accent transition-[background-color,transform] hover:bg-accent-hover active:scale-[0.98]">
                    {on ? `Turn ${name} mode off` : `Try ${name} mode`}
                </button>
            </div>
            <div className="mx-7 mb-7 rounded-[18px] border border-line bg-panel p-4 sm:mx-8 sm:mb-8" aria-hidden="true">
                {rows.map(([a, b], i) => (
                    <div key={a} className={`flex items-center justify-between gap-3 rounded-[12px] bg-raised px-4 py-3 ${i ? "mt-2" : ""}`}>
                        <span className="text-[14px] font-semibold text-ink">{a}</span>
                        <span className="shrink-0 rounded-full bg-accent-soft px-2.5 py-1 text-[12px] font-semibold text-accent">{b}</span>
                    </div>
                ))}
            </div>
        </motion.article>
    );
}

function Modes() {
    const [women, setWomen] = useWomenOnly();
    const [driver, setDriver] = useDriverMode();
    return (
        <section id="modes" className="scroll-mt-20 py-24 md:py-32" aria-labelledby="modes-title">
            <div className="mx-auto max-w-[1280px] px-4 sm:px-8">
                <SectionTitle id="modes-title" center title="An app that changes colour with you" body="Switch on women mode and SafarLink turns pink. Switch on driver mode and it turns yellow. You always know which mode you're in, at a glance." />
                <div className="mt-14 grid grid-cols-1 gap-6 md:grid-cols-2">
                    <ModePreview vibe="women" icon={ShieldCheck} chip="Women mode" title="Rides with women, only"
                        body="Pools and shared autos are limited to women-only rides, and SOS stays one tap away for the whole trip."
                        rows={[["Shared auto · Kothrud → Deccan", "Women only"], ["Car pool · Baner → Hinjewadi", "Verified"], ["Live trip shared with family", "On"]]}
                        on={women && !driver} onToggle={() => { const next = !(women && !driver); setWomen(next); if (next) setDriver(false); }} />
                    <ModePreview vibe="driver" icon={CarTaxiFront} chip="Driver mode" title="Drive the routes you know"
                        body="List seats on your usual routes, see busy areas nearby and get paid by UPI. The whole app switches to driver yellow."
                        rows={[["Auto · Swargate → Katraj", "2 seats"], ["Pickup at Swargate depot", "4 min"], ["Verification", "Approved"]]}
                        on={driver} onToggle={() => setDriver(!driver)} />
                </div>
            </div>
        </section>
    );
}

/* ── Photo loop ──────────────────────────────────────────────────────── */

function Gallery() {
    return (
        <section className="overflow-hidden bg-panel py-24 md:py-28" aria-labelledby="gallery-title">
            <div className="mx-auto max-w-[1280px] px-4 sm:px-8">
                <SectionTitle id="gallery-title" title="Built around the city we ride every day" />
            </div>
            <div className="marquee mt-12" style={{ ["--marquee-duration" as string]: "60s" }}>
                <div className="marquee-track">
                    {[...GALLERY, ...GALLERY].map((g, i) => (
                        <figure key={i} className="mx-2.5 w-[300px] shrink-0 sm:w-[380px]" aria-hidden={i >= GALLERY.length}>
                            <img src={g.img} alt={i < GALLERY.length ? g.cap : ""} width={760} height={520} loading="lazy" className="aspect-[19/13] w-full rounded-[18px] object-cover" />
                            <figcaption className="mt-2.5 text-[14px] font-medium text-muted">{g.cap}</figcaption>
                        </figure>
                    ))}
                </div>
            </div>
        </section>
    );
}

/* ── FAQ ─────────────────────────────────────────────────────────────── */

function Faq() {
    return (
        <section id="faq" className="scroll-mt-20 py-24 md:py-32" aria-labelledby="faq-title">
            <div className="mx-auto grid grid-cols-1 max-w-[1280px] gap-12 px-4 sm:px-8 lg:grid-cols-[0.8fr_1.2fr]">
                <SectionTitle id="faq-title" title="Questions riders ask" body="Can't find yours? Ask the help assistant inside the app, any time." />
                <motion.div variants={fadeUp} custom={1} {...inView}>
                    <Accordion type="single" collapsible defaultValue="q0" className="rounded-[var(--radius)] border border-line bg-raised px-5 sm:px-6">
                        {FAQ.map((f, i) => (
                            <AccordionItem key={f.q} value={`q${i}`} className={i === FAQ.length - 1 ? "border-b-0" : ""}>
                                <AccordionTrigger className="text-[17px] font-semibold">{f.q}</AccordionTrigger>
                                <AccordionContent className="text-[15px] leading-relaxed text-muted">{f.a}</AccordionContent>
                            </AccordionItem>
                        ))}
                    </Accordion>
                </motion.div>
            </div>
        </section>
    );
}

/* ── Closing CTA ─────────────────────────────────────────────────────── */

function Closing() {
    return (
        <section className="px-4 pb-16 sm:px-8" aria-labelledby="close-title">
            <motion.div variants={fadeUp} {...inView} className="mx-auto grid grid-cols-1 max-w-[1280px] overflow-hidden rounded-[28px] bg-accent text-on-accent lg:grid-cols-2">
                <div className="p-8 sm:p-12 lg:p-16">
                    <h2 id="close-title" className="text-[clamp(36px,4.6vw,60px)] font-extrabold leading-[1.02] tracking-[-0.04em]">Where are you headed today?</h2>
                    <p className="mt-4 max-w-[30rem] text-[17px] leading-relaxed opacity-90">Tell SafarLink where you're going. It handles the metro, the bus and the auto in between.</p>
                    <div className="mt-8 flex flex-wrap gap-3">
                        <Link to="/dashboard" className="flex h-12 items-center gap-2 rounded-full bg-ground px-6 text-[16px] font-semibold text-ink transition-transform active:scale-[0.98]">
                            Plan a trip <ArrowRight className="size-4" aria-hidden="true" />
                        </Link>
                        <Link to="/sign-up" className="flex h-12 items-center rounded-full border-2 border-current px-6 text-[16px] font-semibold transition-opacity hover:opacity-80">
                            Create a free account
                        </Link>
                    </div>
                </div>
                <img src={imgSkyline} alt="Pune skyline above the Mula-Mutha river" width={1600} height={1200} loading="lazy" className="h-full min-h-[260px] w-full object-cover" />
            </motion.div>
            <p className="mx-auto mt-6 max-w-[1280px] text-[13px] leading-relaxed text-muted">
                Photographs via Wikimedia Commons:{" "}
                {credits.map((c, i) => (
                    <span key={c.file}>
                        <a href={c.source} target="_blank" rel="noreferrer" className="underline-offset-2 hover:text-ink hover:underline">{c.title}</a> by {c.creator} ({c.license}){i < credits.length - 1 ? "; " : "."}
                    </span>
                ))}
            </p>
        </section>
    );
}

export default function Landing() {
    return (
        <div className="min-h-screen bg-ground text-ink">
            <Nav />
            <main id="main">
                <Hero />
                <PlaceMarquee />
                <WhatWeDo />
                <Why />
                <TryIt />
                <HowItWorks />
                <Modes />
                <Gallery />
                <Faq />
                <Closing />
            </main>
            <AppFooter />
        </div>
    );
}
