'use client'

import { useTranslations } from 'next-intl'
import sizing from './ReviewVideoSizing.module.css'

export function ReviewWorkspaceSkeleton({
  mode = 'player',
  label,
  embedded = false,
}: {
  mode?: 'player' | 'grid'
  label?: string
  /** 分享页已经有 ShareShell：骨架只填内容列，不再自己 fixed 到视口。 */
  embedded?: boolean
}) {
  const tc = useTranslations('common')
  const statusLabel = label || tc('loading')

  if (mode === 'grid') {
    return (
      <div
        data-review-surface
        className={`${embedded ? 'flex min-h-0 flex-1' : 'fixed inset-0'} flex flex-col overflow-hidden bg-background`}
        aria-busy="true"
      >
        <span className="sr-only" role="status" aria-live="polite">
          {statusLabel}
        </span>

        <div className="flex items-center justify-between gap-2 border-b border-border bg-background px-3 py-2 sm:px-4">
          <div className="flex items-center gap-2">
            <div className="skeleton h-7 w-7 rounded-full" />
            <div className="skeleton h-4 w-24 rounded" />
          </div>
          <div className="flex items-center gap-2">
            <div className="skeleton h-8 w-20 rounded-[8px]" />
            <div className="skeleton h-8 w-16 rounded-[8px]" />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8">
          <div className="mx-auto mb-6 skeleton h-9 w-56 rounded-lg" />
          <div className="skeleton-group grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {Array.from({ length: 6 }).map((_, index) => (
              <div
                key={index}
                className="overflow-hidden rounded-xl border border-border bg-card"
              >
                <div className="skeleton aspect-video w-full" />
                <div className="space-y-2 p-3">
                  <div className="skeleton h-4 w-3/4 rounded" />
                  <div className="skeleton h-3 w-1/3 rounded" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div
      data-review-surface
      className={`${embedded ? 'flex min-h-0 flex-1 lg:fixed lg:inset-0' : 'flex h-dvh'} flex-col overflow-hidden bg-[hsl(var(--review-shell))] text-foreground select-none`}
      aria-busy="true"
    >
      <span className="sr-only" role="status" aria-live="polite">
        {statusLabel}
      </span>

      {/* Top ThumbnailReel bar */}
      <div className={`flex ${embedded ? 'h-[50px]' : 'h-[52px]'} shrink-0 items-center justify-between gap-3 px-3 sm:px-4`}>
        <div className="skeleton h-8 w-36 rounded-[8px]" />
        <div className="skeleton hidden h-8 w-44 rounded-[8px] md:block" />
        <div className="flex items-center gap-2">
          <div className="skeleton h-7 w-20 rounded-[8px]" />
          <div className="skeleton h-7 w-16 rounded-[8px]" />
          <div className="skeleton h-7 w-7 rounded-full" />
        </div>
      </div>

      {/* Main split workspace: left player gutter + right comments panel */}
      <div className={`flex min-h-0 flex-1 flex-col gap-2 p-2 sm:flex-row sm:gap-4 sm:py-0 sm:pr-0 sm:pl-4 ${embedded ? 'lg:ml-[56px]' : ''}`}>
        {/* Match the player's top edge despite the different placeholder header heights. */}
        <div className={`${sizing.column} ${sizing.loading} flex min-w-0 flex-1 flex-col rounded-[8px] bg-[hsl(var(--review-gutter))] sm:h-full sm:min-h-0 sm:flex-[2] sm:px-[2px] sm:pb-[10px] lg:px-0 2xl:flex-[2.5] ${embedded ? 'pt-[27px] sm:pt-[10px]' : 'pt-[25px] sm:pt-[8px]'}`}>
          <div>
            <div className="skeleton aspect-video w-full rounded-[8px]" />
            <div className="flex h-[var(--controls-height)] items-center gap-3">
              <div className="skeleton h-8 w-8 rounded-full" />
              <div className="skeleton h-1.5 flex-1 rounded-full" />
              <div className="skeleton h-4 w-16 rounded" />
            </div>
            <div className="mt-[16px] skeleton h-[104px] w-full rounded-[8px]" />
          </div>
        </div>

        <div className="hidden sm:flex sm:h-full sm:w-[350px] sm:shrink-0 sm:flex-col rounded-[8px] bg-card p-3 lg:w-[390px]">
          <div className="flex gap-2 border-b border-border pb-3">
            <div className="skeleton h-7 w-16 rounded-[6px]" />
            <div className="skeleton h-7 w-16 rounded-[6px]" />
          </div>
          <div className="mt-3 space-y-3">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="skeleton h-16 w-full rounded-[8px]" />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
