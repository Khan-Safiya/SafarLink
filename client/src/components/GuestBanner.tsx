import { useUser } from "@clerk/clerk-react";

export default function GuestBanner() {
    const { user } = useUser();
    if (user?.publicMetadata?.guest !== true) return null;
    return (
        <div role="status" className="border-b border-line bg-control px-4 py-2 text-center text-[13px] font-medium text-ink">
            Demo account: it and everything you add (rides, reports, feedback) are deleted after 24 hours.
        </div>
    );
}
