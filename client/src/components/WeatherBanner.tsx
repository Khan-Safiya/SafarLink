import { CloudRain, CloudLightning, X } from "lucide-react";
import type { WeatherData } from "../hooks/useWeather";
import { useState } from "react";

interface WeatherBannerProps {
    weather: WeatherData;
    compact?: boolean;
}

const stripEmoji = (s: string) => s.replace(/\p{Extended_Pictographic}/gu, "").replace(/️/g, "").trim();

/** Quiet inline rain advisory for Pune. Renders nothing when it is dry or once dismissed. */
export default function WeatherBanner({ weather, compact = false }: WeatherBannerProps) {
    const [dismissed, setDismissed] = useState(false);

    if (!weather.is_raining || dismissed) return null;

    const isHeavy = weather.is_heavy_rain;
    const Icon = isHeavy ? CloudLightning : CloudRain;
    const chance = Math.round(weather.rain_probability_pct);
    const details = [
        weather.weather_description ? stripEmoji(weather.weather_description) : "",
        chance > 0 ? `${chance}% chance of rain` : "",
    ].filter(Boolean).join(" · ");

    return (
        <div
            role="status"
            aria-live="polite"
            className={`flex items-start gap-3 rounded-[var(--radius)] bg-warn-soft text-warn ${compact ? "px-4 py-3" : "px-5 py-4"}`}
        >
            <Icon className="mt-0.5 h-5 w-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />

            <div className="min-w-0 flex-1">
                <p className="text-[15px] font-semibold">
                    {isHeavy ? "Heavy rain in Pune" : "Rain in Pune"}
                    {details && <span className="font-normal"> · {details}</span>}
                </p>
                {weather.monsoon_advisory && (
                    <p className={`mt-0.5 text-ink ${compact ? "text-[13px]" : "text-[15px]"}`}>
                        {stripEmoji(weather.monsoon_advisory)}
                    </p>
                )}
            </div>

            <button
                type="button"
                onClick={() => setDismissed(true)}
                className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-control"
                aria-label="Dismiss weather alert"
            >
                <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
            </button>
        </div>
    );
}
