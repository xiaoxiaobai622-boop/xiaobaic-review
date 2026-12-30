'use client'

import { memo, useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { useTranslations } from 'next-intl'
import { Comment } from '@prisma/client'
import { Play, Pause, Volume2, VolumeX, Maximize, Minimize, SkipBack, SkipForward, Repeat, Check, ChevronRight, Gauge, Settings, Frame, Smartphone, Keyboard, Snowflake } from 'lucide-react'
import { getUserColor } from '@/lib/utils'
import { timecodeToSeconds, timecodeToSeekSeconds } from '@/lib/timecode'
import { formatTimeDisplay } from '@/lib/time-format'
import { useTimeFormat } from '@/hooks/useTimeFormat'
import TimeFormatSwitch from './TimeFormatSwitch'
import { InitialsAvatar } from '@/components/InitialsAvatar'
import TimelineHoverPreview from './TimelineHoverPreview'
import { SharedHover } from '@/components/ui/SharedHover'
import motion from '@/components/ui/surface-motion.module.css'
import { usePresence, useRetainedValue } from '@/hooks/usePresence'
import { useMediaPosition } from '@/hooks/useMediaPosition'
import { local1080MenuState } from '@/lib/playback-quality'
import { GUIDE_ASPECT_OPTIONS, type GuideAspect } from '@/lib/player-guides'
import { PLATFORM_PREVIEW_OPTIONS, platformLabel, type PreviewPlatform } from '@/lib/platform-preview'
import { useWinterSnowEnabled } from './WinterFrostOverlay'

type CommentWithReplies = Comment & {
  replies?: Comment[]
}

interface CustomVideoControlsProps {
  videoRef: React.RefObject<HTMLVideoElement | null>
  previewVideoUrl?: string | null
  videoDuration: number
  currentTime: number
  isPlaying: boolean
  volume: number
  isMuted: boolean
  isFullscreen: boolean
  onPlayPause: () => void
  onSeek: (time: number, resume?: boolean) => void
  onVolumeChange: (volume: number) => void
  onToggleMute: () => void
  onToggleFullscreen: () => void
  onFrameStep: (direction: 'forward' | 'backward') => void
  isLooping: boolean
  onToggleLoop: () => void
  sourceQualityAvailable?: boolean
  isSourceQuality?: boolean
  onToggleSourceQuality?: () => void
  hd1080PlanLocked?: boolean
  sourceQualityPlanLocked?: boolean
  onRestrictedQuality?: (feature: 'hd_1080_playback' | 'source_quality_playback') => void
  /** Background 1080p MP4 state. Undefined = payload has no local-1080 data (share links). */
  local1080Status?: string | null
  is720Available?: boolean
  is1080Available?: boolean
  local1080Label?: string
  playbackSpeed?: number
  onPlaybackSpeedChange?: (speed: number) => void
  guideAspect?: GuideAspect
  onGuideAspectChange?: (aspect: GuideAspect) => void
  guideMaskVisible?: boolean
  onToggleGuideMask?: () => void
  previewPlatform?: PreviewPlatform
  onPreviewPlatformChange?: (platform: PreviewPlatform) => void
  currentQuality?: '720p' | '1080p' | '2160p'
  onSelectQuality?: (quality: '720p' | '1080p') => void
  comments?: CommentWithReplies[]
  videoFps?: number
  videoId?: string
  isAdmin?: boolean
  onMarkerClick?: (commentId: string) => void // Callback when a timeline marker is clicked
  pendingRangeStart?: number | null
  pendingRangeEnd?: number | null
  isSelectingRange?: boolean
  onRangeStartChange?: (time: number) => void
  onRangeEndChange?: (time: number) => void
  surfaceClassName?: string
}

const TIMELINE_SEEK_DEBOUNCE_MS = 140

// Color map for marker backgrounds - IDENTICAL to InitialsAvatar component
const COLOR_MAP: Record<string, { bg: string; ring: string; text: string }> = {
  'border-gray-500': {
    bg: 'bg-gray-500/20 dark:bg-gray-500/30',
    ring: 'ring-gray-500/30',
    text: 'text-gray-700 dark:text-gray-100',
  },
  'border-red-500': {
    bg: 'bg-red-500/20 dark:bg-red-500/30',
    ring: 'ring-red-500/30',
    text: 'text-red-700 dark:text-red-100',
  },
  'border-orange-500': {
    bg: 'bg-orange-500/20 dark:bg-orange-500/30',
    ring: 'ring-orange-500/30',
    text: 'text-orange-700 dark:text-orange-100',
  },
  'border-amber-500': {
    bg: 'bg-amber-500/20 dark:bg-amber-500/30',
    ring: 'ring-amber-500/30',
    text: 'text-amber-800 dark:text-amber-100',
  },
  'border-yellow-400': {
    bg: 'bg-yellow-400/25 dark:bg-yellow-400/30',
    ring: 'ring-yellow-400/30',
    text: 'text-yellow-900 dark:text-yellow-100',
  },
  'border-lime-500': {
    bg: 'bg-lime-500/20 dark:bg-lime-500/30',
    ring: 'ring-lime-500/30',
    text: 'text-lime-800 dark:text-lime-100',
  },
  'border-green-500': {
    bg: 'bg-green-500/20 dark:bg-green-500/30',
    ring: 'ring-green-500/30',
    text: 'text-green-800 dark:text-green-100',
  },
  'border-emerald-500': {
    bg: 'bg-emerald-500/20 dark:bg-emerald-500/30',
    ring: 'ring-emerald-500/30',
    text: 'text-emerald-800 dark:text-emerald-100',
  },
  'border-pink-500': {
    bg: 'bg-pink-500/20 dark:bg-pink-500/30',
    ring: 'ring-pink-500/30',
    text: 'text-pink-800 dark:text-pink-100',
  },
  'border-rose-500': {
    bg: 'bg-rose-500/20 dark:bg-rose-500/30',
    ring: 'ring-rose-500/30',
    text: 'text-rose-800 dark:text-rose-100',
  },
  'border-fuchsia-500': {
    bg: 'bg-fuchsia-500/20 dark:bg-fuchsia-500/30',
    ring: 'ring-fuchsia-500/30',
    text: 'text-fuchsia-800 dark:text-fuchsia-100',
  },
  'border-teal-500': {
    bg: 'bg-teal-500/20 dark:bg-teal-500/30',
    ring: 'ring-teal-500/30',
    text: 'text-teal-800 dark:text-teal-100',
  },
  'border-cyan-500': {
    bg: 'bg-cyan-500/20 dark:bg-cyan-500/30',
    ring: 'ring-cyan-500/30',
    text: 'text-cyan-800 dark:text-cyan-100',
  },
  'border-sky-500': {
    bg: 'bg-sky-500/20 dark:bg-sky-500/30',
    ring: 'ring-sky-500/30',
    text: 'text-sky-800 dark:text-sky-100',
  },
  'border-blue-500': {
    bg: 'bg-blue-500/20 dark:bg-blue-500/30',
    ring: 'ring-blue-500/30',
    text: 'text-blue-800 dark:text-blue-100',
  },
  'border-indigo-500': {
    bg: 'bg-indigo-500/20 dark:bg-indigo-500/30',
    ring: 'ring-indigo-500/30',
    text: 'text-indigo-800 dark:text-indigo-100',
  },
  'border-violet-500': {
    bg: 'bg-violet-500/20 dark:bg-violet-500/30',
    ring: 'ring-violet-500/30',
    text: 'text-violet-800 dark:text-violet-100',
  },
  'border-purple-500': {
    bg: 'bg-purple-500/20 dark:bg-purple-500/30',
    ring: 'ring-purple-500/30',
    text: 'text-purple-800 dark:text-purple-100',
  },
  'border-red-600': {
    bg: 'bg-red-600/20 dark:bg-red-600/30',
    ring: 'ring-red-600/30',
    text: 'text-red-900 dark:text-red-100',
  },
  'border-orange-600': {
    bg: 'bg-orange-600/20 dark:bg-orange-600/30',
    ring: 'ring-orange-600/30',
    text: 'text-orange-900 dark:text-orange-100',
  },
  'border-yellow-500': {
    bg: 'bg-yellow-500/25 dark:bg-yellow-500/30',
    ring: 'ring-yellow-500/30',
    text: 'text-yellow-900 dark:text-yellow-100',
  },
  // Sender palette (darker, earth tones)
  'border-amber-700': {
    bg: 'bg-amber-700/15 dark:bg-amber-700/30',
    ring: 'ring-amber-600/30',
    text: 'text-amber-900 dark:text-amber-50',
  },
  'border-orange-800': {
    bg: 'bg-orange-800/15 dark:bg-orange-800/30',
    ring: 'ring-orange-700/30',
    text: 'text-orange-950 dark:text-orange-50',
  },
  'border-stone-600': {
    bg: 'bg-stone-600/15 dark:bg-stone-600/30',
    ring: 'ring-stone-500/30',
    text: 'text-stone-900 dark:text-stone-50',
  },
  'border-yellow-700': {
    bg: 'bg-yellow-700/15 dark:bg-yellow-700/30',
    ring: 'ring-yellow-600/30',
    text: 'text-yellow-950 dark:text-yellow-50',
  },
  'border-lime-700': {
    bg: 'bg-lime-700/15 dark:bg-lime-700/30',
    ring: 'ring-lime-600/30',
    text: 'text-lime-950 dark:text-lime-50',
  },
  'border-green-700': {
    bg: 'bg-green-700/15 dark:bg-green-700/30',
    ring: 'ring-green-600/30',
    text: 'text-green-950 dark:text-green-50',
  },
  'border-emerald-800': {
    bg: 'bg-emerald-800/15 dark:bg-emerald-800/30',
    ring: 'ring-emerald-700/30',
    text: 'text-emerald-950 dark:text-emerald-50',
  },
  'border-teal-800': {
    bg: 'bg-teal-800/15 dark:bg-teal-800/30',
    ring: 'ring-teal-700/30',
    text: 'text-teal-950 dark:text-teal-50',
  },
  'border-slate-600': {
    bg: 'bg-slate-600/15 dark:bg-slate-600/30',
    ring: 'ring-slate-500/30',
    text: 'text-slate-900 dark:text-slate-50',
  },
  'border-zinc-600': {
    bg: 'bg-zinc-600/15 dark:bg-zinc-600/30',
    ring: 'ring-zinc-500/30',
    text: 'text-zinc-900 dark:text-zinc-50',
  },
  'border-amber-800': {
    bg: 'bg-amber-800/15 dark:bg-amber-800/30',
    ring: 'ring-amber-700/30',
    text: 'text-amber-950 dark:text-amber-50',
  },
  'border-yellow-800': {
    bg: 'bg-yellow-800/15 dark:bg-yellow-800/30',
    ring: 'ring-yellow-700/30',
    text: 'text-yellow-950 dark:text-yellow-50',
  },
  'border-lime-800': {
    bg: 'bg-lime-800/15 dark:bg-lime-800/30',
    ring: 'ring-lime-700/30',
    text: 'text-lime-950 dark:text-lime-50',
  },
  'border-green-800': {
    bg: 'bg-green-800/15 dark:bg-green-800/30',
    ring: 'ring-green-700/30',
    text: 'text-green-950 dark:text-green-50',
  },
  'border-teal-700': {
    bg: 'bg-teal-700/15 dark:bg-teal-700/30',
    ring: 'ring-teal-600/30',
    text: 'text-teal-950 dark:text-teal-50',
  },
  'border-cyan-800': {
    bg: 'bg-cyan-800/15 dark:bg-cyan-800/30',
    ring: 'ring-cyan-700/30',
    text: 'text-cyan-950 dark:text-cyan-50',
  },
  'border-stone-700': {
    bg: 'bg-stone-700/15 dark:bg-stone-700/30',
    ring: 'ring-stone-600/30',
    text: 'text-stone-950 dark:text-stone-50',
  },
  'border-slate-700': {
    bg: 'bg-slate-700/15 dark:bg-slate-700/30',
    ring: 'ring-slate-600/30',
    text: 'text-slate-950 dark:text-slate-50',
  },
  'border-neutral-600': {
    bg: 'bg-neutral-600/15 dark:bg-neutral-600/30',
    ring: 'ring-neutral-500/30',
    text: 'text-neutral-900 dark:text-neutral-50',
  },
  'border-orange-900': {
    bg: 'bg-orange-900/15 dark:bg-orange-900/30',
    ring: 'ring-orange-800/30',
    text: 'text-orange-950 dark:text-orange-50',
  },
}

interface MarkerData {
  id: string
  timestamp: number
  authorName: string | null
  avatarUrl: string | null
  isInternal: boolean
  colorKey: string
  content: string
  position: number
}

interface RangeBarData {
  id: string
  startPosition: number
  endPosition: number
  colorKey: string
}

interface TimelineMarkersProps {
  groups: MarkerData[][]
  hoveredMarkerId: string | null
  isDragging: boolean
  fps: number
  duration: number
  onMarkerClick: (marker: MarkerData, event: React.MouseEvent<HTMLButtonElement>) => void
  onMarkerTouchEnd: (marker: MarkerData, event: React.TouchEvent<HTMLButtonElement>) => void
  onMarkerMouseEnter: (markerId: string) => void
  onMarkerMouseLeave: () => void
  onMarkerTouchStart: (markerId: string, event: React.TouchEvent<HTMLButtonElement>) => void
}

interface TimelineRangeBarsProps {
  bars: RangeBarData[]
}

const TimelineRangeBars = memo(function TimelineRangeBars({ bars }: TimelineRangeBarsProps) {
  if (bars.length === 0) return null

  return (
    <>
      {bars.map((bar) => {
        const width = bar.endPosition - bar.startPosition
        return (
          <div
            data-testid="comment-range-line"
            key={`range-${bar.id}`}
            className="pointer-events-none absolute top-[19px] h-[3px] -translate-y-1/2 bg-sky-400/85"
            style={{
              left: `${bar.startPosition}%`,
              width: `${Math.max(width, 0.5)}%`,
            }}
          />
        )
      })}
    </>
  )
})

function getTooltipAlignment(position: number): string {
  if (position < 20) return 'left-0'
  if (position > 80) return 'right-0'
  return 'left-1/2 -translate-x-1/2'
}

/**
 * Comment markers are independent of playback position. Keeping them in a
 * memoized subtree prevents the complete marker/tooltip DOM from being
 * reconciled on every `timeupdate` tick.
 */
const TimelineMarkers = memo(function TimelineMarkers({
  groups,
  hoveredMarkerId,
  isDragging,
  fps,
  duration,
  onMarkerClick,
  onMarkerTouchEnd,
  onMarkerMouseEnter,
  onMarkerMouseLeave,
  onMarkerTouchStart,
}: TimelineMarkersProps) {
  const t = useTranslations('controls')
  const tComments = useTranslations('comments')
  const format = useTimeFormat()

  if (groups.length === 0) return null

  return (
    <>
      {groups.map((group) => {
        const primaryMarker = group[0]
        const isHovered = group.some((marker) => marker.id === hoveredMarkerId)
        const isStacked = group.length > 1

        return (
          <div
            key={primaryMarker.id}
            className={`absolute z-30 -translate-y-1/2 ${isDragging ? 'pointer-events-none' : 'pointer-events-auto'}`}
            style={{
              left: `${primaryMarker.position}%`,
              top: '19px',
              transform: 'translateX(-50%) translateY(-50%)',
            }}
          >
            <button
              type="button"
              data-testid="comment-marker"
              onClick={(event) => onMarkerClick(primaryMarker, event)}
              onTouchEnd={(event) => onMarkerTouchEnd(primaryMarker, event)}
              onMouseEnter={() => onMarkerMouseEnter(primaryMarker.id)}
              onMouseLeave={onMarkerMouseLeave}
              onTouchStart={(event) => onMarkerTouchStart(primaryMarker.id, event)}
              className={`
                relative flex items-center justify-center
                h-5 w-5 min-h-5 min-w-5 shrink-0
                rounded-full select-none
                transition-[filter,box-shadow] duration-150 ease-out
                hover:brightness-105
                focus:outline-none focus-visible:ring-2 focus-visible:ring-white
                ${isHovered ? 'ring-2 ring-primary/70 shadow-md z-30' : 'z-10'}
              `}
              aria-label={`Comment by ${primaryMarker.authorName || tComments('anonymous')} at ${formatTimeDisplay(primaryMarker.timestamp, fps, duration, format)}`}
            >
              <InitialsAvatar
                name={primaryMarker.authorName}
                src={primaryMarker.avatarUrl}
                size="xs"
                variant="comment"
                isInternal={primaryMarker.isInternal}
                className="pointer-events-none h-5 w-5 min-h-5 min-w-5 max-h-5 max-w-5 text-[9px]"
              />

              {isStacked && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-0.5 bg-foreground text-background text-[8px] font-bold rounded-full flex items-center justify-center shadow-md">
                  {group.length}
                </span>
              )}
            </button>

            {isHovered && (
              <div
                className={`
                  absolute bottom-full mb-2 ${getTooltipAlignment(primaryMarker.position)}
                  bg-black/95 text-white backdrop-blur-sm
                  rounded-lg shadow-2xl
                  p-2 w-[180px] sm:w-[220px] max-w-[calc(100vw-2rem)]
                  z-50
                  animate-in fade-in-0 slide-in-from-bottom-1 duration-150
                `}
              >
                {group.slice(0, 3).map((marker, index) => (
                  <div
                    key={marker.id}
                    className={`${index > 0 ? 'mt-2 pt-2 border-t border-white/20' : ''}`}
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <InitialsAvatar
                        name={marker.authorName}
                        src={marker.avatarUrl}
                        size="xs"
                        variant="comment"
                        isInternal={marker.isInternal}
                      />
                      <div className="flex-1 min-w-0">
                        <span className="font-semibold text-[10px] text-white truncate block">
                          {marker.authorName || tComments('anonymous')}
                        </span>
                      </div>
                      <span className="text-[9px] text-white/70 font-sans tabular-nums">
                        {formatTimeDisplay(marker.timestamp, fps, duration, format)}
                      </span>
                    </div>
                    <p className="text-[10px] text-white/80 leading-relaxed line-clamp-2 pl-6">
                      {marker.content || 'No content'}
                    </p>
                  </div>
                ))}
                {group.length > 3 && (
                  <p className="text-[9px] text-white/60 mt-2 pt-2 border-t border-white/20">
                    {t('moreComments', { count: group.length - 3 })}
                  </p>
                )}
              </div>
            )}
          </div>
        )
      })}
    </>
  )
})

