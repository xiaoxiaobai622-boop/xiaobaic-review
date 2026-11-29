"use client"

import * as React from "react"
import { ChevronDown } from "lucide-react"

import { cn } from "@/lib/utils"
import { usePresence } from "@/hooks/usePresence"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

export interface CollapsibleSectionProps {
  title: React.ReactNode
  description?: React.ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
  children: React.ReactNode
  className?: string
  headerClassName?: string
  contentClassName?: string
  iconClassName?: string
  /** When false, section is always open with no toggle chevron. Default true. */
  collapsible?: boolean
}

export function CollapsibleSection({
  title,
  description,
  open,
  onOpenChange,
  children,
  className,
  headerClassName,
  contentClassName,
  iconClassName,
  collapsible = true,
}: CollapsibleSectionProps) {
  const contentId = React.useId()
  const isOpen = collapsible ? open : true
  const presence = usePresence(isOpen, 210)

  function toggle() {
    if (collapsible) onOpenChange(!open)
  }

  return (
    <Card className={className}>
      <CardHeader
        role={collapsible ? "button" : undefined}
        tabIndex={collapsible ? 0 : undefined}
        aria-expanded={collapsible ? isOpen : undefined}
        aria-controls={collapsible ? contentId : undefined}
        className={cn(collapsible && "cursor-pointer hover:bg-foreground/[0.04] dark:hover:bg-foreground/[0.08] transition-colors", headerClassName)}
        onClick={collapsible ? toggle : undefined}
        onKeyDown={collapsible ? (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            toggle()
          }
        } : undefined}
      >
        <div className="flex items-center justify-between">
          <div>
            <CardTitle>{title}</CardTitle>
            {description ? <CardDescription>{description}</CardDescription> : null}
          </div>
          {collapsible && (
            <ChevronDown
              className={cn(
                "w-5 h-5 text-muted-foreground flex-shrink-0 transition-transform duration-200 ease-out",
                !isOpen && "-rotate-90",
                iconClassName
              )}
            />
          )}
        </div>
      </CardHeader>

      {collapsible ? (
        presence.mounted && (
          <div
            aria-hidden={!isOpen || undefined}
            inert={!isOpen || undefined}
            className={cn(
              "grid transition-[grid-template-rows,opacity] duration-200 ease-out",
              isOpen && presence.state === "open"
                ? "grid-rows-[1fr] opacity-100"
                : "grid-rows-[0fr] opacity-0 pointer-events-none"
            )}
          >
            <div className="overflow-hidden">
              <CardContent id={contentId} className={contentClassName}>
                {children}
              </CardContent>
            </div>
          </div>
        )
      ) : (
        <CardContent id={contentId} className={contentClassName}>
          {children}
        </CardContent>
      )}
    </Card>
  )
}

