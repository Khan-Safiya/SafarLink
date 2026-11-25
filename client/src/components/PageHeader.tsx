import AppFooter from "./AppFooter";
import type { ReactNode } from "react";

/**
 * The title row of every app screen: one h1, one plain line under it
 * (the screen's finding or purpose), and at most one primary action on the right.
 */
export default function PageHeader({ title, subtitle, action }: { title: string; subtitle?: ReactNode; action?: ReactNode }) {
    return (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
                <h1 className="text-[30px] font-bold leading-tight tracking-[-0.02em] text-ink sm:text-[34px]">{title}</h1>
                {subtitle && <p className="mt-1.5 max-w-[60ch] text-[15px] text-muted">{subtitle}</p>}
            </div>
            {action && <div className="shrink-0">{action}</div>}
        </div>
    );
}

/** Centred content column used by every app screen (main landmark target for the skip link). */
export function Screen({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
    return (
        <>
            <main id="main" className={`mx-auto w-full ${wide ? "max-w-[1280px]" : "max-w-[1100px]"} px-4 pb-6 pt-6 sm:px-8 lg:pt-9`}>
                {children}
            </main>
            <AppFooter />
        </>
    );
}