interface FramePlaybackButtonsProps {
  isPlaying: boolean
  onPlayPause: () => void
  onFrameStep: (direction: 'forward' | 'backward') => void
}

const FramePlaybackButtons = memo(function FramePlaybackButtons({
  isPlaying,
  onPlayPause,
  onFrameStep,
}: FramePlaybackButtonsProps) {
  const t = useTranslations('controls')

  return (
    <SharedHover data-player-button-group radius={6} graceMs={90} className="hidden sm:flex h-[29px] items-center gap-1">
      <button
        type="button"
        data-hover-item=""
        onClick={() => onFrameStep('backward')}
        className="flex h-[29px] w-[29px] items-center justify-center rounded-md text-foreground opacity-80 transition-[opacity,background-color] hover:bg-foreground/10 [&[data-hover-item]]:hover:bg-transparent hover:opacity-100 active:bg-foreground/20 active:opacity-100"
        aria-label={t('previousFrame')}
        title={`${t('previousFrame')} (Ctrl+J)`}
      >
        <SkipBack className="h-[14px] w-[14px]" />
      </button>

      <button
        type="button"
        data-hover-item=""
        onClick={onPlayPause}
        className="mx-1 flex h-[29px] w-[29px] items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent active:bg-foreground/15 active:transition-none"
        aria-label={isPlaying ? t('pauseVideo') : t('playVideo')}
        title={isPlaying ? `${t('pauseVideo')} (Ctrl+Space)` : `${t('playVideo')} (Ctrl+Space)`}
      >
        {isPlaying ? (
          <Pause className="h-5 w-5 fill-current" />
        ) : (
          <Play className="h-5 w-5 fill-current" />
        )}
      </button>

      <button
        type="button"
        data-hover-item=""
        onClick={() => onFrameStep('forward')}
        className="flex h-[29px] w-[29px] items-center justify-center rounded-md text-foreground opacity-80 transition-[opacity,background-color] hover:bg-foreground/10 [&[data-hover-item]]:hover:bg-transparent hover:opacity-100 active:bg-foreground/20 active:opacity-100"
        aria-label={t('nextFrame')}
        title={`${t('nextFrame')} (Ctrl+L)`}
      >
        <SkipForward className="h-[14px] w-[14px]" />
      </button>
    </SharedHover>
  )
})

