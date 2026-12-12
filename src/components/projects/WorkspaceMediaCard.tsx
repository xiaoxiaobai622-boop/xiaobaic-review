'use client'

import type { ComponentProps, DragEventHandler, ReactNode } from 'react'
import { Check } from 'lucide-react'
import { useTranslations } from 'next-intl'
import Link from 'next/link'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { VideoReviewStatusControl } from '@/components/VideoReviewStatusSelect'
import FrameioMetaTooltip from './FrameioMetaTooltip'
import { cn } from '@/lib/utils'
import { isEditableContextTarget } from '@/lib/context-menu'
import { VIDEO_REVIEW_STATUS_OPTIONS, type VideoReviewStatus } from '@/lib/video-review-status'
import styles from '@/components/VideoGridCard.module.css'

export function WorkspaceMediaCard({ grid, selected, kind, className, onMouseDown, ...props }: ComponentProps<typeof Card> & {
  grid: boolean
  selected: boolean
  kind: 'video' | 'photo'
}) {
  return <Card data-workspace-media-card={kind} data-video-card={kind === 'video' || undefined} data-card-context
    onMouseDown={event => {
      // Let the menu take focus. Native right-button focus scrolls links that are partially offscreen.
      if (event.button === 2 && !isEditableContextTarget(event.target)) event.preventDefault()
      onMouseDown?.(event)
    }}
    className={cn('group relative', grid && styles.card, grid && selected && styles.cardSelected,
      !grid && selected && 'border-primary ring-1 ring-primary shadow-elevation-lg', className)} {...props} />
}

export function WorkspaceMediaCardHeader({ grid, selected, href, className, children, ...props }: ComponentProps<typeof CardHeader> & {
  grid: boolean
  selected: boolean
  href?: string
}) {
  return <CardHeader data-selected={selected || undefined} role={href ? undefined : 'button'} tabIndex={href ? undefined : 0}
    className={cn('relative cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset',
      grid ? styles.header : 'flex flex-row items-center justify-between space-y-0 py-3 px-3 hover:bg-accent/50 active:bg-accent transition-colors sm:px-6', className)}
    {...props}>{children}</CardHeader>
}

export function WorkspaceMediaSelection({ grid, selected, selectionMode, label, onToggle }: {
  grid: boolean
  selected: boolean
  selectionMode?: boolean
  label: string
  onToggle: () => void
}) {
  return <button type="button" data-media-selection aria-label={label} aria-pressed={selected}
    className={cn('absolute z-20 flex items-center justify-center text-white transition-[opacity,background-color,border-color,color,transform] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
      grid ? styles.checkbox : 'left-3 top-3 h-5 w-5 rounded-[4px] border border-white/80 bg-black/25 shadow-sm scale-100 opacity-100',
      selected && (grid ? styles.checkboxSelected : 'border-primary bg-primary text-primary-foreground'),
      !grid && !selected && (selectionMode ? 'border-muted-foreground/55 text-transparent' : 'border-white/80 text-transparent'))}
    onClick={event => { event.stopPropagation(); onToggle() }}>
    <Check className={grid ? 'h-3 w-3' : 'h-3.5 w-3.5'} strokeWidth={3} aria-hidden="true" />
  </button>
}

export function WorkspaceMediaCardBody({ grid, children }: { grid: boolean; children: ReactNode }) {
  return <div className={cn('relative flex min-w-0 flex-1', grid ? 'flex-col items-stretch' : 'items-center gap-3')}>{children}</div>
}

export function WorkspaceMediaThumbnail({ grid, aspect, name, source, cover, commentCount, badge, fallback, href, draggable, onDragStart }: {
  grid: boolean
  aspect: number | string
  name: string
  source?: string
  cover: boolean
  commentCount: number
  badge?: ReactNode
  fallback: ReactNode
  href?: string
  draggable?: boolean
  onDragStart?: DragEventHandler<HTMLElement>
}) {
  const className = cn('relative flex shrink-0 cursor-pointer items-center justify-center',
    grid ? styles.thumb : 'h-12 w-20 overflow-hidden rounded-md border border-border bg-black')
  const style = grid ? { aspectRatio: String(aspect) } : undefined
  const contents = <>
    {source ? (
      // eslint-disable-next-line @next/next/no-img-element -- the signed thumbnail is already optimized.
      <img src={source} alt={href ? '' : name} draggable={draggable} onDragStart={onDragStart} loading="lazy"
        className={cn(grid ? 'absolute inset-0 h-full w-full object-center' : 'h-12 w-20 rounded-md', cover ? 'object-cover' : 'object-contain')} />
    ) : fallback}
    {grid && commentCount > 0 && <span className={styles.commentCount}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true">
        <path d="M8 2.667a5.333 5.333 0 0 0-4.659 7.925l-.663 2.375a.288.288 0 0 0 .355.355l2.376-.663A5.333 5.333 0 1 0 8 2.666Z" stroke="currentColor" strokeMiterlimit="10" strokeLinejoin="round" />
        <circle cx="5.833" cy="8" r=".667" fill="currentColor" /><circle cx="8" cy="8" r=".667" fill="currentColor" /><circle cx="10.167" cy="8" r=".667" fill="currentColor" />
      </svg>
      {commentCount}
    </span>}
    {grid && badge && <span className={styles.duration}>{badge}</span>}
  </>
  return href
    ? <Link href={href} prefetch={false} draggable={false} className={className} style={style} aria-label={name} data-media-primary>{contents}</Link>
    : <div data-media-thumbnail className={className} style={style} draggable={!source && draggable} onDragStart={source ? undefined : onDragStart}>{contents}</div>
}

