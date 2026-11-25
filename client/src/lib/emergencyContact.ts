/** The rider's own emergency contact, kept on this device only. */
const KEY = "safarlink.emergencyContact";

export const EMERGENCY_NUMBER = "112"; // India's unified emergency number

export function getEmergencyContact(): string | null {
    try {
        return localStorage.getItem(KEY);
    } catch {
        return null;
    }
}

export function setEmergencyContact(phone: string | null) {
    try {
        if (phone) localStorage.setItem(KEY, phone);
        else localStorage.removeItem(KEY);
    } catch {
        /* storage unavailable: the contact simply isn't remembered */
    }
}

/** Normalise an Indian mobile number to +91XXXXXXXXXX, or null if it isn't one. */
export function toIndianMobile(raw: string): string | null {
    const digits = raw.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
    return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

export function formatIndianMobile(e164: string): string {
    const d = e164.replace(/^\+91/, "");
    return `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
}

export function callNumber(phone: string) {
    window.location.href = `tel:${phone}`;
}
