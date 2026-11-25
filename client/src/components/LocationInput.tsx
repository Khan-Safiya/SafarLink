import { useRef, useEffect } from 'react';

interface LocationInputProps {
    placeholder: string;
    value: string;
    onChange: (value: string) => void;
    onPlaceSelected?: (place: google.maps.places.PlaceResult) => void;
    className?: string;
    icon?: React.ReactNode;
    /** id for pairing with a visible <label htmlFor>. */
    id?: string;
    name?: string;
    /** Accessible name when there is no visible label. */
    ariaLabel?: string;
    /** True once the Google Maps script (with the places library) has loaded. */
    ready?: boolean;
    /** "lg" = the taller hero field used on the dashboard search card. */
    size?: "md" | "lg";
}

export default function LocationInput({ placeholder, value, onChange, onPlaceSelected, className, icon, id, name, ariaLabel, ready = true, size = "md" }: LocationInputProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const autocompleteRef = useRef<google.maps.places.Autocomplete | null>(null);

    // Keep the latest callbacks in refs so the Autocomplete is created once, not on every render.
    const onChangeRef = useRef(onChange);
    const onPlaceSelectedRef = useRef(onPlaceSelected);
    useEffect(() => {
        onChangeRef.current = onChange;
        onPlaceSelectedRef.current = onPlaceSelected;
    });

    useEffect(() => {
        if (!ready || !inputRef.current || autocompleteRef.current) return;
        if (typeof window.google === 'undefined' || !window.google.maps?.places) return;

        const autocomplete = new window.google.maps.places.Autocomplete(inputRef.current, {
            fields: ["formatted_address", "geometry", "name"],
        });
        autocompleteRef.current = autocomplete;

        autocomplete.addListener("place_changed", () => {
            const place = autocomplete.getPlace();
            if (place) {
                onChangeRef.current(place.formatted_address || place.name || "");
                onPlaceSelectedRef.current?.(place);
            }
        });

        // Cleanup listener on unmount
        return () => {
            google.maps.event.clearInstanceListeners(autocomplete);
            autocompleteRef.current = null;
        };
    }, [ready]);

    return (
        <div
            className={`flex ${size === "lg" ? "h-14 gap-3 px-4" : "h-11 gap-2 px-3"} items-center rounded-[var(--radius-sm)] border border-line bg-raised text-muted transition-[border-color] hover:border-faint focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25 ${className || ''}`}
        >
            {icon}
            <input
                ref={inputRef}
                id={id}
                name={name || id || "location"}
                type="text"
                autoComplete="off"
                spellCheck={false}
                aria-label={ariaLabel}
                placeholder={placeholder}
                className={`h-full w-full min-w-0 bg-transparent ${size === "lg" ? "text-[16px] font-medium" : "text-[15px]"} text-ink outline-none placeholder:font-normal placeholder:text-faint`}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={(e) => {
                    // Enter on a highlighted suggestion picks the place; don't also submit the form.
                    if (e.key === "Enter" && document.querySelector(".pac-container .pac-item-selected")) {
                        e.preventDefault();
                    }
                }}
            />
        </div>
    );
}