interface PlayerSettingsMenuProps {
  playbackSpeed: number
  onPlaybackSpeedChange: (speed: number) => void
  guideAspect: GuideAspect
  onGuideAspectChange: (aspect: GuideAspect) => void
  guideMaskVisible: boolean
  onToggleGuideMask: () => void
  previewPlatform: PreviewPlatform
  onPreviewPlatformChange: (platform: PreviewPlatform) => void
  local1080Status: string | null
  is720Available: boolean
  is1080Available: boolean
  local1080Label: string
  currentQuality: '720p' | '1080p' | '2160p'
  onSelectQuality?: (quality: '720p' | '1080p') => void
  sourceQualityAvailable?: boolean
  isSourceQuality?: boolean
  onToggleSourceQuality?: () => void
  hd1080PlanLocked?: boolean
  sourceQualityPlanLocked?: boolean
  onRestrictedQuality?: (feature: 'hd_1080_playback' | 'source_quality_playback') => void
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const
type HoverPoint = { x: number; y: number }

function pointInRect(point: HoverPoint, rect: DOMRect): boolean {
  return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
}

function pointInTriangle(point: HoverPoint, a: HoverPoint, b: HoverPoint, c: HoverPoint): boolean {
  const side = (p1: HoverPoint, p2: HoverPoint, p3: HoverPoint) =>
    (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y)
  const d1 = side(point, a, b)
  const d2 = side(point, b, c)
  const d3 = side(point, c, a)
  const hasNegative = d1 < 0 || d2 < 0 || d3 < 0
  const hasPositive = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNegative && hasPositive)
}


