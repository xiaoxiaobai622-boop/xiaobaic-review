"use client"

import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium ring-offset-background transition-[color,background-color,border-color,box-shadow,transform,opacity] duration-[var(--motion-base)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 cursor-pointer [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "btn-primary hover:opacity-90 shadow-elevation active:shadow-none active:translate-y-px active:transition-none",
        destructive:
          "btn-destructive hover:opacity-90 shadow-elevation active:shadow-none active:translate-y-px active:transition-none",
        success:
          "btn-success hover:opacity-90 shadow-elevation active:shadow-none active:translate-y-px active:transition-none",
        outline:
          "border border-border bg-card hover:bg-foreground/[0.05] hover:text-foreground hover:border-[#c9cbde] dark:hover:bg-foreground/[0.09] dark:hover:border-foreground/20 shadow-elevation-sm active:bg-foreground/[0.09] active:border-[#bfc2d8] dark:active:border-foreground/25 active:shadow-none active:translate-y-px active:transition-none",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80 shadow-elevation-sm active:bg-secondary/70 active:shadow-none active:translate-y-px active:transition-none",
        ghost: "hover:bg-foreground/[0.07] hover:text-foreground dark:hover:bg-foreground/[0.12] active:bg-foreground/[0.12] active:transition-none",
        link: "text-primary underline-offset-4 hover:underline active:opacity-70 active:transition-none",
      },
      size: {
        xs: "h-7 rounded-md px-2 text-xs",
        sm: "h-9 rounded-lg px-3 text-xs",
        default: "h-10 px-4 py-2",
        lg: "h-11 rounded-lg px-8 text-base",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
