import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from '../../lib/utils'
import { Slot } from "radix-ui"

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 border px-1.5 py-px font-mono text-[11px] uppercase tracking-[0.06em] whitespace-nowrap transition-colors duration-[120ms] ease-out aria-invalid:border-destructive [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-green-wash text-green border-green",
        secondary: "bg-card text-muted-foreground border-border",
        destructive: "bg-background text-destructive border-destructive",
        outline: "bg-transparent text-muted-foreground border-border",
        ghost: "[a&]:hover:bg-card",
        link: "text-foreground underline decoration-brass underline-offset-3 [a&]:hover:decoration-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
