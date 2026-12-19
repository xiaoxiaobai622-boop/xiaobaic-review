'use client'

import { useTranslations } from 'next-intl'
import playerFrame from './ReviewPlayerFrame.module.css'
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
        className={`${embedded ? 'flex min-h-0 flex-1 lg:pr-[2px]' : 'fixed inset-0 lg:px-[2px]'} flex flex-col overflow-hidden bg-background [--card:0_0%_100%] dark:[--card:222_24%_15.75%] lg:gap-[var(--studio-shell-gap)] lg:pb-[2px]`}
        aria-busy="true"
      >
        <span className="sr-only" role="status" aria-live="polite">
          {statusLabel}
        </span>

        <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-border bg-popover px-3 py-2.5 sm:px-4 lg:rounded-[8px] lg:border-b-0 lg:px-4 lg:py-3">
          <div className="flex items-center gap-2.5">
            <div className="skeleton h-7 w-7 rounded-full" />
            <div className="skeleton h-5 w-36 rounded-[6px]" />
          </div>
          <div className="flex items-center gap-2">
            <div className="skeleton h-7 w-20 rounded-[8px]" />
            <div className="skeleton h-7 w-16 rounded-[8px]" />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-popover lg:rounded-[8px]">
          <div className="w-full px-3 py-4 sm:px-6 sm:py-5 lg:px-6 lg:py-5">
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
      </div>
    )
  }

  return (
    <div
      data-review-surface
      data-review-shell
      data-review-media="video"
      className={`flex flex-col bg-background text-foreground select-none ${
        embedded
          ? 'min-h-0 flex-1 overflow-y-auto lg:h-full lg:overflow-hidden lg:gap-[var(--studio-shell-gap)] lg:pr-[2px] lg:pb-[2px]'
          : 'min-h-screen sm:fixed sm:inset-0 sm:overflow-hidden lg:gap-[var(--studio-shell-gap)] lg:pl-[2px] lg:pr-[2px] lg:pb-[2px]'
      }`}
      aria-busy="true"
    >
      <span className="sr-only" role="status" aria-live="polite">
        {statusLabel}
      </span>

      {/* Top ThumbnailReel bar */}
      <header data-review-header className="relative z-20 shrink-0">
        <div
          className="rounded-[8px] px-2 py-1.5 sm:h-[50px] sm:px-4 sm:py-0"
          style={{ backgroundColor: 'hsl(var(--review-chrome, var(--card)))' }}
        >
          <div className="flex h-full items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="skeleton h-7 w-7 rounded-full" />
              <div className="skeleton h-5 w-40 rounded-[6px]" />
              <div className="skeleton hidden h-6 w-14 rounded-[6px] sm:block" />
            </div>
            <div className="flex items-center gap-2">
              <div className="skeleton hidden h-7 w-20 rounded-[8px] sm:block" />
              <div className="skeleton h-7 w-16 rounded-[8px]" />
              <div className="skeleton h-7 w-7 rounded-full" />
            </div>
          </div>
        </div>
      </header>

      {/* Main split workspace: left player card + right comments panel */}
      <div
        data-review-body
        className="flex min-h-0 flex-1 flex-col gap-2 p-2 sm:flex-row sm:gap-2 sm:py-0 sm:pr-0 sm:pl-2 lg:gap-0 lg:p-0"
      >
        <div
          data-review-player-column
          className={`flex min-w-0 flex-col rounded-[8px] bg-[hsl(var(--review-gutter))] lg:bg-card sm:px-[2px] lg:px-[12px] sm:h-full sm:min-h-0 sm:flex-1 sm:pt-[10px] sm:pb-[10px] sm:flex-[2] 2xl:flex-[2.5] ${sizing.column} ${sizing.loading} ${playerFrame.framedColumn}`}
        >
          <div className="flex min-h-0 flex-col lg:h-full">
            <div className="relative w-full lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
              <div
                data-review-video-stage
                data-review-player-surface
                className="relative aspect-video w-full overflow-visible bg-[hsl(var(--review-player-bg))]"
              >
                <div className="skeleton h-full w-full" />
                <div className="relative z-player-controls">
                  <div
                    className="review-video-controls pointer-events-none absolute left-0 right-0 top-full z-30 min-h-0 bg-[hsl(var(--review-controls-bg))]"
                    style={{ borderRadius: '0 0 8px 8px' }}
                  >
                    <div data-testid="video-timeline" className="relative h-8">
                      <div className="h-[6px] w-full bg-[#34363f]" />
                      <div data-testid="annotation-lane" className="absolute inset-x-0 bottom-0 h-[26px] bg-[hsl(var(--review-controls-bg))]" />
                    </div>
                    <div className="flex h-9 items-center justify-between px-3">
                      <div className="flex items-center gap-2">
                        <div className="skeleton h-4 w-20 rounded" />
                        <div className="skeleton h-3.5 w-16 rounded" />
                      </div>
                      <div className="skeleton h-4 w-20 rounded" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div id="review-comment-composer" className={sizing.composer}>
            <div data-comment-composer className="grid flex-shrink-0 grid-rows-[1fr] rounded-[8px]">
              <div className="min-h-0">
                <div className="relative h-[104px] overflow-hidden rounded-[8px] bg-card">
                  <div className="skeleton h-full w-full rounded-[8px]" />
                </div>
              </div>
            </div>
          </div>
        </div>

        <div
          data-comment-panel
          className="hidden max-h-[calc(100vh-56px)] overflow-hidden rounded-[8px] bg-card sm:flex sm:h-full sm:max-h-full sm:w-[350px] sm:flex-none lg:ml-[var(--studio-shell-gap)] lg:w-[390px]"
        >
          <div className="flex h-full w-full min-w-0 flex-col p-3 sm:w-[350px] sm:min-w-[350px] lg:w-[390px] lg:min-w-[390px]">
            <div className="flex gap-2 border-b border-border pb-3">
              <div className="skeleton h-7 flex-1 rounded-[6px]" />
              <div className="skeleton h-7 flex-1 rounded-[6px]" />
            </div>
            <div className="mt-3 space-y-2">
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="skeleton h-16 w-full rounded-[8px]" />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
