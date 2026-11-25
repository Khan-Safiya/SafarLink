import { useEffect, useState } from "react";

/**
 * A stylised, animated map of Pune transit: two metro lines crossing at Civil Court,
 * a PMPML bus corridor and shared-auto feeders, with vehicles looping along them.
 * Colours come from the theme tokens, so it follows light/dark and the women/driver vibes.
 * Motion is disabled for people who prefer reduced motion.
 */
const PURPLE = "M110 30 C 150 110, 210 170, 300 235 S 365 360, 385 455";
const AQUA = "M30 275 C 140 265, 220 245, 300 235 S 470 200, 575 175";
const BUS = "M40 410 C 170 372, 270 345, 410 352 S 535 318, 580 278";
const AUTO_A = "M495 95 C 470 140, 440 170, 420 205";
const AUTO_B = "M60 150 C 100 190, 150 230, 190 252";
const RIVER = "M0 320 C 90 300, 140 340, 230 318 S 380 290, 450 300 S 560 330, 600 312";

const STATIONS: { x: number; y: number; label: string; dx?: number; dy?: number; anchor?: "start" | "end" }[] = [
    { x: 110, y: 30, label: "PCMC", dx: 12, dy: 4 },
    { x: 300, y: 235, label: "Civil Court", dx: 14, dy: -10 },
    { x: 385, y: 455, label: "Swargate", dx: 12, dy: -2 },
    { x: 30, y: 275, label: "Vanaz", dx: 0, dy: -14 },
    { x: 575, y: 175, label: "Ramwadi", dx: -6, dy: -14, anchor: "end" },
    { x: 205, y: 160, label: "Shivajinagar", dx: -12, dy: 4, anchor: "end" },
    { x: 495, y: 95, label: "Kalyani Nagar", dx: 10, dy: -6 },
    { x: 60, y: 150, label: "Kothrud", dx: 0, dy: -14 },
];

function usePrefersReducedMotion() {
    const [reduced, setReduced] = useState(false);
    useEffect(() => {
        const mq = matchMedia("(prefers-reduced-motion: reduce)");
        setReduced(mq.matches);
        const on = () => setReduced(mq.matches);
        mq.addEventListener("change", on);
        return () => mq.removeEventListener("change", on);
    }, []);
    return reduced;
}

function Vehicle({ path, dur, begin = "0s", color, w = 22, h = 10, reverse = false }: {
    path: string; dur: string; begin?: string; color: string; w?: number; h?: number; reverse?: boolean;
}) {
    return (
        <g>
            <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} fill={color} stroke="var(--ground)" strokeWidth="2" />
            <animateMotion
                dur={dur}
                begin={begin}
                repeatCount="indefinite"
                rotate="auto"
                path={path}
                keyPoints={reverse ? "1;0" : "0;1"}
                keyTimes="0;1"
                calcMode="linear"
            />
        </g>
    );
}

export default function RouteAnimation({ className = "", labels = true }: { className?: string; labels?: boolean }) {
    const reduced = usePrefersReducedMotion();
    return (
        <svg viewBox="0 0 600 480" className={className} role="img" aria-label="Animated map of Pune Metro lines, a bus corridor and shared-auto routes">
            {/* faint street grid */}
            <g stroke="var(--rule)" strokeWidth="1">
                {Array.from({ length: 11 }, (_, i) => <line key={`v${i}`} x1={i * 60} y1="0" x2={i * 60} y2="480" />)}
                {Array.from({ length: 9 }, (_, i) => <line key={`h${i}`} x1="0" y1={i * 60} x2="600" y2={i * 60} />)}
            </g>
            {/* Mula-Mutha river */}
            <path d={RIVER} fill="none" stroke="var(--accent-soft)" strokeWidth="18" strokeLinecap="round" />

            {/* routes */}
            <path d={BUS} fill="none" stroke="var(--bus)" strokeWidth="4" strokeDasharray="2 10" strokeLinecap="round" opacity="0.9" />
            <path d={AUTO_A} fill="none" stroke="var(--auto)" strokeWidth="3" strokeDasharray="1 7" strokeLinecap="round" />
            <path d={AUTO_B} fill="none" stroke="var(--auto)" strokeWidth="3" strokeDasharray="1 7" strokeLinecap="round" />
            <path d={PURPLE} fill="none" stroke="var(--accent)" strokeWidth="7" strokeLinecap="round" />
            <path d={AQUA} fill="none" stroke="var(--metro)" strokeWidth="7" strokeLinecap="round" />

            {/* stations */}
            {STATIONS.map((s) => (
                <g key={s.label}>
                    <circle cx={s.x} cy={s.y} r={s.label === "Civil Court" ? 9 : 6} fill="var(--ground)" stroke="var(--ink)" strokeWidth="3" />
                    {labels && (
                        <text x={s.x + (s.dx ?? 0)} y={s.y + (s.dy ?? 0)} textAnchor={s.anchor ?? "start"} fontSize="13" fontWeight="600" fill="var(--muted)" style={{ fontFamily: "inherit" }}>
                            {s.label}
                        </text>
                    )}
                </g>
            ))}

            {/* moving vehicles (looping) */}
            {!reduced && (
                <>
                    <Vehicle path={PURPLE} dur="9s" color="var(--accent)" w={28} />
                    <Vehicle path={PURPLE} dur="9s" begin="-4.5s" color="var(--accent)" w={28} reverse />
                    <Vehicle path={AQUA} dur="11s" color="var(--metro)" w={28} />
                    <Vehicle path={AQUA} dur="11s" begin="-6s" color="var(--metro)" w={28} reverse />
                    <Vehicle path={BUS} dur="14s" color="var(--bus)" w={20} h={11} />
                    <Vehicle path={BUS} dur="14s" begin="-7s" color="var(--bus)" w={20} h={11} reverse />
                    <Vehicle path={AUTO_A} dur="5s" color="var(--auto)" w={12} h={10} />
                    <Vehicle path={AUTO_B} dur="6s" begin="-2s" color="var(--auto)" w={12} h={10} reverse />
                </>
            )}
        </svg>
    );
}
