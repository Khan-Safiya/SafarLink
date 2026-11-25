import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
    "inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap",
    {
        variants: {
            variant: {
                default: "bg-accent-soft text-accent",
                secondary: "bg-control text-ink",
                destructive: "bg-danger-soft text-danger",
                success: "bg-ok-soft text-ok",
                warning: "bg-warn-soft text-warn",
                outline: "border border-line text-muted",
            },
            size: {
                default: "text-[13px] px-2.5 py-0.5",
                sm: "text-[13px] px-2 py-0.5",
                lg: "text-sm px-3 py-1",
            },
        },
        defaultVariants: {
            variant: "default",
            size: "default",
        },
    }
)

export interface BadgeProps
    extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> { }

function Badge({ className, variant, size, ...props }: BadgeProps) {
    return (
        <div className={cn(badgeVariants({ variant, size }), className)} {...props} />
    )
}

export { Badge, badgeVariants }