export function WorkspaceMediaDetails({ grid, lines, children, meta }: {
  grid: boolean
  lines: 1 | 2
  children: ReactNode
  meta?: ReactNode
}) {
  return <div data-media-details className={cn('min-w-0', grid ? styles.details : 'flex-1')} data-lines={grid ? lines : undefined}>
    <div className={grid ? styles.nameRow : 'flex flex-wrap items-center gap-2'}>{children}</div>
    {meta}
  </div>
}

export function WorkspaceMediaTitle({ grid, lines, className, ...props }: ComponentProps<typeof CardTitle> & { grid: boolean; lines: 1 | 2 }) {
  return <CardTitle className={cn('min-w-0', grid ? cn(styles.name, lines === 2 && styles.nameClamp2) : 'text-lg', className)} {...props} />
}

export function WorkspaceMediaMeta({ title, children }: { title: string; children: ReactNode }) {
  return <div className={styles.metaRow} data-media-meta>
    <FrameioMetaTooltip title={title} className={styles.meta}>{children}</FrameioMetaTooltip>
  </div>
}

export function WorkspaceMediaListMeta({ children }: { children: ReactNode }) {
  return <p className="mt-1 flex w-full min-w-0 items-center gap-4 text-sm text-muted-foreground">{children}</p>
}

export function WorkspaceMediaVersion({ children }: { children: ReactNode }) {
  return <span className="shrink-0 whitespace-nowrap font-medium">{children}</span>
}

export function WorkspaceMediaMore({ grid, open, label, onClick }: {
  grid: boolean
  open: boolean
  label: string
  onClick: NonNullable<ComponentProps<'button'>['onClick']>
}) {
  return <div className={cn('relative shrink-0', open ? 'z-[70]' : 'z-10', grid && styles.action)}>
    <button type="button" data-media-more className={cn('flex scroll-mb-16 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
      grid ? 'h-6 w-6' : 'h-7 w-7')} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open}
      onClick={event => { event.stopPropagation(); onClick(event) }}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true">
        <path fillRule="evenodd" clipRule="evenodd" d="M13 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM9.5 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Zm-5 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z" fill="currentColor" />
      </svg>
    </button>
  </div>
}

export function WorkspaceMediaStatus({ status, loading, disabled, onChange }: {
  status: VideoReviewStatus | null
  loading?: boolean
  disabled?: boolean
  onChange: (status: VideoReviewStatus | null) => void
}) {
  const t = useTranslations('videos')
  const common = useTranslations('common')
  const option = VIDEO_REVIEW_STATUS_OPTIONS.find(item => item.value === status)
  return <div data-media-status className={styles.statusField} onClick={event => event.stopPropagation()}>
    <div className={styles.statusBox}>
      <svg className={styles.statusIcon} width="16" height="16" viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true">
        <path d="M10.807 7.251A.75.75 0 0 0 10.249 6H5.751a.75.75 0 0 0-.557 1.252l2.246 2.5a.75.75 0 0 0 1.115 0l2.246-2.5Z" fill="currentColor" />
        <path fillRule="evenodd" clipRule="evenodd" d="M2 3.75C2 2.784 2.784 2 3.75 2h8.5c.966 0 1.75.784 1.75 1.75v8.5c0 .966-.784 1.75-1.75 1.75h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5Zm1.75-.25a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-8.5a.25.25 0 0 0-.25-.25h-8.5Z" fill="currentColor" />
      </svg>
      <div className={styles.statusLabel}>{common('status')}</div>
      <div className={styles.statusContent}>
        {option && <span className="flex min-w-0 items-center gap-1 text-[13px] font-[420] leading-5 text-foreground">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: option.dotColor }} aria-hidden="true" />
          <span className="truncate">{t(option.labelKey)}</span>
        </span>}
        <VideoReviewStatusControl value={status} loading={loading} disabled={disabled} hideEmptyLabel overlay onValueChange={onChange} />
      </div>
    </div>
  </div>
}
