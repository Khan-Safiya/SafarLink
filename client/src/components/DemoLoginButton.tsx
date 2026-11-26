import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSignIn } from "@clerk/clerk-react";
import { DEMO_MODE } from "../config";
import { requestGuestTicket } from "../api/demo";

export default function DemoLoginButton({ className = "" }: { className?: string }) {
    const { isLoaded, signIn, setActive } = useSignIn();
    const navigate = useNavigate();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    if (!DEMO_MODE) return null;

    const start = async () => {
        if (!isLoaded || pending) return;
        setPending(true);
        setError(null);
        try {
            const ticket = await requestGuestTicket();
            const res = await signIn.create({ strategy: "ticket", ticket });
            if (res.status !== "complete" || !res.createdSessionId) throw new Error("Demo login failed");
            await setActive({ session: res.createdSessionId });
            navigate("/dashboard");
        } catch (e) {
            setError(e instanceof Error ? e.message : "Demo login failed");
            setPending(false);
        }
    };

    return (
        <div className={className}>
            <button
                type="button"
                onClick={start}
                disabled={!isLoaded || pending}
                className="flex h-12 items-center justify-center rounded-full border border-line bg-raised px-6 text-[16px] font-semibold text-ink transition-colors hover:bg-control disabled:opacity-60"
            >
                {pending ? "Signing you in…" : "Try the demo"}
            </button>
            {error && (
                <p role="alert" className="mt-2 text-[14px] text-danger">{error}</p>
            )}
        </div>
    );
}
