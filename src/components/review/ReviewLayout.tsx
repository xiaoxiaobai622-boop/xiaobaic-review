'use client'

import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { usePresence } from '@/hooks/usePresence'
import playerFrame from './ReviewPlayerFrame.module.css'
import sizing from './ReviewVideoSizing.module.css'

function observeVideoSizes(column: HTMLDivElement) {
  const composer = column.querySelector('#review-comment-composer')
  const controls = column.querySelector('.review-video-controls')
  const header = column.closest('[data-review-shell]')?.querySelector('[data-review-header]')
  const sync = () => {
    const top = header?.getBoundingClientRect().bottom
    const composerHeight = composer?.getBoundingClientRect().height
    const controlsHeight = controls?.getBoundingClientRect().height
    const row = controls?.lastElementChild
    const overflow = !!row && row.scrollWidth > row.clientWidth

    // On phones the player column is content-sized and the panel follows it.
    if (top !== undefined) column.style.setProperty('--video-top', `${top}px`)
    if (composerHeight !== undefined) column.style.setProperty('--measured-composer-height', `${composerHeight}px`)
    if (controlsHeight) column.style.setProperty('--controls-height', `${controlsHeight}px`)
    column.toggleAttribute('data-controls-overflow', overflow)
  }
  sync()
  if (typeof ResizeObserver === 'undefined') return
  // Changing the measured height also resizes both observed widths. Commit
  // once before the next paint, outside the observer's delivery cycle.
  let frame: number | undefined
  const observer = new ResizeObserver(() => {
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      sync()
    })
  })
  for (const element of [header, composer, controls]) {
    if (element) observer.observe(element, { box: 'border-box' })
  }
  return () => {
    observer.disconnect()
    if (frame !== undefined) cancelAnimationFrame(frame)
  }
}

export default function ReviewLayout({
  mediaKind, header, leftSidebar, player, discussion, showDiscussion = false,
  drawerOpen = false, railOffset = false, stageRevision, composerHost = false, empty,
}: {
  mediaKind: 'photo' | 'video'
  header: ReactNode
  leftSidebar?: ReactNode
  player?: ReactNode
  discussion?: ReactNode
  showDiscussion?: boolean
  drawerOpen?: boolean
  railOffset?: boolean
  stageRevision: string | number
  composerHost?: boolean
  empty?: ReactNode
}) {
  const columnRef = useRef<HTMLDivElement>(null)
  const discussionPresence = usePresence(showDiscussion, 200)
  useLayoutEffect(() => {
    const column = columnRef.current
    if (!column) return
    if (mediaKind === 'video') return observeVideoSizes(column)

    // Preserve the photo viewer's existing width and drawer behavior.
    const stage = column.querySelector('[data-review-video-stage]')
    const sync = () => {
      const width = column.getBoundingClientRect().width
      if (width > 0) {
        const maxStageWidth = Math.round(width * 0.82)
        const drawerPadding = Math.min(275, Math.max(0, Math.floor(width - maxStageWidth)))
        column.style.setProperty('--review-stage-max-w', `${maxStageWidth}px`)
        column.style.setProperty('--review-drawer-pl', `${drawerPadding}px`)
      }
      const stageWidth = stage?.getBoundingClientRect().width
      if (stageWidth) column.style.setProperty('--review-video-width', `${stageWidth}px`)
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(column)
    if (stage) observer.observe(stage)
    return () => observer.disconnect()
  }, [mediaKind, stageRevision, showDiscussion, drawerOpen])

  const isStudioVideoShell = railOffset || mediaKind === 'video'

  return <div data-review-surface data-review-shell data-review-media={mediaKind} className={`flex flex-col bg-background ${
    railOffset
      ? 'min-h-0 flex-1 overflow-y-auto lg:h-full lg:overflow-hidden lg:gap-[var(--studio-shell-gap)] lg:pr-[2px] lg:pb-[2px]'
      : mediaKind === 'video'
        ? 'min-h-screen sm:fixed sm:inset-0 sm:overflow-hidden lg:gap-[var(--studio-shell-gap)] lg:pl-[2px] lg:pr-[2px] lg:pb-[2px]'
        : 'min-h-screen sm:fixed sm:inset-0 sm:overflow-hidden'
  }`}>
    {header}
    <div data-review-body className={`flex min-h-0 flex-1 flex-col gap-2 p-2 sm:flex-row ${
      isStudioVideoShell
        ? 'sm:gap-2 sm:py-0 sm:pr-0 sm:pl-2 lg:gap-0 lg:p-0'
        : 'sm:gap-4 sm:py-0 sm:pr-0 sm:pl-4'
    }`}>
      {empty ?? <>
        {leftSidebar}
        <div ref={columnRef} data-review-player-column data-tutorial="video-player" data-video-menu-open={drawerOpen || undefined}
          className={`flex min-w-0 flex-col rounded-[8px] ${
            isStudioVideoShell
              ? 'bg-[hsl(var(--review-gutter))] lg:bg-card sm:px-[2px] lg:px-[12px]'
              : `bg-[hsl(var(--review-gutter))] ${drawerOpen ? 'sm:px-[2px] lg:pl-[var(--review-drawer-pl,275px)] lg:pr-0' : 'sm:px-[2px] lg:px-0'}`
          } sm:h-full sm:min-h-0 sm:flex-1 sm:pt-[10px] sm:pb-[10px] ${showDiscussion ? 'sm:flex-[2] 2xl:flex-[2.5]' : ''} ${mediaKind === 'video' ? `${sizing.column} ${playerFrame.framedColumn}` : ''}`}>
          {player}
          {composerHost && <div id="review-comment-composer" className={mediaKind === 'video'
            ? sizing.composer
            : `pt-[2px] lg:mx-auto lg:mt-auto lg:w-[var(--review-video-width,var(--review-stage-max-w,82%))] ${showDiscussion ? 'min-h-[90px]' : ''}`} />}
        </div>
        {discussion && <div data-comment-panel data-tutorial="comments" aria-hidden={!showDiscussion || undefined} inert={!showDiscussion || undefined}
          className={`max-h-[calc(100vh-56px)] overflow-hidden rounded-[8px] bg-card sm:h-full sm:max-h-full sm:flex-none ${
            showDiscussion
              ? `flex w-full opacity-100 sm:w-[350px] lg:w-[390px]${isStudioVideoShell ? ' lg:ml-[var(--studio-shell-gap)]' : ''}`
              : discussionPresence.mounted
                ? `flex w-full opacity-0 pointer-events-none sm:w-0${isStudioVideoShell ? ' lg:ml-0' : ''}`
                : `hidden opacity-0 sm:flex sm:w-0${isStudioVideoShell ? ' lg:ml-0' : ''}`
          }`}>
          <div className="flex h-full w-full min-w-0 flex-col sm:w-[350px] sm:min-w-[350px] lg:w-[390px] lg:min-w-[390px]">
            <div aria-hidden="true" className={`hidden h-[2px] shrink-0 bg-[hsl(var(--review-gutter))] sm:block${isStudioVideoShell ? ' lg:hidden' : ''}`} />
            {discussion}
          </div>
        </div>}
      </>}
    </div>
  </div>
}
