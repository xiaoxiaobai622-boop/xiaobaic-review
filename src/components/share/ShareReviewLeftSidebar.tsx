'use client'

import { ReviewThumbnail, type ThumbnailSource } from '@/components/share/ReviewThumbnail'
import { useEffect, useMemo } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { Check, CheckCircle2, Film, MessageSquare, PanelLeftClose } from 'lucide-react'
import { SharedHover } from '@/components/ui/SharedHover'
import { useRetainedValue } from '@/hooks/usePresence'
import { cn } from '@/lib/utils'
import { countCommentsByLatestVideoName, getLatestVideo } from '@/lib/video-comment-counts'
import ShareReviewMediaDrawer from './ShareReviewMediaDrawer'
import type { ShareCategory } from './ShareRail'

interface ShareReviewLeftSidebarProps {
  open: boolean
  category: ShareCategory | null
  videosByName: Record<string, any[]>
  thumbnailsByName: ReadonlyMap<string, ThumbnailSource>
  activeVideoName: string
  comments?: Array<{ videoId?: string | null }>
  projectId?: string
  shareToken?: string | null
  hasPhotos: boolean
  imageCount: number | null
  onVideoSelect: (videoName: string) => void
  onOpenPhoto: (photoId: string) => void
  onClose: () => void
}

/**
 * 桌面端公开分享审片页的可折叠左侧素材栏（默认收起）：
 * 替换原先点击标题才弹出的悬浮菜单，与顶栏、播放器、批注栏共同组成圆角分块布局。
 */
export default function ShareReviewLeftSidebar({
  open,
  category,
  videosByName,
  thumbnailsByName,
  activeVideoName,
  comments = [],
  projectId,
  shareToken,
  hasPhotos,
  imageCount,
  onVideoSelect,
  onOpenPhoto,
  onClose,
}: ShareReviewLeftSidebarProps) {
  const tShare = useTranslations('share')
  const tc = useTranslations('common')
  const locale = useLocale()
  const retainedCategory = useRetainedValue(open ? (category ?? 'video') : null, 220)
  const activeCategory = open ? (category ?? 'video') : retainedCategory.value

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const videoNames = useMemo(
    () => Object.keys(videosByName).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    [videosByName],
  )

  const commentCountByName = useMemo(
    () => countCommentsByLatestVideoName(videosByName, comments),
    [comments, videosByName],
  )

  const headingLabel = activeCategory === 'images'
    ? tShare('tabImages')
    : activeCategory === 'docs'
      ? tShare('tabDocs')
      : tShare('videos')

  const headingCount = activeCategory === 'images'
    ? imageCount
    : activeCategory === 'docs'
      ? null
      : videoNames.length

  const collapseLabel = locale.startsWith('zh') ? '收起侧栏' : tc('close')

  return (
    <aside
      data-review-left-sidebar
      aria-label={headingLabel}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      className={cn(
        'hidden lg:flex h-full min-h-0 shrink-0 overflow-hidden rounded-[8px] bg-card transition-[width,margin,opacity] duration-200 ease-[cubic-bezier(0.2,0.4,0.1,1)] motion-reduce:transition-none',
        open
          ? 'lg:w-[256px] lg:mr-[var(--studio-shell-gap)] opacity-100'
          : 'lg:w-0 lg:mr-0 opacity-0 pointer-events-none',
      )}
    >
      <div className="flex h-full w-[256px] min-w-[256px] flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3 pb-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-muted-foreground">
              {headingLabel}
            </span>
            {headingCount !== null && (
              <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                {headingCount}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            title={collapseLabel}
            aria-label={collapseLabel}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-foreground/[0.12]"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {activeCategory === 'images' || activeCategory === 'docs' ? (
            <ShareReviewMediaDrawer
              category={activeCategory}
              projectId={projectId}
              shareToken={shareToken}
              hasPhotos={hasPhotos}
              imageCount={imageCount}
              onOpenPhoto={onOpenPhoto}
            />
          ) : activeCategory === 'video' ? (
            <SharedHover radius={6} graceMs={80} className="flex flex-col gap-1">
              {videoNames.map((name) => {
                const videos = videosByName[name]
                const hasApprovedVideo = videos.some((v: any) => v.approved === true)
                const latestVideo = getLatestVideo(videos)
                const latestVersionLabel = latestVideo?.versionLabel || `v${latestVideo?.version || 1}`
                const feedbackCount = commentCountByName.get(name) || 0
                const thumbnailUrl = thumbnailsByName.get(name)
                const isActive = activeVideoName === name

                return (
                  <button
                    key={name}
                    type="button"
                    data-hover-item=""
                    data-hover-active={isActive ? 'true' : undefined}
                    data-video-option
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => onVideoSelect(name)}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-[6px] p-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring [&[data-hover-item]]:hover:bg-transparent',
                      isActive ? 'bg-muted text-foreground' : 'text-foreground',
                    )}
                  >
                    <span className="relative block aspect-video w-[72px] shrink-0 overflow-hidden rounded-[4px] bg-black">
                      {thumbnailUrl ? (
                        <ReviewThumbnail
                          src={thumbnailUrl}
                          alt={name}
                          fill
                          sizes="72px"
                          className="object-contain"
                          draggable={false}
                          unoptimized
                        />
                      ) : (
                        <span className="absolute inset-0 flex items-center justify-center bg-muted">
                          <Film className="h-4 w-4 text-muted-foreground/50" />
                        </span>
                      )}

                      {hasApprovedVideo && (
                        <span className="absolute right-0.5 top-0.5 rounded-full bg-success p-0.5 text-success-foreground">
                          <CheckCircle2 className="h-2.5 w-2.5" />
                        </span>
                      )}

                      <span className="absolute bottom-0.5 right-0.5 rounded bg-white/90 px-1 py-px text-[9px] font-medium text-black shadow-sm">
                        {latestVersionLabel}
                      </span>

                      {isActive && <span className="absolute inset-0 bg-primary/10" />}
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className={cn('block truncate text-[13px] leading-5', isActive ? 'font-semibold' : 'font-normal')}>
                        {name}
                      </span>
                      <span className="mt-1 flex items-center gap-1 text-[11px] leading-4 text-muted-foreground">
                        <MessageSquare className="h-3 w-3" aria-hidden="true" />
                        {tShare('feedbackCount', { count: feedbackCount })}
                      </span>
                    </span>

                    {isActive && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />}
                  </button>
                )
              })}
            </SharedHover>
          ) : null}
        </div>
      </div>
    </aside>
  )
}