const PlayerSettingsMenu = memo(function PlayerSettingsMenu({
  playbackSpeed,
  onPlaybackSpeedChange,
  guideAspect,
  onGuideAspectChange,
  guideMaskVisible,
  onToggleGuideMask,
  previewPlatform,
  onPreviewPlatformChange,
  local1080Status,
  is720Available,
  is1080Available,
  local1080Label,
  currentQuality,
  onSelectQuality,
  sourceQualityAvailable = false,
  isSourceQuality = false,
  onToggleSourceQuality,
  hd1080PlanLocked = false,
  sourceQualityPlanLocked = false,
  onRestrictedQuality,
}: PlayerSettingsMenuProps) {
  const t = useTranslations('controls')
  const [snowEnabled, toggleSnow] = useWinterSnowEnabled()
  const [open, setOpen] = useState(false)
  const [activeSection, setActiveSection] = useState<'quality' | 'guides' | 'platform' | 'speed' | null>(null)
  const [flyoutSide, setFlyoutSide] = useState<'right' | 'left'>('right')
  const menuPresence = usePresence(open, 135)
  const retainedSection = useRetainedValue(activeSection, 120)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const submenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const submenuRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Partial<Record<'quality' | 'guides' | 'platform' | 'speed', HTMLDivElement | null>>>({})
  const safeStartRef = useRef<HoverPoint | null>(null)

  const cancelSubmenuClose = useCallback(() => {
    if (submenuCloseTimerRef.current) {
      clearTimeout(submenuCloseTimerRef.current)
      submenuCloseTimerRef.current = null
    }
  }, [])

  const scheduleSubmenuClose = useCallback((delay = 160) => {
    cancelSubmenuClose()
    submenuCloseTimerRef.current = setTimeout(() => {
      setActiveSection(null)
      safeStartRef.current = null
    }, delay)
  }, [cancelSubmenuClose])

  useEffect(() => {
    return () => {
      cancelSubmenuClose()
    }
  }, [cancelSubmenuClose])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
      setActiveSection(null)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      setActiveSection(null)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  // Safe triangle: after the pointer leaves a row, keep the flyout open while
  // it travels inside the triangle formed by the exit point and the flyout's
  // near corners. This is the same guard Amazon-style menus use.
  useEffect(() => {
    if (!activeSection) return
    const handleMove = (event: MouseEvent) => {
      const row = rowRefs.current[activeSection]
      const submenu = submenuRef.current
      const point = { x: event.clientX, y: event.clientY }
      if (row && pointInRect(point, row.getBoundingClientRect())) {
        cancelSubmenuClose()
        safeStartRef.current = null
        return
      }
      if (submenu && pointInRect(point, submenu.getBoundingClientRect())) {
        cancelSubmenuClose()
        safeStartRef.current = null
        return
      }
      const start = safeStartRef.current
      if (start && submenu) {
        const rect = submenu.getBoundingClientRect()
        const nearX = flyoutSide === 'right' ? rect.left : rect.right
        if (pointInTriangle(point, start, { x: nearX, y: rect.top }, { x: nearX, y: rect.bottom })) {
          cancelSubmenuClose()
          return
        }
      }
      scheduleSubmenuClose(140)
    }
    document.addEventListener('mousemove', handleMove)
    return () => document.removeEventListener('mousemove', handleMove)
  }, [activeSection, flyoutSide, cancelSubmenuClose, scheduleSubmenuClose])

  const state1080 = local1080MenuState(local1080Status, is1080Available)
  const disabled1080 = !hd1080PlanLocked && state1080 !== 'ready'
  const state1080Label = state1080 === 'processing' ? t('qualityTranscoding') : t('qualityUnavailable')
  const topQualityLabel =
    local1080Label === '1080P' || local1080Label === '720P' ? t('quality1080') : local1080Label
  const tiers: Partial<Record<'720p' | '1080p', string | true>> = { '720p': true, '1080p': true }
  const tierLabel = (quality: '720p' | '1080p') => {
    const label = tiers[quality]
    if (typeof label === 'string') return label
    return quality === '1080p' ? topQualityLabel : t('quality720')
  }
  const currentQualityLabel = currentQuality === '2160p' ? '2160P' : tierLabel(currentQuality)
  const qualitySummary = (isSourceQuality ? t('sourceQuality') : currentQualityLabel)
  const showQualityRow = Boolean(onSelectQuality || onToggleSourceQuality || hd1080PlanLocked || sourceQualityPlanLocked)

  const closeMenu = () => {
    cancelSubmenuClose()
    setOpen(false)
    setActiveSection(null)
    triggerRef.current?.focus()
  }

  const chooseQuality = (quality: '720p' | '1080p') => {
    if (quality === '720p' && !is720Available) return
    if (quality === '1080p' && hd1080PlanLocked) {
      onRestrictedQuality?.('hd_1080_playback')
      closeMenu()
      return
    }
    if (quality === '1080p' && disabled1080) return
    onSelectQuality?.(quality)
    closeMenu()
  }

  const chooseSpeed = (speed: number) => {
    onPlaybackSpeedChange(speed)
    closeMenu()
  }

  const choosePlatform = (platform: PreviewPlatform) => {
    onPreviewPlatformChange(platform)
    closeMenu()
  }

  // Prefer the flyout on the right, like the reference player. Flip it only
  // when the panel is already near the viewport's right edge.
  const openSection = (section: 'quality' | 'guides' | 'platform' | 'speed') => {
    cancelSubmenuClose()
    safeStartRef.current = null
    const rect = menuRef.current?.getBoundingClientRect()
    const roomRight = rect ? window.innerWidth - rect.right : 0
    setFlyoutSide(roomRight >= 184 ? 'right' : 'left')
    setActiveSection(section)
  }

  // A safe triangle sits in the gap between a row and its flyout. The pointer
  // can cut diagonally into the submenu without passing over dead space, which
  // would otherwise collapse the flyout mid-travel.
  const flyoutTriangle = (
    <span
      aria-hidden="true"
      className={`absolute top-0 h-full w-2 ${flyoutSide === 'right' ? '-left-2' : '-right-2'}`}
      style={{
        clipPath: flyoutSide === 'right'
          ? 'polygon(100% 0, 0 50%, 100% 100%)'
          : 'polygon(0 0, 100% 50%, 0 100%)',
        pointerEvents: 'auto',
      }}
    />
  )

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-review-popup-trigger
        data-hover-item=""
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('settings')}
        title={t('settings')}
        onClick={() => {
          if (open) {
            closeMenu()
          } else {
            setOpen(true)
          }
        }}
        className="flex h-[29px] w-[29px] items-center justify-center rounded-md transition-colors hover:bg-foreground/10 [&[data-hover-item]]:hover:bg-transparent active:bg-foreground/20 touch-manipulation"
      >
        <Settings className="h-4 w-4 text-foreground sm:h-5 sm:w-5" />
      </button>

      {menuPresence.mounted && (
        <div
          ref={menuRef}
          role="menu"
          data-review-popup
          data-state={menuPresence.state}
          data-side="top"
          aria-label={t('settings')}
          aria-hidden={!open || undefined}
          inert={!open || undefined}
          className={`${motion.surface} ${motion.anchored} ${motion.anchoredMenu} absolute bottom-full right-0 z-50 mb-2 w-64 origin-bottom-right rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-2xl`}
        >
          <span
            aria-hidden="true"
            className="absolute -bottom-2 right-3 h-2 w-8"
            style={{ clipPath: 'polygon(50% 100%, 0 0, 100% 0)', pointerEvents: 'auto' }}
          />

          <SharedHover radius={8} graceMs={80}>
          {showQualityRow && (
            <div
              ref={(node) => { rowRefs.current.quality = node }}
              className="relative"
              onMouseEnter={() => openSection('quality')}
              onMouseLeave={(event) => {
                safeStartRef.current = { x: event.clientX, y: event.clientY }
                scheduleSubmenuClose(220)
              }}
            >
              <button
                type="button"
                role="menuitem"
                data-hover-item=""
                aria-haspopup="menu"
                aria-expanded={activeSection === 'quality'}
                onClick={() => { if (activeSection !== 'quality') { openSection('quality') } else { cancelSubmenuClose() } }}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent"
              >
                <Play className="h-4 w-4 shrink-0" />
                <span className="flex-1">{t('qualitySetting')}</span>
                <span className="text-[12px] text-muted-foreground">{qualitySummary}</span>
                <ChevronRight
                  className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${activeSection === 'quality' ? (flyoutSide === 'left' ? 'rotate-180' : 'rotate-90') : ''}`}
                />
              </button>

              {retainedSection.value === 'quality' && (
                <div
                  ref={submenuRef}
                  role="menu"
                  aria-label={t('qualitySetting')}
                  aria-hidden={activeSection !== 'quality' || undefined}
                  inert={activeSection !== 'quality' || undefined}
                  data-submenu-state={activeSection === 'quality' ? 'open' : 'closed'}
                  data-submenu-side={flyoutSide === 'left' ? 'left' : undefined}
                  onMouseEnter={cancelSubmenuClose}
                  onMouseLeave={() => scheduleSubmenuClose(140)}
                  className={`${motion.submenu} absolute bottom-0 min-w-36 w-max whitespace-nowrap max-h-[70vh] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl ${flyoutSide === 'right' ? 'left-full ml-2' : 'right-full mr-2'}`}
                >
                  {flyoutTriangle}
                  <SharedHover radius={6} graceMs={80}>
                  {(['720p', '1080p'] as const).map(quality => {
                    const showLocked1080 = quality === '1080p' && hd1080PlanLocked
                    if (!tiers[quality] && !showLocked1080) return null
                    const checked = !isSourceQuality && currentQuality === quality
                    const disabled = quality === '720p' ? !is720Available : !showLocked1080 && disabled1080
                    return (
                      <button
                        key={quality}
                        type="button"
                        role="menuitemradio"
                        aria-checked={checked}
                        disabled={disabled}
                        aria-disabled={disabled}
                        data-hover-item={disabled ? undefined : ''}
                        onClick={() => chooseQuality(quality)}
                        className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors enabled:hover:bg-muted [&[data-hover-item]]:enabled:hover:bg-transparent enabled:focus-visible:bg-muted enabled:focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span>{tierLabel(quality)}</span>
                        {showLocked1080 ? (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-300">企业版</span>
                        ) : disabled && quality === '1080p' ? (
                          <span className="text-[11px] text-muted-foreground">{state1080Label}</span>
                        ) : checked ? (
                          <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
                        ) : null}
                      </button>
                    )
                  })}

                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSourceQuality}
                    disabled={!sourceQualityPlanLocked && !sourceQualityAvailable}
                    aria-disabled={!sourceQualityPlanLocked && !sourceQualityAvailable}
                    data-hover-item={sourceQualityPlanLocked || sourceQualityAvailable ? '' : undefined}
                    onClick={() => {
                      if (sourceQualityPlanLocked) {
                        onRestrictedQuality?.('source_quality_playback')
                        closeMenu()
                        return
                      }
                      if (!isSourceQuality) onToggleSourceQuality?.()
                      closeMenu()
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors enabled:hover:bg-muted [&[data-hover-item]]:enabled:hover:bg-transparent enabled:focus-visible:bg-muted enabled:focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span>{t('sourceQuality')}</span>
                    {sourceQualityPlanLocked ? (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-300">企业版</span>
                    ) : !sourceQualityAvailable ? (
                      <span className="text-[11px] text-muted-foreground">{t('qualityUnavailable')}</span>
                    ) : isSourceQuality ? (
                      <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />
                    ) : null}
                  </button>
                  </SharedHover>
                </div>
              )}
            </div>
          )}

          {showQualityRow && <div className="mx-2 my-1 h-px bg-border" />}

          <div
            ref={(node) => { rowRefs.current.guides = node }}
            className="relative"
            onMouseEnter={() => openSection('guides')}
            onMouseLeave={(event) => {
              safeStartRef.current = { x: event.clientX, y: event.clientY }
              scheduleSubmenuClose(220)
            }}
          >
            <button
              type="button"
              role="menuitem"
              data-hover-item=""
              aria-haspopup="menu"
              aria-expanded={activeSection === 'guides'}
              onClick={() => { if (activeSection !== 'guides') { openSection('guides') } else { cancelSubmenuClose() } }}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent"
            >
              <Frame className="h-4 w-4 shrink-0" />
              <span className="flex-1">{t('guides')}</span>
              <span className="text-[12px] text-muted-foreground">{guideAspect === 'off' ? 'Off' : guideAspect}</span>
              <ChevronRight
                className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${activeSection === 'guides' ? (flyoutSide === 'left' ? 'rotate-180' : 'rotate-90') : ''}`}
              />
            </button>

            {retainedSection.value === 'guides' && (
              <div
                ref={submenuRef}
                role="menu"
                aria-label={t('guides')}
                aria-hidden={activeSection !== 'guides' || undefined}
                inert={activeSection !== 'guides' || undefined}
                data-submenu-state={activeSection === 'guides' ? 'open' : 'closed'}
                data-submenu-side={flyoutSide === 'left' ? 'left' : undefined}
                onMouseEnter={cancelSubmenuClose}
                onMouseLeave={() => scheduleSubmenuClose(140)}
                className={`${motion.submenu} absolute bottom-0 w-36 max-h-[70vh] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl ${flyoutSide === 'right' ? 'left-full ml-2' : 'right-full mr-2'}`}
              >
                {flyoutTriangle}
                <SharedHover radius={6} graceMs={80}>
                {GUIDE_ASPECT_OPTIONS.map((aspect) => (
                  <button
                    key={aspect}
                    type="button"
                    role="menuitemradio"
                    aria-checked={guideAspect === aspect}
                    data-hover-item=""
                    onClick={() => onGuideAspectChange(aspect)}
                    className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span>{aspect === 'off' ? 'Off' : aspect}</span>
                    {guideAspect === aspect && <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />}
                  </button>
                ))}
                <div className="mx-2 my-1 h-px bg-border" />
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={guideMaskVisible}
                  data-hover-item=""
                  onClick={onToggleGuideMask}
                  className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent focus-visible:bg-muted focus-visible:outline-none"
                >
                  <span>{t('showMask')}</span>
                  {guideMaskVisible && <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />}
                </button>
                </SharedHover>
              </div>
            )}
          </div>

          <div className="mx-2 my-1 h-px bg-border" />

          <div
            ref={(node) => { rowRefs.current.platform = node }}
            className="relative"
            onMouseEnter={() => openSection('platform')}
            onMouseLeave={(event) => {
              safeStartRef.current = { x: event.clientX, y: event.clientY }
              scheduleSubmenuClose(220)
            }}
          >
            <button
              type="button"
              role="menuitem"
              data-hover-item=""
              aria-haspopup="menu"
              aria-expanded={activeSection === 'platform'}
              onClick={() => { if (activeSection !== 'platform') { openSection('platform') } else { cancelSubmenuClose() } }}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent"
            >
              <Smartphone className="h-4 w-4 shrink-0" />
              <span className="flex-1">{t('platformPreview')}</span>
              <span className="text-[12px] text-muted-foreground">{platformLabel(previewPlatform)}</span>
              <ChevronRight
                className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${activeSection === 'platform' ? (flyoutSide === 'left' ? 'rotate-180' : 'rotate-90') : ''}`}
              />
            </button>

            {retainedSection.value === 'platform' && (
              <div
                ref={submenuRef}
                role="menu"
                aria-label={t('platformPreview')}
                aria-hidden={activeSection !== 'platform' || undefined}
                inert={activeSection !== 'platform' || undefined}
                data-submenu-state={activeSection === 'platform' ? 'open' : 'closed'}
                data-submenu-side={flyoutSide === 'left' ? 'left' : undefined}
                onMouseEnter={cancelSubmenuClose}
                onMouseLeave={() => scheduleSubmenuClose(140)}
                className={`${motion.submenu} absolute bottom-0 w-44 max-h-[70vh] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl ${flyoutSide === 'right' ? 'left-full ml-2' : 'right-full mr-2'}`}
              >
                {flyoutTriangle}
                <SharedHover radius={6} graceMs={80}>
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={previewPlatform === 'off'}
                  data-hover-item=""
                  onClick={() => choosePlatform('off')}
                  className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent focus-visible:bg-muted focus-visible:outline-none"
                >
                  <span>Off</span>
                  {previewPlatform === 'off' && <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />}
                </button>
                {PLATFORM_PREVIEW_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={previewPlatform === option.value}
                    data-hover-item=""
                    onClick={() => choosePlatform(option.value)}
                    className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span>{option.label}</span>
                    {previewPlatform === option.value && <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />}
                  </button>
                ))}
                </SharedHover>
                <div className="mx-2 my-1 h-px bg-border" />
                <p className="px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                  {t('platformPreviewNote')}
                </p>
              </div>
            )}
          </div>

          <div className="mx-2 my-1 h-px bg-border" />

          <div
            ref={(node) => { rowRefs.current.speed = node }}
            className="relative"
            onMouseEnter={() => openSection('speed')}
            onMouseLeave={(event) => {
              safeStartRef.current = { x: event.clientX, y: event.clientY }
              scheduleSubmenuClose(220)
            }}
          >
            <button
              type="button"
              role="menuitem"
              data-hover-item=""
              aria-haspopup="menu"
              aria-expanded={activeSection === 'speed'}
              onClick={() => { if (activeSection !== 'speed') { openSection('speed') } else { cancelSubmenuClose() } }}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent"
            >
              <Gauge className="h-4 w-4 shrink-0" />
              <span className="flex-1">{t('playbackSpeed')}</span>
              <span className="text-[12px] text-muted-foreground">{playbackSpeed}×</span>
              <ChevronRight
                className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${activeSection === 'speed' ? (flyoutSide === 'left' ? 'rotate-180' : 'rotate-90') : ''}`}
              />
            </button>

            {retainedSection.value === 'speed' && (
              <div
                ref={submenuRef}
                role="menu"
                aria-label={t('playbackSpeed')}
                aria-hidden={activeSection !== 'speed' || undefined}
                inert={activeSection !== 'speed' || undefined}
                data-submenu-state={activeSection === 'speed' ? 'open' : 'closed'}
                data-submenu-side={flyoutSide === 'left' ? 'left' : undefined}
                onMouseEnter={cancelSubmenuClose}
                onMouseLeave={() => scheduleSubmenuClose(140)}
                className={`${motion.submenu} absolute bottom-0 w-36 max-h-[70vh] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl ${flyoutSide === 'right' ? 'left-full ml-2' : 'right-full mr-2'}`}
              >
                {flyoutTriangle}
                <SharedHover radius={6} graceMs={80}>
                {SPEED_OPTIONS.map((speed) => (
                  <button
                    key={speed}
                    type="button"
                    role="menuitemradio"
                    aria-checked={Math.abs(playbackSpeed - speed) < 0.001}
                    data-hover-item=""
                    onClick={() => chooseSpeed(speed)}
                    className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-[12px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span>{speed}×</span>
                    {Math.abs(playbackSpeed - speed) < 0.001 && <Check aria-hidden="true" className="h-3.5 w-3.5 text-primary" />}
                  </button>
                ))}
                </SharedHover>
              </div>
            )}
          </div>

          <div className="mx-2 my-1 h-px bg-border" />

          <button
            type="button"
            role="menuitem"
            data-hover-item=""
            onClick={() => {
              closeMenu()
              window.dispatchEvent(new CustomEvent('openShortcutsDialog'))
            }}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent"
          >
            <Keyboard className="h-4 w-4 shrink-0" />
            <span className="flex-1">{t('shortcuts')}</span>
          </button>

          <div className="mx-2 my-1 h-px bg-border" />

          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={snowEnabled}
            data-hover-item=""
            onClick={toggleSnow}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] transition-colors hover:bg-muted [&[data-hover-item]]:hover:bg-transparent"
          >
            <Snowflake className="h-4 w-4 shrink-0" />
            <span className="flex-1">{t('snowEffect')}</span>
            <span
              aria-hidden="true"
              className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors duration-150 ${
                snowEnabled ? 'bg-primary' : 'bg-muted-foreground/30'
              }`}
            >
              <span
                className={`inline-block h-[14px] w-[14px] rounded-full bg-white shadow-sm transition-transform duration-150 ${
                  snowEnabled ? 'translate-x-[16px]' : 'translate-x-[2px]'
                }`}
              />
            </span>
          </button>
          </SharedHover>
        </div>
      )}
    </div>
  )
})

interface UtilityPlaybackButtonsProps {
  volume: number
  isMuted: boolean
  isFullscreen: boolean
  isLooping: boolean
  sourceQualityAvailable: boolean
  isSourceQuality: boolean
  local1080Status?: string | null
  is720Available: boolean
  is1080Available: boolean
  local1080Label: string
  playbackSpeed: number
  onPlaybackSpeedChange: (speed: number) => void
  guideAspect: GuideAspect
  onGuideAspectChange: (aspect: GuideAspect) => void
  guideMaskVisible: boolean
  onToggleGuideMask: () => void
  previewPlatform: PreviewPlatform
  onPreviewPlatformChange: (platform: PreviewPlatform) => void
  currentQuality: '720p' | '1080p' | '2160p'
  onSelectQuality?: (quality: '720p' | '1080p') => void
  showVolume: boolean
  onVolumeMouseEnter: () => void
  onVolumeMouseLeave: () => void
  onVolumeChange: (volume: number) => void
  onToggleMute: () => void
  onToggleLoop: () => void
  onToggleFullscreen: () => void
  onToggleSourceQuality: () => void
  hd1080PlanLocked?: boolean
  sourceQualityPlanLocked?: boolean
  onRestrictedQuality?: (feature: 'hd_1080_playback' | 'source_quality_playback') => void
}

const UtilityPlaybackButtons = memo(function UtilityPlaybackButtons({
  volume,
  isMuted,
  isFullscreen,
  isLooping,
  sourceQualityAvailable,
  isSourceQuality,
  local1080Status,
  is720Available,
  is1080Available,
  local1080Label,
  playbackSpeed,
  onPlaybackSpeedChange,
  guideAspect,
  onGuideAspectChange,
  guideMaskVisible,
  onToggleGuideMask,
  previewPlatform,
  onPreviewPlatformChange,
  currentQuality,
  onSelectQuality,
  showVolume,
  onVolumeMouseEnter,
  onVolumeMouseLeave,
  onVolumeChange,
  onToggleMute,
  onToggleLoop,
  onToggleFullscreen,
  onToggleSourceQuality,
  hd1080PlanLocked,
  sourceQualityPlanLocked,
  onRestrictedQuality,
}: UtilityPlaybackButtonsProps) {
  const t = useTranslations('controls')
  const volumePresence = usePresence(showVolume, 135)

  return (
    <SharedHover data-player-button-group radius={6} graceMs={90} className="relative z-[2] flex items-center gap-1 sm:gap-2">
      <div
        className="relative"
        onMouseEnter={onVolumeMouseEnter}
        onMouseLeave={onVolumeMouseLeave}
      >
        <button
          type="button"
          data-hover-item=""
          onClick={onToggleMute}
          className="flex h-[29px] w-[29px] items-center justify-center rounded-md transition-colors hover:bg-foreground/10 [&[data-hover-item]]:hover:bg-transparent active:bg-foreground/20 touch-manipulation"
          aria-label={isMuted ? t('unmute') : t('mute')}
          title={isMuted ? t('unmute') : t('mute')}
        >
          {isMuted || volume === 0 ? (
            <VolumeX className="w-4 h-4 sm:w-5 sm:h-5 text-foreground" />
          ) : (
            <Volume2 className="w-4 h-4 sm:w-5 sm:h-5 text-foreground" />
          )}
        </button>

        {volumePresence.mounted && (
          <div
            data-state={volumePresence.state}
            data-side="top"
            aria-hidden={!showVolume || undefined}
            inert={!showVolume || undefined}
            className={`${motion.surface} ${motion.anchored} absolute bottom-full right-0 z-50 mb-2 flex origin-bottom-right items-center justify-center rounded-xl border border-border bg-popover p-3 shadow-xl backdrop-blur-sm`}
          >
            <span aria-hidden="true" className="absolute -bottom-2 inset-x-0 h-2" />
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={isMuted ? 0 : volume}
              onChange={(event) => onVolumeChange(parseFloat(event.target.value))}
              aria-label="音量"
              className="h-20 sm:h-24 w-2 cursor-pointer accent-primary"
              style={{
                writingMode: 'vertical-lr',
                direction: 'rtl',
              }}
            />
          </div>
        )}
      </div>

      <button
        type="button"
        data-hover-item={isLooping ? undefined : ''}
        onClick={onToggleLoop}
        className={`flex h-[29px] w-[29px] items-center justify-center rounded-md transition-colors hover:bg-foreground/10 [&[data-hover-item]]:hover:bg-transparent active:bg-foreground/20 touch-manipulation ${isLooping ? 'bg-foreground/10' : ''}`}
        aria-label={t('loop')}
        aria-pressed={isLooping}
        title={t('loop')}
      >
        <Repeat className={`w-4 h-4 sm:w-5 sm:h-5 ${isLooping ? 'text-primary' : 'text-foreground'}`} />
      </button>

      <button
        type="button"
        data-hover-item=""
        onClick={onToggleFullscreen}
        className="flex h-[29px] w-[29px] items-center justify-center rounded-md transition-colors hover:bg-foreground/10 [&[data-hover-item]]:hover:bg-transparent active:bg-foreground/20 touch-manipulation"
        aria-label={isFullscreen ? t('exitFullscreen') : t('fullscreen')}
        title={isFullscreen ? t('exitFullscreen') : t('fullscreen')}
      >
        {isFullscreen ? (
          <Minimize className="w-4 h-4 sm:w-5 sm:h-5 text-foreground" />
        ) : (
          <Maximize className="w-4 h-4 sm:w-5 sm:h-5 text-foreground" />
        )}
      </button>

      <PlayerSettingsMenu
        playbackSpeed={playbackSpeed}
        onPlaybackSpeedChange={onPlaybackSpeedChange}
        guideAspect={guideAspect}
        onGuideAspectChange={onGuideAspectChange}
        guideMaskVisible={guideMaskVisible}
        onToggleGuideMask={onToggleGuideMask}
        previewPlatform={previewPlatform}
        onPreviewPlatformChange={onPreviewPlatformChange}
        local1080Status={local1080Status ?? null}
        is720Available={is720Available}
        is1080Available={is1080Available}
        local1080Label={local1080Label}
        currentQuality={currentQuality}
        onSelectQuality={onSelectQuality}
        sourceQualityAvailable={sourceQualityAvailable}
        isSourceQuality={isSourceQuality}
        onToggleSourceQuality={onToggleSourceQuality}
        hd1080PlanLocked={hd1080PlanLocked}
        sourceQualityPlanLocked={sourceQualityPlanLocked}
        onRestrictedQuality={onRestrictedQuality}
      />
    </SharedHover>
  )
})

function CustomVideoControls({
  videoRef,
  previewVideoUrl = null,
  videoDuration,
  currentTime,
  isPlaying,
  volume,
  isMuted,
  isFullscreen,
  onPlayPause,
  onSeek,
  onVolumeChange,
  onToggleMute,
  onToggleFullscreen,
  onFrameStep,
  isLooping,
  onToggleLoop,
  sourceQualityAvailable = false,
  isSourceQuality = false,
  onToggleSourceQuality = () => {},
  hd1080PlanLocked = false,
  sourceQualityPlanLocked = false,
  onRestrictedQuality,
  local1080Status,
  is720Available = true,
  is1080Available = false,
  local1080Label = '1080P',
  playbackSpeed = 1,
  onPlaybackSpeedChange = () => {},
  guideAspect = 'off',
  onGuideAspectChange = () => {},
  guideMaskVisible = false,
  onToggleGuideMask = () => {},
  previewPlatform = 'off',
  onPreviewPlatformChange = () => {},
  currentQuality = '720p',
  onSelectQuality,
  comments = [],
  videoFps = 24,
  videoId = '',
  isAdmin: _isAdmin = false,
  onMarkerClick,
  pendingRangeStart = null,
  pendingRangeEnd = null,
  isSelectingRange = false,
  onRangeStartChange,
  onRangeEndChange,
  surfaceClassName = 'bg-background',
}: CustomVideoControlsProps) {
  const mediaCurrentTime = useMediaPosition(videoRef, currentTime, videoId)
  const [isDragging, setIsDragging] = useState(false)
  const [dragPreviewTime, setDragPreviewTime] = useState<number | null>(null)
  const [showVolume, setShowVolume] = useState(false)
  const [hoveredMarkerId, setHoveredMarkerId] = useState<string | null>(null)
  const [hoveredTime, setHoveredTime] = useState<number | null>(null)
  const [loadedProgress, setLoadedProgress] = useState(0)
  const timelineRef = useRef<HTMLDivElement>(null)
  const suppressTimelineClickRef = useRef(false)
  const dragSeekTimeRef = useRef<number | null>(null)
  const timelineSeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingTimelineSeekRef = useRef<number | null>(null)
  const resumeAfterTimelineSeekRef = useRef(false)
  const volumeTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const touchTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  // Process comments into markers
  const markers = useMemo((): MarkerData[] => {
    if (!videoDuration || videoDuration <= 0 || !comments.length) return []

    return comments
      .filter((comment) => {
        if (comment.parentId) return false
        if (videoId && comment.videoId !== videoId) return false
        // Allow 00:00:00:00 timecode - it's a valid timestamp at the start
        if (!comment.timecode) {
          return false
        }
        return true
      })
      .map((comment) => {
        const timestamp = timecodeToSeekSeconds(comment.timecode!, videoFps)
        const effectiveAuthorName = comment.authorName ||
          ((comment as any).user?.name || (comment as any).user?.email || null)
        // Use isInternal from comment, default to false if not present (client comment)
        const isCommentInternal = (comment as any).isInternal ?? false
        const colorKey = getUserColor(effectiveAuthorName, isCommentInternal).border
        const rawContent = comment.content ?? ''
        const normalizedContent = rawContent.replace(/[<>]/g, ' ')

        return {
          id: comment.id,
          timestamp,
          authorName: effectiveAuthorName,
          avatarUrl: (comment as any).user?.avatarUrl || (comment as any).avatarUrl || null,
          isInternal: isCommentInternal,
          colorKey,
          content: normalizedContent.slice(0, 100),
          position: Math.min(100, Math.max(0, (timestamp / videoDuration) * 100)),
        }
      })
      .sort((a, b) => a.timestamp - b.timestamp)
  }, [comments, videoDuration, videoFps, videoId])

  // Range bars for comments with timecodeEnd
  const rangeBars = useMemo((): RangeBarData[] => {
    if (!videoDuration || videoDuration <= 0 || !comments.length) return []

    return comments
      .filter((comment) => {
        if (comment.parentId) return false
        if (videoId && comment.videoId !== videoId) return false
        if (!comment.timecode || !(comment as any).timecodeEnd) return false
        return true
      })
      .map((comment) => {
        const start = timecodeToSeconds(comment.timecode!, videoFps)
        const end = timecodeToSeconds((comment as any).timecodeEnd!, videoFps)
        const effectiveAuthorName = comment.authorName ||
          ((comment as any).user?.name || (comment as any).user?.email || null)
        const isCommentInternal = (comment as any).isInternal ?? false
        const colorKey = getUserColor(effectiveAuthorName, isCommentInternal).border

        return {
          id: comment.id,
          startPosition: Math.max(0, (start / videoDuration) * 100),
          endPosition: Math.min(100, (end / videoDuration) * 100),
          colorKey,
        }
      })
  }, [comments, videoDuration, videoFps, videoId])

  // Group markers that are close together
  const groupedMarkers = useMemo(() => {
    if (markers.length === 0) return []

    const groups: MarkerData[][] = []
    // Dynamic threshold based on video duration
    // For short videos (<60s): 3% threshold
    // For medium videos (60s-600s): 2% threshold  
    // For long videos (>600s): 1.5% threshold
    const threshold = videoDuration < 60 ? 3 : videoDuration < 600 ? 2 : 1.5

    markers.forEach((marker) => {
      const lastGroup = groups[groups.length - 1]
      if (lastGroup && Math.abs(marker.position - lastGroup[0].position) < threshold) {
        lastGroup.push(marker)
      } else {
        groups.push([marker])
      }
    })

    return groups
  }, [markers, videoDuration])

  const getTimeFromClientX = useCallback((clientX: number): number | null => {
    if (!timelineRef.current || !videoDuration) return null

    const rect = timelineRef.current.getBoundingClientRect()
    const x = clientX - rect.left
    const percentage = Math.max(0, Math.min(1, x / rect.width))
    return percentage * videoDuration
  }, [videoDuration])

  const pauseBeforeSeek = useCallback(() => {
    const video = videoRef.current
    // `isPlaying` is intentionally included because a play() request can be
    // pending while the media element still reports paused.
    if (video && (isPlaying || !video.paused)) onPlayPause()
  }, [isPlaying, onPlayPause, videoRef])


  // Any newer seek intent wins: drop the queued timeline seek and the preview
  // value that would otherwise keep masking the real readout.
  const cancelPendingTimelineSeek = useCallback(() => {
    if (timelineSeekTimerRef.current !== null) {
      clearTimeout(timelineSeekTimerRef.current)
      timelineSeekTimerRef.current = null
    }
    pendingTimelineSeekRef.current = null
    resumeAfterTimelineSeekRef.current = false
    setDragPreviewTime(null)
  }, [])

  useEffect(() => {
    window.addEventListener('externalSeekIntent', cancelPendingTimelineSeek)
    return () => window.removeEventListener('externalSeekIntent', cancelPendingTimelineSeek)
  }, [cancelPendingTimelineSeek])

  const queueTimelineSeek = useCallback((time: number, resume: boolean) => {
    pendingTimelineSeekRef.current = time
    resumeAfterTimelineSeekRef.current = resumeAfterTimelineSeekRef.current || resume
    setDragPreviewTime(time)
    if (timelineSeekTimerRef.current !== null) clearTimeout(timelineSeekTimerRef.current)
    timelineSeekTimerRef.current = setTimeout(() => {
      timelineSeekTimerRef.current = null
      const target = pendingTimelineSeekRef.current
      const shouldResume = resumeAfterTimelineSeekRef.current
      pendingTimelineSeekRef.current = null
      resumeAfterTimelineSeekRef.current = false
      setDragPreviewTime(null)
      if (target !== null) onSeek(target, shouldResume)
    }, TIMELINE_SEEK_DEBOUNCE_MS)
  }, [onSeek])

  const seekFromClientX = useCallback((clientX: number, resume?: boolean) => {
    const time = getTimeFromClientX(clientX)
    if (time !== null) queueTimelineSeek(time, resume ?? !videoRef.current?.paused)
  }, [getTimeFromClientX, queueTimelineSeek, videoRef])

  const handleTimelineClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressTimelineClickRef.current) return
    seekFromClientX(e.clientX, isPlaying || !videoRef.current?.paused)
  }, [isPlaying, seekFromClientX, videoRef])

  const handleTimelinePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, a')) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const resumeAlreadyQueued = resumeAfterTimelineSeekRef.current
    const shouldResume = isPlaying || !videoRef.current?.paused || resumeAlreadyQueued
    resumeAfterTimelineSeekRef.current = shouldResume
    if (!resumeAlreadyQueued && (isPlaying || !videoRef.current?.paused)) pauseBeforeSeek()
    document.body.style.userSelect = 'none'
    suppressTimelineClickRef.current = true
    const time = getTimeFromClientX(e.clientX)
    dragSeekTimeRef.current = time
    setDragPreviewTime(time)
    setIsDragging(true)
  }, [getTimeFromClientX, isPlaying, pauseBeforeSeek, videoRef])

  const handleTimelinePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!timelineRef.current || !videoDuration) return
    const isCaptured = e.currentTarget.hasPointerCapture(e.pointerId)
    if (isCaptured) {
      e.preventDefault()
      const time = getTimeFromClientX(e.clientX)
      dragSeekTimeRef.current = time
      setDragPreviewTime(time)
    }

    const rect = timelineRef.current.getBoundingClientRect()
    const percentage = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    setHoveredTime(percentage * videoDuration)
  }, [getTimeFromClientX, videoDuration])

  const handleTimelinePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    document.body.style.userSelect = ''
    const targetTime = dragSeekTimeRef.current
    dragSeekTimeRef.current = null
    setIsDragging(false)
    if (targetTime !== null) queueTimelineSeek(targetTime, resumeAfterTimelineSeekRef.current)
    else setDragPreviewTime(null)
    window.setTimeout(() => { suppressTimelineClickRef.current = false }, 0)
  }, [queueTimelineSeek])

  const handleTimelinePointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    document.body.style.userSelect = ''
    dragSeekTimeRef.current = null
    setDragPreviewTime(null)
    setIsDragging(false)
    resumeAfterTimelineSeekRef.current = false
    window.setTimeout(() => { suppressTimelineClickRef.current = false }, 0)
  }, [])

  useEffect(() => {
    return () => {
      if (timelineSeekTimerRef.current !== null) clearTimeout(timelineSeekTimerRef.current)
      timelineSeekTimerRef.current = null
      pendingTimelineSeekRef.current = null
      resumeAfterTimelineSeekRef.current = false
    }
  }, [videoId])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const updateLoadedProgress = () => {
      if (!videoDuration || video.buffered.length === 0) {
        setLoadedProgress(0)
        return
      }
      const loadedUntil = video.buffered.end(video.buffered.length - 1)
      setLoadedProgress(Math.min(100, Math.max(0, (loadedUntil / videoDuration) * 100)))
    }

    video.addEventListener('progress', updateLoadedProgress)
    video.addEventListener('loadedmetadata', updateLoadedProgress)
    video.addEventListener('durationchange', updateLoadedProgress)
    updateLoadedProgress()
    return () => {
      video.removeEventListener('progress', updateLoadedProgress)
      video.removeEventListener('loadedmetadata', updateLoadedProgress)
      video.removeEventListener('durationchange', updateLoadedProgress)
      document.body.style.userSelect = ''
    }
  }, [videoDuration, videoId, videoRef])

  const handleTimelinePointerLeave = useCallback(() => {
    setHoveredTime(null)
  }, [])

  const handleTimelineKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!videoDuration) return
    if (videoFps && !event.shiftKey && videoRef.current?.paused &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      onFrameStep(event.key === 'ArrowRight' ? 'forward' : 'backward')
      return
    }
    const step = videoFps ? 1 / videoFps : 1
    let nextTime: number | null = null
    if (event.key === 'ArrowLeft') nextTime = Math.max(0, mediaCurrentTime - (event.shiftKey ? 5 : step))
    if (event.key === 'ArrowRight') nextTime = Math.min(videoDuration, mediaCurrentTime + (event.shiftKey ? 5 : step))
    if (event.key === 'Home') nextTime = 0
    if (event.key === 'End') nextTime = videoDuration
    if (nextTime === null) return
    event.preventDefault()
    onSeek(nextTime, isPlaying || !videoRef.current?.paused)
  }, [isPlaying, mediaCurrentTime, onFrameStep, onSeek, videoDuration, videoFps, videoRef])

  useEffect(() => {
    const finishPointerInteraction = () => {
      setIsDragging(false)
      document.body.style.userSelect = ''
    }

    window.addEventListener('pointerup', finishPointerInteraction)
    window.addEventListener('pointercancel', finishPointerInteraction)
    window.addEventListener('blur', finishPointerInteraction)
    return () => {
      window.removeEventListener('pointerup', finishPointerInteraction)
      window.removeEventListener('pointercancel', finishPointerInteraction)
      window.removeEventListener('blur', finishPointerInteraction)
    }
  }, [])

  const updateRangeEndFromPointer = useCallback((clientX: number) => {
    if (!timelineRef.current || !videoDuration || !onRangeEndChange) return
    const rect = timelineRef.current.getBoundingClientRect()
    const percentage = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const nextTime = Math.max(pendingRangeStart ?? 0, percentage * videoDuration)
    onRangeEndChange(nextTime)
    onSeek(nextTime, false)
  }, [onRangeEndChange, onSeek, pendingRangeStart, videoDuration])

  const updateRangeStartFromPointer = useCallback((clientX: number) => {
    if (!timelineRef.current || !videoDuration || !onRangeStartChange) return
    const rect = timelineRef.current.getBoundingClientRect()
    const percentage = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    const nextTime = Math.min(pendingRangeEnd ?? videoDuration, percentage * videoDuration)
    onRangeStartChange(nextTime)
    onSeek(nextTime, false)
  }, [onRangeStartChange, onSeek, pendingRangeEnd, videoDuration])

  const handleRangePointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    pauseBeforeSeek()
    document.body.style.userSelect = 'none'
  }, [pauseBeforeSeek])

  const handleRangePointerMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    e.preventDefault()
    e.stopPropagation()
    updateRangeEndFromPointer(e.clientX)
  }, [updateRangeEndFromPointer])

  const handleRangeStartPointerDown = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    pauseBeforeSeek()
    document.body.style.userSelect = 'none'
  }, [pauseBeforeSeek])

  const handleRangeStartPointerMove = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    e.preventDefault()
    e.stopPropagation()
    updateRangeStartFromPointer(e.clientX)
  }, [updateRangeStartFromPointer])

  const handleRangePointerEnd = useCallback((e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    document.body.style.userSelect = ''
  }, [])

  const handleMarkerClick = useCallback((marker: MarkerData, e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    onSeek(marker.timestamp, false)
    // Notify parent to scroll to comment
    if (onMarkerClick) {
      onMarkerClick(marker.id)
    }
  }, [onSeek, onMarkerClick])

  const handleMarkerTouchEnd = useCallback((marker: MarkerData, e: React.TouchEvent) => {
    e.stopPropagation()
    e.preventDefault()
    onSeek(marker.timestamp, false)
    // Notify parent to scroll to comment
    if (onMarkerClick) {
      onMarkerClick(marker.id)
    }
  }, [onSeek, onMarkerClick])

  const handleMarkerMouseEnter = useCallback((markerId: string) => {
    setHoveredMarkerId(markerId)
  }, [])

  const handleMarkerMouseLeave = useCallback(() => {
    setHoveredMarkerId(null)
  }, [])

  const handleMarkerTouchStart = useCallback((markerId: string, e: React.TouchEvent) => {
    e.stopPropagation()
    if (touchTimeoutRef.current) {
      clearTimeout(touchTimeoutRef.current)
    }
    setHoveredMarkerId(markerId)
    touchTimeoutRef.current = setTimeout(() => {
      setHoveredMarkerId(null)
    }, 3000)
  }, [])

  const handleVolumeMouseEnter = useCallback(() => {
    if (volumeTimeoutRef.current) {
      clearTimeout(volumeTimeoutRef.current)
    }
    setShowVolume(true)
  }, [])

  const handleVolumeMouseLeave = useCallback(() => {
    volumeTimeoutRef.current = setTimeout(() => {
      setShowVolume(false)
    }, 200)
  }, [])

  const safeDuration = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : 0
  const displayedCurrentTime = dragPreviewTime ?? mediaCurrentTime
  const safeCurrentTime = safeDuration > 0
    ? Math.min(safeDuration, Math.max(0, Number.isFinite(displayedCurrentTime) ? displayedCurrentTime : 0))
    : 0
  const progress = safeDuration > 0 ? (safeCurrentTime / safeDuration) * 100 : 0
  const isTimelineActive = isDragging || hoveredTime !== null

  return (
    <div className={`absolute left-0 right-0 top-full z-30 min-h-0 text-foreground ${surfaceClassName}`} style={{ borderRadius: '0 0 8px 8px' }}>
      {/* 6px progress rail + 32px annotation lane, matching the reference behavior. */}
      <div className="mb-0">
        <div
          ref={timelineRef}
          data-testid="video-timeline"
          className={`group relative h-8 cursor-pointer touch-none select-none ${isDragging ? 'cursor-ew-resize' : ''}`}
          onPointerDown={handleTimelinePointerDown}
          onClick={handleTimelineClick}
          onPointerMove={handleTimelinePointerMove}
          onPointerLeave={handleTimelinePointerLeave}
          onPointerUp={handleTimelinePointerUp}
          onPointerCancel={handleTimelinePointerCancel}
          onSelect={(event) => event.preventDefault()}
          role="slider"
          tabIndex={0}
          aria-label="视频时间轴"
          aria-valuemin={0}
          aria-valuemax={safeDuration}
          aria-valuenow={safeCurrentTime}
          onKeyDown={handleTimelineKeyDown}
        >
          {/* The rail grows upward on hover/drag, so the controls below never move. */}
          <div
            data-testid="progress-rail"
            className={`absolute left-0 right-0 top-0 origin-bottom overflow-visible bg-[#34363f] transition-[height,transform] duration-100 ${
              isTimelineActive ? 'h-[12px] -translate-y-[6px]' : 'h-[6px] translate-y-0'
            }`}
          >
            <div
              className="pointer-events-none absolute inset-y-0 left-0 bg-white/30"
              style={{ width: `${loadedProgress}%` }}
            />
            <div
              className="pointer-events-none absolute inset-y-0 left-0 bg-primary"
              style={{ width: `${progress}%` }}
            />
          </div>

          {/* Playhead stays attached to the progress rail. */}
          <div
            className={`pointer-events-none absolute top-0 z-30 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-sm transition-opacity duration-100 ${
              isTimelineActive ? 'opacity-100' : 'opacity-0'
            }`}
            style={{ left: `${Math.min(100, Math.max(0, progress))}%` }}
          />

          {/* The annotation lane is intentionally independent from the rail. */}
          <div data-testid="annotation-lane" className={`pointer-events-none absolute inset-x-0 bottom-0 h-[26px] ${surfaceClassName}`} />

          {/* Range bars are static while the playhead moves. */}
          <TimelineRangeBars bars={rangeBars} />

          {isSelectingRange && pendingRangeStart !== null && pendingRangeStart !== undefined && videoDuration > 0 && (
            <>
              <div
                className="pointer-events-none absolute top-[19px] h-1 bg-primary/40"
                style={{
                  left: `${Math.min(100, Math.max(0, (pendingRangeStart / videoDuration) * 100))}%`,
                  width: `${Math.max(0, Math.min(100, (((pendingRangeEnd ?? pendingRangeStart) - pendingRangeStart) / videoDuration) * 100))}%`,
                }}
              />
              <button
                type="button"
                data-testid="range-start-handle"
                aria-label="批注开始时间"
                className="group/range absolute top-[19px] z-20 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 touch-none cursor-ew-resize items-center justify-center bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                style={{ left: `${Math.min(100, Math.max(0, (pendingRangeStart / videoDuration) * 100))}%` }}
                onPointerDown={handleRangeStartPointerDown}
                onPointerMove={handleRangeStartPointerMove}
                onPointerUp={handleRangePointerEnd}
                onPointerCancel={handleRangePointerEnd}
                onClick={(e) => e.stopPropagation()}
              >
                <span className="flex h-6 w-2 items-center justify-center rounded-[3px] border border-primary/70 bg-background shadow-[0_1px_4px_rgba(0,0,0,0.22)] transition-colors group-hover/range:border-primary group-hover/range:bg-primary/10">
                  <span className="h-3 w-px bg-primary/80" />
                </span>
              </button>
              <button
                type="button"
                data-testid="range-end-handle"
                aria-label="批注结束时间"
                className="group/range absolute top-[19px] z-20 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 touch-none cursor-ew-resize items-center justify-center bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/70"
                style={{ left: `${Math.min(100, Math.max(0, ((pendingRangeEnd ?? pendingRangeStart) / videoDuration) * 100))}%` }}
                onPointerDown={handleRangePointerDown}
                onPointerMove={handleRangePointerMove}
                onPointerUp={handleRangePointerEnd}
                onPointerCancel={handleRangePointerEnd}
                onClick={(e) => e.stopPropagation()}
              >
                <span className="flex h-6 w-2 items-center justify-center rounded-[3px] border border-primary/70 bg-background shadow-[0_1px_4px_rgba(0,0,0,0.22)] transition-colors group-hover/range:border-primary group-hover/range:bg-primary/10">
                  <span className="h-3 w-px bg-primary/80" />
                </span>
              </button>
            </>
          )}

          {/* Comment markers stay isolated from the frequently changing playhead. */}
          <TimelineMarkers
            groups={groupedMarkers}
            hoveredMarkerId={hoveredMarkerId}
            isDragging={isDragging}
            fps={videoFps}
            duration={safeDuration}
            onMarkerClick={handleMarkerClick}
            onMarkerTouchEnd={handleMarkerTouchEnd}
            onMarkerMouseEnter={handleMarkerMouseEnter}
            onMarkerMouseLeave={handleMarkerMouseLeave}
            onMarkerTouchStart={handleMarkerTouchStart}
          />

          {/* Hover Time Indicator */}
          {!isDragging && (
            <TimelineHoverPreview
              videoUrl={previewVideoUrl}
              hoveredTime={hoveredTime}
              duration={videoDuration}
              fps={videoFps}
            />
          )}
        </div>
      </div>

      {/* Control Buttons */}
      <div className="relative flex h-9 items-center justify-between px-1">
        {/* Left Controls */}
        <div className="relative z-[2] flex items-center">
          {/* Frame controls are static while the playhead advances. */}
          <FramePlaybackButtons
            isPlaying={isPlaying}
            onPlayPause={onPlayPause}
            onFrameStep={onFrameStep}
          />

          {/* Time Display：这串读数自己就是「时间格式」的入口 */}
          <TimeFormatSwitch currentTime={safeCurrentTime} duration={safeDuration} fps={videoFps} />
        </div>

        {/* Keep the range-cancel hint centered without intercepting timeline drags. */}
        <div className="pointer-events-none absolute inset-y-0 left-0 right-0 z-[1] hidden items-center justify-center sm:flex">
          {isSelectingRange && pendingRangeStart !== null && (
            <button
              type="button"
              className="pointer-events-auto flex h-[28px] items-center justify-center rounded-md bg-muted px-2.5"
              onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))}
            >
              <span className="text-[12px] font-normal text-foreground">取消批注</span>
              <span className="ml-1.5 rounded bg-foreground/10 px-1 py-0.5 text-[12px] text-[#FFC001]">Esc</span>
            </button>
          )}
        </div>

        {/* Right Controls */}
        <UtilityPlaybackButtons
          volume={volume}
          isMuted={isMuted}
          isFullscreen={isFullscreen}
          isLooping={isLooping}
          sourceQualityAvailable={sourceQualityAvailable}
          isSourceQuality={isSourceQuality}
          local1080Status={local1080Status}
          is720Available={is720Available}
          is1080Available={is1080Available}
          local1080Label={local1080Label}
          playbackSpeed={playbackSpeed}
          onPlaybackSpeedChange={onPlaybackSpeedChange}
          guideAspect={guideAspect}
          onGuideAspectChange={onGuideAspectChange}
          guideMaskVisible={guideMaskVisible}
          onToggleGuideMask={onToggleGuideMask}
          previewPlatform={previewPlatform}
          onPreviewPlatformChange={onPreviewPlatformChange}
          currentQuality={currentQuality}
          onSelectQuality={onSelectQuality}
          showVolume={showVolume}
          onVolumeMouseEnter={handleVolumeMouseEnter}
          onVolumeMouseLeave={handleVolumeMouseLeave}
          onVolumeChange={onVolumeChange}
          onToggleMute={onToggleMute}
          onToggleLoop={onToggleLoop}
          onToggleFullscreen={onToggleFullscreen}
          onToggleSourceQuality={onToggleSourceQuality}
          hd1080PlanLocked={hd1080PlanLocked}
          sourceQualityPlanLocked={sourceQualityPlanLocked}
          onRestrictedQuality={onRestrictedQuality}
        />
      </div>
    </div>
  )
}

export default memo(CustomVideoControls)
