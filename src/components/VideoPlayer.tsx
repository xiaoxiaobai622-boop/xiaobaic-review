'use client'

import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react'
import { useTranslations } from 'next-intl'
import { Video, ProjectStatus, Comment } from '@prisma/client'
import { ChevronLeft, ChevronRight, LoaderCircle, Play, Pause, SkipBack, SkipForward } from 'lucide-react'
import CustomVideoControls from './CustomVideoControls'
import Hls from 'hls.js'
import { observeProgressiveAuth } from '@/lib/progressive-auth'
import VideoComparison from './VideoComparison'
import { usePresence } from '@/hooks/usePresence'
import { getFiniteDuration, isTimeBuffered } from '@/lib/media-buffer'
import { judgeSeekDrift } from '@/lib/playback-drift'
import ProjectInfo from './ProjectInfo'
import AnnotationOverlay from './AnnotationOverlay'
import AnnotationCanvas from './AnnotationCanvas'
import AnnotationToolbar from './AnnotationToolbar'
import { useAnnotationDrawing } from '@/hooks/useAnnotationDrawing'
import { AnnotationData, type DrawingTool } from '@/types/annotations'
import { FrameStepClock } from '@/lib/frame-step'
import { secondsToTimecode } from '@/lib/timecode'
import { logError } from '@/lib/logging'
import { filterCommentsForVideo } from '@/lib/video-comment-filter'
import { useHlsSource, type PlaybackFailureCause, type PlaybackFailureInfo, type PlaybackRecoveryInfo } from '@/hooks/useHlsSource'
import { useStorageProvider } from '@/components/StorageConfigProvider'
import { previewMenuTiers } from '@/lib/video-playback'
import { presentedTier } from '@/lib/presentation-quality'
import { reportObservedFailure, terminalEvidence } from '@/lib/playback-observation'
import {
  clipPreferredQuality,
  isLocal1080AllowedForDimensions,
  isLocal1080StatusKnown,
  local1080TierLabel,
  normalizePlaybackQuality,
  resolvePlaybackSource,
  type PlaybackQuality,
} from '@/lib/playback-quality'
import { containedVideoRect, guideRectWithin, type GuideAspect, type GuideRect } from '@/lib/player-guides'
import { type PreviewPlatform } from '@/lib/platform-preview'

type CommentWithReplies = Comment & {
  replies?: Comment[]
}

type PendingSeek = {
  time: number
  resume: boolean
}

const POSITION_EVENT_INTERVAL_MS = 200
const SEEK_RESUME_DEBOUNCE_MS = 180
const MEDIA_END_EPSILON_SECONDS = 0.15

function clampMediaTime(video: HTMLVideoElement, time: number): number {
  if (!Number.isFinite(time)) return 0

  const duration = getFiniteDuration(video)
  return duration === null
    ? Math.max(0, time)
    : Math.min(duration, Math.max(0, time))
}

function getPendingSeekTarget(video: HTMLVideoElement, pendingSeek: PendingSeek): number {
  // The duration may become known after a seek was requested. Normalize the
  // target here so a URL timestamp beyond the media end cannot keep the seek
  // pending forever or make the playhead jump back to an old buffer.
  return clampMediaTime(video, pendingSeek.time)
}

function hasReachedPendingSeek(
  video: HTMLVideoElement,
  pendingSeek: PendingSeek,
  requireBuffered = true,
): boolean {
  const target = getPendingSeekTarget(video, pendingSeek)
  return Math.abs(video.currentTime - target) <= 0.5 &&
    (!requireBuffered || isTimeBuffered(video, target))
}

// The player cannot tell a viewer "refresh" from "your access lapsed" unless it
// says which one happened, so each failure cause gets its own sentence.
const PLAYBACK_FAILURE_MESSAGES: Record<PlaybackFailureCause, string> = {
  auth: '播放授权已过期，请刷新页面重新打开。',
  decode: '当前浏览器无法解码该视频，请刷新页面或更换清晰度。',
  unsupported: '当前浏览器不支持该视频的播放格式，请换用支持 HLS 的浏览器，或下载原片查看。',
  unavailable: '视频暂时不可用，请稍后重试。',
  network: '视频加载失败，请刷新页面或检查网络后重试。',
}

interface VideoPlayerProps {
  videos: Video[]
  projectId: string
  projectStatus: ProjectStatus
  defaultQuality?: PlaybackQuality | '2160p' // Default quality from settings (2160p normalized to 1080p)
  canPlay1080p?: boolean
  canPlaySourceQuality?: boolean
  onRestrictedQuality?: (feature: 'hd_1080_playback' | 'source_quality_playback') => void
  onApprove?: () => void // Optional approval callback
  authenticatedEmail?: string | null // Email of OTP-authenticated user
  authenticatedName?: string | null // Name of OTP-authenticated user
  projectTitle?: string
  projectDescription?: string
  clientName?: string
  isPasswordProtected?: boolean
  watermarkEnabled?: boolean
  isAdmin?: boolean // Admin users can see all versions (default: false for clients)
  isGuest?: boolean // Guest mode - limited view (videos only, no downloads)
  activeVideoName?: string // The video group name (for maintaining selection after reload)
  initialSeekTime?: number | null // Initial timestamp to seek to (from URL params)
  initialVideoIndex?: number // Initial video index to select (from URL params)
  followLatestVersion?: boolean // Follow a newly inserted latest version until the user explicitly selects one
  allowAssetDownload?: boolean // Allow clients to download assets
  clientCanApprove?: boolean // Allow clients to approve videos (false = admin only)
  shareToken?: string | null
  onDownloadToken?: (videoId: string) => Promise<string | null>
  onStreamAuthExpired?: import('@/lib/hls-lease').RenewStream
  downloadRestricted?: boolean
  hideDownloadButton?: boolean // Hide download button completely (for admin share view)
  comments?: CommentWithReplies[] // Comments for timeline markers
  /**
   * @deprecated 10-19 起屏幕上的时间读数由本机那枚「时间格式」选择决定（`hooks/useTimeFormat`），
   *   项目/团队那两列不再决定画什么。审片页那两份文件在冻结区还在传这一枚，所以接口留着。
   */
  timestampDisplayMode?: 'TIMECODE' | 'AUTO'
  onCommentFocus?: (commentId: string) => void // Callback when a timeline marker is clicked
  onVideoStateChange?: (state: {
    selectedVideo: any
    selectedVideoIndex: number
    isVideoApproved: boolean
    displayVideos: any[]
    displayLabel: string
  }) => void // Callback to expose video state for mobile layout
  usePreviewForApprovedPlayback?: boolean // Use preview for approved playback instead of original
  fillContainer?: boolean // Fill parent container height (for full-viewport layouts)
  playerSurfaceClassName?: string // Optional letterbox/workspace surface override
  playerSurfaceColor?: string // Optional exact CSS color for the rendered video letterbox
  playerFrameClassName?: string // Optional non-sizing frame treatment for the player surface
  controlsSurfaceClassName?: string // Optional playback controls surface override
  projectInfoClassName?: string // Optional project info border/spacing override
  hideApprovalAction?: boolean
  allowComparison?: boolean
  onPreviousVideo?: () => void
  onNextVideo?: () => void
  hasPreviousVideo?: boolean
  hasNextVideo?: boolean
}

function useVideoContentRect(
  videoRef: React.RefObject<HTMLVideoElement | null>,
  containerRef: React.RefObject<HTMLDivElement | null>,
) {
  const [contentRect, setContentRect] = useState<GuideRect | null>(null)

  useEffect(() => {
    const update = () => {
      const video = videoRef.current
      const box = containerRef.current
      if (!video || !box) return
      const rect = box.getBoundingClientRect()
      setContentRect(containedVideoRect(rect.width, rect.height, video.videoWidth, video.videoHeight))
    }
    update()
    const video = videoRef.current
    video?.addEventListener('loadedmetadata', update)
    const observer = containerRef.current ? new ResizeObserver(update) : null
    if (observer && containerRef.current) observer.observe(containerRef.current)
    window.addEventListener('resize', update)
    document.addEventListener('fullscreenchange', update)
    return () => {
      video?.removeEventListener('loadedmetadata', update)
      observer?.disconnect()
      window.removeEventListener('resize', update)
      document.removeEventListener('fullscreenchange', update)
    }
  }, [videoRef, containerRef])

  return contentRect
}

function GuideOverlay({
  videoRef,
  containerRef,
  aspect,
  maskVisible,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>
  containerRef: React.RefObject<HTMLDivElement | null>
  aspect: GuideAspect
  maskVisible: boolean
}) {
  const contentRect = useVideoContentRect(videoRef, containerRef)
  const guide = contentRect ? guideRectWithin(contentRect, aspect) : null
  if (!guide) return null

  return (
    <div className="pointer-events-none absolute inset-0 z-[4] overflow-hidden" aria-hidden="true">
      <div
        className="absolute border border-white/85"
        style={{
          left: `${guide.left}px`,
          top: `${guide.top}px`,
          width: `${guide.width}px`,
          height: `${guide.height}px`,
          boxShadow: maskVisible ? '0 0 0 9999px rgba(0, 0, 0, 0.55)' : 'none',
        }}
      >
        <div className="pointer-events-none absolute inset-[5%] border border-white/30" />
        <div className="pointer-events-none absolute inset-[10%] border border-white/45" />
      </div>
    </div>
  )
}

// Geometry traced from 剪映 11.8's 抖音预览 at a 171x304 preview frame.
// The platform chrome is a flat 50% white skeleton, not a recreation of the
// Douyin app UI: top/bottom chrome, action rail, and author/caption blocks.
function DouyinPreviewChrome() {
  return (
    <svg
      className="absolute inset-0 h-full w-full"
      viewBox="0 0 171 304"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <g fill="#fff" fillOpacity="0.5">
        <rect x="0" y="0" width="171" height="16.5" />
        <rect x="0" y="285.5" width="171" height="18.5" />
        <circle cx="155.5" cy="136" r="9.75" />
        <circle cx="155.5" cy="273" r="9" />
        <circle cx="10" cy="240.5" r="7.5" />
        <rect x="3" y="253" width="59" height="8" rx="2" />
        <rect x="3" y="263" width="130" height="20" rx="2" />
        <rect x="148.5" y="171" width="16" height="6" rx="2" />
        <rect x="148.5" y="197" width="16" height="6" rx="2" />
        <rect x="148.5" y="223" width="16" height="6" rx="2" />
        <rect x="148.5" y="251" width="16" height="6" rx="2" />
        <svg x="149" y="157" width="14" height="12" viewBox="2 3 20 18.35" preserveAspectRatio="none">
          <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
        </svg>
        <svg x="149" y="183" width="14" height="12" viewBox="3 3 18 18" preserveAspectRatio="none">
          <path
            fillRule="evenodd"
            d="M12 3C6.5 3 3 6.6 3 11c0 1.9.7 3.6 1.9 5L4 21l4.6-1.4c1 .3 2.1.4 3.4.4 5.5 0 9-3.6 9-8s-3.5-8.9-9-8.9zM8.2 9.7a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 1 0 0-2.5zM12 9.7a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 1 0 0-2.5zM15.8 9.7a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 1 0 0-2.5z"
          />
        </svg>
        <svg x="150" y="209" width="13" height="12" viewBox="2 2 20 19" preserveAspectRatio="none">
          <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
        </svg>
        <svg x="150" y="238" width="13" height="11" viewBox="2 3 20.5 15" preserveAspectRatio="none">
          <path d="M14 4.1c0-.9 1.1-1.4 1.7-.7l6.1 6.3c.4.4.4 1.1 0 1.5l-6.1 6.3c-.6.7-1.7.2-1.7-.7v-2.9c-5.3 0-8.8 1.5-11.4 4.8-.3.4-.9.2-.9-.2.1-6.3 4.3-11 12.3-11.4V4.1z" />
        </svg>
      </g>
    </svg>
  )
}

function PlatformPreviewOverlay({
  videoRef,
  containerRef,
  platform,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>
  containerRef: React.RefObject<HTMLDivElement | null>
  platform: PreviewPlatform
}) {
  const contentRect = useVideoContentRect(videoRef, containerRef)
  const frame = contentRect ? guideRectWithin(contentRect, '9:16') : null
  if (!frame || platform === 'off') return null

  return (
    <div className="pointer-events-none absolute inset-0 z-[5] overflow-hidden" aria-hidden="true">
      <div
        className="absolute overflow-hidden"
        style={{
          left: `${frame.left}px`,
          top: `${frame.top}px`,
          width: `${frame.width}px`,
          height: `${frame.height}px`,
          boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.62)',
        }}
      >
        <DouyinPreviewChrome />
      </div>
    </div>
  )
}

export default function VideoPlayer({
  videos,
  projectId,
  defaultQuality = '720p',
  canPlay1080p = true,
  canPlaySourceQuality = true,
  onRestrictedQuality,
  onApprove,
  projectTitle,
  projectDescription,
  clientName,
  isPasswordProtected,
  watermarkEnabled = true,
  isAdmin = false, // Default to false (client view)
  isGuest = false, // Default to false (full client view)
  activeVideoName,
  initialSeekTime = null,
  initialVideoIndex = 0,
  followLatestVersion = false,
  allowAssetDownload = true,
  clientCanApprove = true, // Default to true (clients can approve)
  shareToken = null,
  onDownloadToken,
  onStreamAuthExpired,
  downloadRestricted = false,
  hideDownloadButton = false, // Default to false (show download button)
  comments = [], // Default to empty array
  onCommentFocus, // Callback when timeline marker is clicked
  onVideoStateChange, // Callback to expose video state for mobile layout
  usePreviewForApprovedPlayback = false, // Default to false (use original)
  fillContainer = false, // Default to false (standard aspect ratio)
  playerSurfaceClassName = 'bg-muted/50',
  playerSurfaceColor,
  playerFrameClassName = '',
  controlsSurfaceClassName = 'bg-background',
  projectInfoClassName = 'mt-2 border-t border-border/70 lg:order-3 xl:mt-0',
  authenticatedEmail = null,
  authenticatedName = null,
  hideApprovalAction = false,
  allowComparison = true,
  onPreviousVideo,
  onNextVideo,
  hasPreviousVideo = false,
  hasNextVideo = false,
}: VideoPlayerProps) {
  const t = useTranslations('videos')
  const tControls = useTranslations('controls')
  const tShare = useTranslations('share')
  const storageProvider = useStorageProvider()
  const supportsHls = storageProvider === 's3'
  // null means automatic selection. This lets a default viewer follow a newly
  // published latest version while preserving a version chosen by the user.
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null)
  const [sourceVideoId, setSourceVideoId] = useState<string | null>(null)
  const [videoUrl, setVideoUrl] = useState<string>('')
  const [hlsUrl, setHlsUrl] = useState<string>('')
  const [sourceQualityMode, setSourceQualityMode] = useState(false)
  const [qualityFallbackNotice, setQualityFallbackNotice] = useState<string | null>(null)
  const [forcePreviewForQuality, setForcePreviewForQuality] = useState(false)
  // The rendition the viewer asked for. Kept separate from `defaultQuality`
  // because the menu can change it at runtime; it is clipped to what the
  // selected video can actually play before it reaches resolvePlaybackSource.
  const playbackSelection = useRef<'default' | 'explicit' | 'policy'>('default')
  const normalizedDefaultQuality = normalizePlaybackQuality(defaultQuality, canPlay1080p)
  const [preferredQuality, setPreferredQuality] = useState<PlaybackQuality>(normalizedDefaultQuality)
  const [retryNonce, setRetryNonce] = useState(0)
  const [retryStartTime, setRetryStartTime] = useState<number | null>(null)
  const sourceQualitySwitchRef = useRef<PendingSeek | null>(null)
  // A quality switch replaces the media source just like the source-quality
  // toggle; carry the playhead so 720 <-> 1080 does not restart at zero.
  const qualitySwitchRef = useRef<PendingSeek | null>(null)
  // Last playhead seen before a source swap. A replacement that never loads
  // metadata (dead 1080 URL) resets the element to 0 before the error arrives,
  // so the failure fallback reads this instead of starting over.
  const lastInstalledPositionRef = useRef(0)
  const sourceQualityResumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [videoCrossOrigin, setVideoCrossOrigin] = useState<'anonymous' | null>('anonymous')
  const [videoLoadFailed, setVideoLoadFailed] = useState(false)
  const [retryingPreview, setRetryingPreview] = useState(false)
  const [videoLoadFailure, setVideoLoadFailure] = useState<PlaybackFailureInfo | null>(null)
  const [reconnectingSource, setReconnectingSource] = useState(false)
  const streamAuthRetryRef = useRef<{
    event: import('@/lib/playback-telemetry').PlaybackFailureEvent
    previous: string
    issued?: string
  } | null>(null)
  const streamAuthRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const recoverySeekRef = useRef<PendingSeek | null>(null)
  const lastFailureAtRef = useRef(0)
  const manualNativeRetry = useRef<NonNullable<PlaybackFailureInfo['nativeIssue']> | null>(null)
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])
  const [installedSourceQuality, setInstalledSourceQuality] = useState(false)
  const [resolvedPlaybackQuality, setResolvedPlaybackQuality] = useState<PlaybackQuality>(normalizedDefaultQuality)
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0)
  const [guideAspect, setGuideAspect] = useState<GuideAspect>('off')
  const [guideMaskVisible, setGuideMaskVisible] = useState(false)
  const [previewPlatform, setPreviewPlatform] = useState<PreviewPlatform>('off')
  const [videoDuration, setVideoDuration] = useState(0)
  const [currentTimeState, setCurrentTimeState] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isBuffering, setIsBuffering] = useState(false)
  const [isSeeking, setIsSeeking] = useState(false)
  const [volume, setVolume] = useState(1)
  const [isMuted, setIsMuted] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [isLooping, setIsLooping] = useState(false)
  const [showControls, setShowControls] = useState(true)
  const [pendingRangeStart, setPendingRangeStart] = useState<number | null>(null)
  const [pendingRangeEnd, setPendingRangeEnd] = useState<number | null>(null)
  const [isSelectingRange, setIsSelectingRange] = useState(false)

  const videoRef = useRef<HTMLVideoElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const controlsHostRef = useRef<HTMLDivElement>(null)
  const [controlsHeight, setControlsHeight] = useState(0)

  // 播放器下面那段留给控制条的空白：只减当前空白的一半，不按固定值扣，
  // 否则控制条更高的窗口里会把缝直接吃掉。
  useLayoutEffect(() => {
    let observer: ResizeObserver | undefined
    let frame = 0
    let tries = 0
    const attach = () => {
      const target = controlsHostRef.current?.firstElementChild as HTMLElement | null
      if (!target) {
        if (tries++ < 240) frame = requestAnimationFrame(attach)
        return
      }
      const sync = () => setControlsHeight(target.getBoundingClientRect().height)
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(sync)
        observer.observe(target)
      }
      sync()
    }
    attach()
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [])
  const videoWrapperRef = useRef<HTMLDivElement>(null)
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null)
  const hasInitiallySeenRef = useRef(false) // Track if initial seek already happened
  const lastTimeUpdateRef = useRef(0) // Throttle cross-component position events
  const currentTimeRef = useRef(0)
  const frameClock = useRef(new FrameStepClock())
  const drawingEntryPendingRef = useRef<(() => void) | null>(null)
  const playIntentRef = useRef(false)
  // 只在“进入审片自动起播”这一种情况下允许一次静音兜底；用户的点播/深链 seek 不走它。
  const autoplayFallbackPendingRef = useRef(false)
  const playRequestRef = useRef<Promise<void> | null>(null)
  const playRequestIdRef = useRef(0)
  const pendingSeekRef = useRef<PendingSeek | null>(null)
  const seekResumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const seekResumePendingRef = useRef(false)
  // 连续两次 timeupdate 的播放头采样，用来分辨「停在目标外等分片」和
  // 「画面早就自己往前走了、这个 seek 其实没落地」。
  const previousSampleRef = useRef<number | null>(null)
  const seekDriftRef = useRef<number | null>(null)

  // Keep the UI responsive while a media element is waiting for its first
  // segment. The media events below remain the source of truth once playback
  // actually starts or stops.
  const requestPlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return

    if (seekResumeTimerRef.current !== null) {
      clearTimeout(seekResumeTimerRef.current)
      seekResumeTimerRef.current = null
    }
    seekResumePendingRef.current = false
    playIntentRef.current = true
    setIsBuffering(video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)

    const duration = getFiniteDuration(video)
    const isAtMediaEnd = duration !== null && video.currentTime >= duration - MEDIA_END_EPSILON_SECONDS
    const hasExplicitSeekTarget = pendingSeekRef.current !== null

    if ((video.ended || isAtMediaEnd) && !hasExplicitSeekTarget) {
      video.currentTime = 0
      currentTimeRef.current = 0
      lastTimeUpdateRef.current = 0
      setCurrentTimeState(0)
      pendingSeekRef.current = null
    }

    if (!video.paused && !video.ended) {
      setIsPlaying(true)
      return
    }

    if (playRequestRef.current) return

    const requestId = playRequestIdRef.current + 1
    playRequestIdRef.current = requestId
    let playPromise: Promise<void> | undefined
    try {
      playPromise = video.play()
    } catch (error) {
      // A synchronous play() failure leaves no playback request to settle and
      // therefore cannot emit a later pause event that clears this intent.
      // Clear it here so the next button/Space press starts a fresh request.
      playIntentRef.current = false
      setIsPlaying(false)
      setIsBuffering(false)
      logError('[PLAYER] Unable to start playback:', error)
      return
    }

    // Older browsers can return undefined. When a Promise is returned, always
    // consume its rejection so a failed seek does not leave an unhandled error
    // and a stale "playing" state in the controls.
    if (!playPromise) {
      setIsPlaying(true)
      return
    }

    setIsPlaying(true)
    const trackedPromise = playPromise
      .catch((error: unknown) => {
        if (video !== videoRef.current || requestId !== playRequestIdRef.current || !playIntentRef.current) return

        const errorName = (error as { name?: string } | null)?.name
        if (errorName !== 'AbortError') {
          logError('[PLAYER] Playback request was rejected:', error)
        }

        // Permission and codec errors will not be fixed by waiting for more
        // media. Preserve the intent for transient network/source-reset
        // failures so `canplay` can resume after HLS finishes loading. The
        // toggle handler checks the actual pending Promise, so a later click or
        // Space press can still issue a fresh request after this one settles.
        if (errorName === 'NotAllowedError') {
          // 进入审片时浏览器会拦掉带声音的自动播放。这里只对“进片即播”兜底一次：
          // 静音后重试，至少把画面放起来；播控条上的静音按钮可以恢复声音。
          if (autoplayFallbackPendingRef.current && !video.muted) {
            autoplayFallbackPendingRef.current = false
            video.muted = true
            setIsMuted(true)
            try {
              void video.play().catch(() => {
                if (video === videoRef.current && requestId === playRequestIdRef.current) {
                  playIntentRef.current = false
                  setIsPlaying(false)
                  setIsBuffering(false)
                }
              })
            } catch {
              playIntentRef.current = false
            }
          } else {
            playIntentRef.current = false
          }
        } else if (errorName === 'NotSupportedError' && !video.error) {
          playIntentRef.current = false
        }
        setIsPlaying(false)
        setIsBuffering(errorName !== 'NotAllowedError' && errorName !== 'NotSupportedError')
      })
      .finally(() => {
        if (playRequestRef.current === trackedPromise && requestId === playRequestIdRef.current) {
          playRequestRef.current = null
        }
      })

    playRequestRef.current = trackedPromise
  }, [])

  const pausePlayback = useCallback(() => {
    if (seekResumeTimerRef.current !== null) {
      clearTimeout(seekResumeTimerRef.current)
      seekResumeTimerRef.current = null
    }
    seekResumePendingRef.current = false
    playIntentRef.current = false
    autoplayFallbackPendingRef.current = false
    pendingSeekRef.current = null
    playRequestIdRef.current += 1
    const video = videoRef.current
    // Calling pause even when `paused` is already true aborts a pending
    // play() promise in browsers that keep it unresolved while buffering.
    if (video) video.pause()
    playRequestRef.current = null
    setIsPlaying(false)
    setIsBuffering(false)
    setIsSeeking(false)
  }, [])

  const togglePlayback = useCallback(() => {
    const video = videoRef.current
    if (!video) return

    // A media element can remain `paused` while an HLS fragment is being
    // fetched. A live play() promise identifies a request that a second click
    // should cancel; after a rejected request, retry instead of treating the
    // stale intent as an already-playing state.
    const hasPendingPlayRequest = playRequestRef.current !== null
    if ((streamAuthRetryRef.current && playIntentRef.current && video.error) || hasPendingPlayRequest || (!video.paused && !video.ended)) {
      pausePlayback()
    } else {
      // 用户亲手点的播放属于明确交互，不该走自动静音兜底。
      autoplayFallbackPendingRef.current = false
      requestPlay()
    }
  }, [pausePlayback, requestPlay])

  useEffect(() => {
    const handleRangeState = (event: Event) => {
      const detail = (event as CustomEvent).detail || {}
      setIsSelectingRange(Boolean(detail.active))
      setPendingRangeStart(typeof detail.startTime === 'number' ? detail.startTime : null)
      setPendingRangeEnd(typeof detail.endTime === 'number' ? detail.endTime : null)
    }
    const handleRangeEnd = (event: Event) => {
      const detail = (event as CustomEvent).detail || {}
      setPendingRangeEnd(typeof detail.time === 'number' ? detail.time : null)
    }
    window.addEventListener('commentRangeStateChanged', handleRangeState)
    window.addEventListener('commentRangeEndChanged', handleRangeEnd)
    return () => {
      window.removeEventListener('commentRangeStateChanged', handleRangeState)
      window.removeEventListener('commentRangeEndChanged', handleRangeEnd)
    }
  }, [])
  const selectedVideoIdRef = useRef<string | null>(null)

  // Keep every ready version available. Approval only controls the current
  // version's actions; it must not make older versions impossible to review.
  // Same array reference as the prop, so effects keyed on it behave identically.
  const displayVideos = videos

  const explicitVideoIndex = selectedVideoId
    ? displayVideos.findIndex((video) => video.id === selectedVideoId)
    : -1
  const automaticVideoIndex = followLatestVersion ? 0 : initialVideoIndex
  const selectedVideoIndex = explicitVideoIndex >= 0
    ? explicitVideoIndex
    : Math.max(0, Math.min(automaticVideoIndex, displayVideos.length - 1))
  const selectedVideo = displayVideos[selectedVideoIndex]
  const selectedVideoData = selectedVideo as any
  const selectedVideoIdValue = selectedVideoData?.id ?? null
  const playbackContextRef = useRef({
    videoId: selectedVideoIdValue,
    projectId,
    quality: resolvedPlaybackQuality,
  })
  useEffect(() => {
    playbackContextRef.current = {
      videoId: selectedVideoIdValue,
      projectId,
      quality: resolvedPlaybackQuality,
    }
  }, [selectedVideoIdValue, projectId, resolvedPlaybackQuality])
  const request720: ((signal: AbortSignal) => Promise<string>) | undefined = selectedVideoData?.requestPreview720
  const previewTiers = selectedVideoData?.previewTiers ?? (selectedVideoData?.originalStoragePath
    ? previewMenuTiers(selectedVideoData) : undefined)
  const pending720 = useRef<AbortController | null>(null)
  const [extra720, setExtra720] = useState<{ id: string; version: number; project: string; url: string } | null>(null)
  const [menuSize, setMenuSize] = useState<PlaybackQuality | '2160p' | null>(null)
  const selectedStreamUrl720p = selectedVideoData?.streamUrl720p ||
    (extra720 && extra720.id === selectedVideoIdValue && extra720.project === projectId &&
      extra720.version === selectedVideoData?.version ? extra720.url : '')
  const selectedStreamUrl1080p = canPlay1080p ? (selectedVideoData?.streamUrl1080p || '') : ''
  const selectedHlsUrl720p = selectedVideoData?.hlsUrl720p || ''
  const selectedSourceUrl = canPlaySourceQuality ? (selectedVideoData?.sourceUrl || '') : ''
  const selectedLocal1080Status = selectedVideoData?.local1080Status ?? null
  const selectedLocal1080Label = local1080TierLabel(selectedVideoData?.width, selectedVideoData?.height)
  const menuHls = Boolean(supportsHls && !forcePreviewForQuality && selectedHlsUrl720p)
  const menu720 = menuHls || (previewTiers?.['720p'] !== false &&
    Boolean(selectedStreamUrl720p || (previewTiers?.['720p'] && request720)))
  const local1080StatusKnown = isLocal1080StatusKnown(selectedLocal1080Status)
  const local1080DimensionsAllowed = isLocal1080AllowedForDimensions(selectedVideoData?.width, selectedVideoData?.height)
  const local1080Ready = canPlay1080p
    && local1080StatusKnown
    && local1080DimensionsAllowed
    && selectedLocal1080Status === 'READY'
    && Boolean(selectedStreamUrl1080p)
  const effectivePreferredQuality = clipPreferredQuality(preferredQuality, {
    local1080Status: local1080StatusKnown ? selectedLocal1080Status : null,
    streamUrl1080p: selectedStreamUrl1080p,
    width: selectedVideoData?.width,
    height: selectedVideoData?.height,
  }, canPlay1080p)
  // 1080 is a progressive MP4 with no HLS ladder; the HLS manifest must not
  // hijack the selection. Share links never take this branch.
  const use1080Mp4 = local1080StatusKnown && effectivePreferredQuality === '1080p'
  const sourceQualityAvailable = canPlaySourceQuality && Boolean(selectedSourceUrl)
  const sourceQualityActive = sourceQualityMode && sourceQualityAvailable
  const sourceMatchesSelectedVideo = sourceVideoId === (selectedVideo?.id ?? null)
  const activeVideoUrl = sourceMatchesSelectedVideo ? videoUrl : ''
  // The selection effect publishes both URLs and the grant kind together.
  // Do not detach HLS a render early while the old progressive URL is still installed.
  const activeHlsUrl = sourceMatchesSelectedVideo ? hlsUrl : ''
  const playbackSource = useMemo(() => {
    return resolvePlaybackSource(
      selectedVideoIdValue ? {
        id: selectedVideoIdValue || undefined,
        streamUrl720p: selectedStreamUrl720p,
        streamUrl1080p: selectedStreamUrl1080p,
        hlsUrl720p: selectedHlsUrl720p,
        sourceUrl: selectedSourceUrl,
      } : null,
      effectivePreferredQuality,
      supportsHls && !forcePreviewForQuality && !use1080Mp4,
      sourceQualityActive,
    )
  }, [
    effectivePreferredQuality,
    selectedVideoIdValue,
    selectedStreamUrl720p,
    selectedStreamUrl1080p,
    selectedHlsUrl720p,
    selectedSourceUrl,
    sourceQualityActive,
    supportsHls,
    forcePreviewForQuality,
    use1080Mp4,
  ])
  const selectedVideoComments = useMemo(
    () => filterCommentsForVideo(comments, selectedVideo?.id),
    [comments, selectedVideo?.id],
  )

  // A READY 1080 rendition can disappear while the page is open: the 5s poll
  // may deliver ERROR/NONE after a reprocess, or the viewer picks a version
  // that has no 1080 MP4 yet. Keep them on a playable rendition and preserve
  // the position instead of leaving a dead 1080 <video> behind.
  // Older versions are selectable before background tokenization finishes.
  // A READY placeholder with no signed source yet is not a missing rendition.
  const waitingForVersionGrant = canPlay1080p && local1080DimensionsAllowed &&
    selectedLocal1080Status === 'READY' && !selectedVideoData?.previewRequestFinished &&
    !selectedStreamUrl1080p && !selectedStreamUrl720p && !selectedHlsUrl720p
  const wasOnInstalledSource = sourceMatchesSelectedVideo && Boolean(activeVideoUrl || hlsUrl)
  useEffect(() => {
    if (!selectedVideoIdValue) return
    if (!local1080StatusKnown) return
    if (preferredQuality !== '1080p' || local1080Ready || waitingForVersionGrant) return

    const video = videoRef.current
    const time = video && Number.isFinite(video.currentTime) && video.currentTime > 0
      ? video.currentTime
      : currentTimeRef.current
    const resume = video ? !video.paused || playIntentRef.current : playIntentRef.current
    qualitySwitchRef.current = { time, resume }
    pendingSeekRef.current = { time, resume }
    playIntentRef.current = resume
    playbackSelection.current = 'policy'
    setPreferredQuality('720p')
    if (wasOnInstalledSource) setQualityFallbackNotice(t('qualityFallback'))
  }, [
    activeVideoUrl,
    hlsUrl,
    local1080Ready,
    local1080StatusKnown,
    preferredQuality,
    selectedVideoIdValue,
    sourceMatchesSelectedVideo,
    wasOnInstalledSource,
    waitingForVersionGrant,
    t,
  ])

  const handlePlaybackError = useCallback((info: PlaybackFailureInfo) => {
    const videoAtError = videoRef.current
    const wasPlaying = playIntentRef.current || Boolean(videoAtError && !videoAtError.paused)
    const failureTime = videoAtError && Number.isFinite(videoAtError.currentTime) && videoAtError.currentTime > 0
      ? videoAtError.currentTime
      : currentTimeRef.current > 0
        ? currentTimeRef.current
        : lastInstalledPositionRef.current
    lastFailureAtRef.current = info.nativeIssue?.position ?? failureTime
    if (info.nativeIssue) {
      currentTimeRef.current = info.nativeIssue.position
      setCurrentTimeState(info.nativeIssue.position)
    }
    playIntentRef.current = false
    pendingSeekRef.current = null
    seekDriftRef.current = null
    setReconnectingSource(false)
    setIsPlaying(false)
    setIsBuffering(false)
    setIsSeeking(false)
    const fail = (recovered: boolean) => {
      playIntentRef.current = false
      streamAuthRetryRef.current = null
      recoverySeekRef.current = null
      setVideoLoadFailure(info)
      setVideoLoadFailed(true)
      if (info.reported) return
      reportObservedFailure(videoAtError, {
        ...terminalEvidence(videoAtError, selectedVideo?.id),
        cause: info.cause,
        httpStatus: info.httpStatus,
        probeStatus: info.probeStatus,
        mediaErrorCode: info.mediaErrorCode,
        hlsErrorType: info.hlsErrorType,
        hlsErrorDetails: info.hlsErrorDetails,
        videoId: selectedVideo?.id,
        projectId,
        // HLS playback used to be logged as 720p, which made the report look
        // like a progressive-rendition problem. The HLS error source is the
        // honest label.
        quality: sourceQualityActive ? 'source' : info.hlsErrorType ? 'hls' : resolvedPlaybackQuality,
        sourceQuality: sourceQualityActive,
        recovered,
      })
    }

    if (info.controlled) { fail(false); return }

    // Progressive MediaError is terminal for this URL. Ask for one new
    // authorization for the exact same rendition, never a different tier.
    if ((info.cause === 'auth' || info.redirectedRange) && !info.reported && !activeHlsUrl && activeVideoUrl && selectedVideo?.id) {
      const quality = sourceQualityActive ? 'source' : resolvedPlaybackQuality
      const event = {
        incidentId: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
        videoId: selectedVideo.id, projectId, quality, sourceQuality: sourceQualityActive,
        cause: info.cause, mediaErrorCode: info.mediaErrorCode, probeStatus: info.probeStatus,
        httpStatus: info.httpStatus, fallback: false,
      }
      const prior = streamAuthRetryRef.current
      if (!prior) reportObservedFailure(videoRef.current, { ...event, recovered: false, position: failureTime })
      info = { ...info, reported: true }
      if (prior || !onStreamAuthExpired) { fail(false); return }
      const attempt: NonNullable<typeof streamAuthRetryRef.current> = { event, previous: activeVideoUrl }
      streamAuthRetryRef.current = attempt
      playIntentRef.current = wasPlaying
      if (failureTime > 0.1) recoverySeekRef.current = { time: failureTime, resume: wasPlaying }
      streamAuthRecoveryTimerRef.current = setTimeout(() => {
        if (streamAuthRetryRef.current === attempt && !attempt.issued) fail(false)
      }, 8000)
      const refuse = () => { if (streamAuthRetryRef.current === attempt) fail(false) }
      void onStreamAuthExpired(selectedVideo.id, quality).then(result => {
        if (streamAuthRetryRef.current !== attempt) return
        if (!result) { refuse(); return }
        if (typeof result !== 'string') return // propagated by the parent via props
        const next = new URL(result, location.href)
        const old = new URL(activeVideoUrl, location.href)
        if (next.origin !== old.origin || old.href === next.href) { refuse(); return }
        if (old.pathname.startsWith('/api/content/')) {
          if (!/^\/api\/content\/[^/]+$/.test(next.pathname) || next.pathname === old.pathname || next.search) {
            refuse()
            return
          }
          next.searchParams.set('_stream_renew', '1')
        }
        attempt.issued = next.href
        if (recoverySeekRef.current) {
          pendingSeekRef.current = { ...recoverySeekRef.current, resume: playIntentRef.current }
          recoverySeekRef.current = null
        }
        setVideoUrl(next.href)
      }).catch(refuse)
      return
    }

    // The failed presentation stays on the selected revision and frame.
    if (info.reported || sourceQualityActive || info.cause === 'decode' || info.mediaErrorCode === 3 || info.cause === 'unavailable') {
      fail(false)
      return
    }

    // Dropping crossOrigin only helps a refusal whose HTTP status the browser
    // hid (CORS/format). A probed 401/403 is auth, and a real network failure
    // must keep its cause instead of becoming a second code-4 "unsupported".
    if (info.cause === 'unsupported' && info.httpStatus === undefined && videoCrossOrigin === 'anonymous') {
      setVideoCrossOrigin(null)
      return
    }
    fail(false)
  }, [
    sourceQualityActive,
    onStreamAuthExpired, activeVideoUrl, activeHlsUrl,
    selectedVideo?.id,
    videoCrossOrigin,
    projectId,
    resolvedPlaybackQuality,
  ])

  const handlePlaybackRecovered = useCallback((recovery?: PlaybackRecoveryInfo) => {
    setVideoLoadFailed(false)
    setVideoLoadFailure(null)
    setReconnectingSource(false)
    setRetryStartTime(null)
    if (recovery?.fallback) {
      setQualityFallbackNotice(tRef.current('qualityFallback'))
    }
    if (recovery) {
      reportObservedFailure(videoRef.current, {
        cause: recovery.cause,
        httpStatus: recovery.httpStatus,
        hlsErrorType: recovery.hlsErrorType,
        videoId: selectedVideo?.id,
        projectId,
        quality: recovery.hlsErrorType ? 'hls' : resolvedPlaybackQuality,
        sourceQuality: false,
        recovered: true,
        fallback: recovery.fallback === true,
      })
    }
  }, [selectedVideo?.id, projectId, resolvedPlaybackQuality])

  const { isUsingHls, nativeWait, nativeReview } = useHlsSource({
    videoRef,
    hlsUrl: activeHlsUrl,
    videoId: selectedVideo?.id,
    projectId,
    renewStream: onStreamAuthExpired,
    latestHlsUrl: selectedHlsUrl720p,
    playbackSelection,
    progressiveQuality: installedSourceQuality ? 'source' : resolvedPlaybackQuality,
    fallbackUrl: activeVideoUrl,
    enabled: Boolean(activeHlsUrl || activeVideoUrl),
    attachmentKey: `${selectedVideo?.id ?? 'none'}:${videoCrossOrigin ?? 'no-cors'}:${retryNonce}`,
    playIntentRef,
    onPlaybackError: handlePlaybackError,
    onPlaybackRecovered: handlePlaybackRecovered,
    onPlaybackRecovering: () => setReconnectingSource(true),
    initialPosition: retryStartTime, manualNativeRetry, nativeVersion: selectedVideoData?.version,
  })

  useEffect(() => {
    const attempt = streamAuthRetryRef.current
    const video = videoRef.current
    if (!attempt || !video || !activeVideoUrl || activeHlsUrl || activeVideoUrl === attempt.previous ||
        selectedVideo?.id !== attempt.event.videoId || projectId !== attempt.event.projectId ||
        (sourceQualityActive ? 'source' : resolvedPlaybackQuality) !== attempt.event.quality) return
    if (attempt.issued && attempt.issued !== activeVideoUrl) return
    attempt.issued = activeVideoUrl
    if (streamAuthRecoveryTimerRef.current !== null) clearTimeout(streamAuthRecoveryTimerRef.current)
    return observeProgressiveAuth(video, attempt.event, () => {
      if (streamAuthRetryRef.current === attempt) streamAuthRetryRef.current = null
    })
  }, [activeVideoUrl, activeHlsUrl, selectedVideo?.id, projectId, sourceQualityActive, resolvedPlaybackQuality])

  useEffect(() => () => {
    streamAuthRetryRef.current = null
    if (streamAuthRecoveryTimerRef.current !== null) clearTimeout(streamAuthRecoveryTimerRef.current)
  }, [projectId, selectedVideo?.id, sourceQualityActive, resolvedPlaybackQuality, retryNonce])

  // Comparison mode state
  const [showComparison, setShowComparison] = useState(false)
  const comparisonOpen = Boolean(allowComparison && showComparison && displayVideos.length >= 2)
  const comparisonPresence = usePresence(comparisonOpen, 160)

  // Drawing mode state
  const [isDrawingMode, setIsDrawingMode] = useState(false)
  const drawingToolbarPresence = usePresence(isDrawingMode, 145)
  const [drawingTimecodeStart, setDrawingTimecodeStart] = useState<string>('00:00:00:00')
  const [drawingTimecodeEnd, setDrawingTimecodeEnd] = useState<string | null>(null)
  const [pendingAnnotation, setPendingAnnotation] = useState<{
    annotations: AnnotationData
    timecode: string
    timecodeEnd?: string | null
  } | null>(null)

  const annotationDrawing = useAnnotationDrawing()
  const getAnnotationData = annotationDrawing.getAnnotationData
  const resetAnnotationDrawing = annotationDrawing.reset
  const previousAnnotationVideoIdRef = useRef<string | null>(null)

  useEffect(() => {
    const currentVideoId = selectedVideo?.id ?? null
    const previousVideoId = previousAnnotationVideoIdRef.current

    if (previousVideoId && currentVideoId && previousVideoId !== currentVideoId) {
      setIsDrawingMode(false)
      setPendingAnnotation(null)
      resetAnnotationDrawing()
      window.dispatchEvent(new CustomEvent('annotationCleared'))
    }

    previousAnnotationVideoIdRef.current = currentVideoId
  }, [selectedVideo?.id, resetAnnotationDrawing])

  // A reviewer annotates the frame they can see. requestVideoFrameCallback
  // reports the media time of exactly that frame, while currentTime runs up to a
  // full frame ahead during playback and timeupdate only fires ~4 times a second.
  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const tracker = frameClock.current
    const fps = selectedVideo?.fps || 24
    tracker.reset()
    let active = true
    let handle: number | undefined
    const clear = () => tracker.seek(video.currentTime, fps, video)
    const release = () => { if (!video.paused) tracker.resume() }
    const onPresented: VideoFrameRequestCallback = (_now, meta) => {
      if (!active || videoRef.current !== video) return
      if (tracker.present(meta.mediaTime, video.currentTime, fps, video.seeking, video)) {
        drawingEntryPendingRef.current?.()
      }
      handle = video.requestVideoFrameCallback(onPresented)
    }
    video.addEventListener('seeking', clear)
    video.addEventListener('play', release)
    if (typeof video.requestVideoFrameCallback === 'function') handle = video.requestVideoFrameCallback(onPresented)
    return () => {
      active = false
      if (handle !== undefined) video.cancelVideoFrameCallback?.(handle)
      video.removeEventListener('seeking', clear)
      video.removeEventListener('play', release)
      drawingEntryPendingRef.current = null
      tracker.reset()
    }
  }, [activeVideoUrl, activeHlsUrl, selectedVideo?.id, selectedVideo?.fps])

  // 播控条和评论输入框跟着 16:9 画面走，而不是铺满更宽的播放器栏。
  useLayoutEffect(() => {
    if (!fillContainer) return
    const stage = videoWrapperRef.current
    const column = stage?.closest('[data-review-player-column]')
    if (!stage || !(column instanceof HTMLElement)) return
    const sync = () => {
      const width = stage.getBoundingClientRect().width
      if (width > 0) column.style.setProperty('--review-video-width', `${width}px`)
    }
    sync()
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(sync)
      observer.observe(stage)
    }
    return () => {
      observer?.disconnect()
    }
  }, [fillContainer, activeVideoUrl, activeHlsUrl])

  const visibleFrameTime = useCallback(() => {
    const video = videoRef.current
    if (!video) return currentTimeRef.current
    return frameClock.current.annotationTime(video, selectedVideo?.fps || 24)
  }, [selectedVideo?.fps])

  useEffect(() => {
    const handleEnterDrawing = (event: Event) => {
      const detail = (event as CustomEvent<{ tool?: DrawingTool; timecodeEnd?: string | null }>).detail
      const requestedTool = detail?.tool

      if (requestedTool) {
        annotationDrawing.setActiveTool(requestedTool)
      }

      if (isDrawingMode || drawingEntryPendingRef.current) return

      const fps = selectedVideo?.fps || 24
      const video = videoRef.current
      const begin = (seconds: number) => {
        drawingEntryPendingRef.current = null
        setDrawingTimecodeStart(secondsToTimecode(seconds, fps))
        setDrawingTimecodeEnd(detail?.timecodeEnd || null)
        setIsDrawingMode(true)
        setPendingAnnotation(null)
        annotationDrawing.reset()
      }

      // Freeze first: pausing can still leave one more frame on screen, and the
      // reviewer annotates whatever the drawing surface ends up showing.
      pausePlayback()
      if (video && typeof video.requestVideoFrameCallback === 'function') {
        const ready = () => {
          if (drawingEntryPendingRef.current !== ready) return
          window.clearTimeout(timer)
          begin(visibleFrameTime())
        }
        const timer = window.setTimeout(ready, 150)
        drawingEntryPendingRef.current = ready
        return
      }

      begin(video?.currentTime ?? currentTimeRef.current)
    }

    window.addEventListener('enterDrawingMode', handleEnterDrawing)
    return () => {
      window.removeEventListener('enterDrawingMode', handleEnterDrawing)
    }
  }, [selectedVideo?.fps, isDrawingMode, annotationDrawing, pausePlayback, visibleFrameTime])

  const handleDrawingCancel = useCallback(() => {
    setIsDrawingMode(false)
    setPendingAnnotation(null)
    annotationDrawing.reset()
    window.dispatchEvent(new CustomEvent('annotationCleared'))
  }, [annotationDrawing])

  useEffect(() => {
    if (!isDrawingMode) return

    const annotations = getAnnotationData()
    setPendingAnnotation(annotations ? {
      annotations,
      timecode: drawingTimecodeStart,
      timecodeEnd: drawingTimecodeEnd,
    } : null)

    window.dispatchEvent(new CustomEvent('annotationDraftChanged', {
      detail: {
        annotations,
        timecodeStart: drawingTimecodeStart,
        timecodeEnd: drawingTimecodeEnd,
        videoId: selectedVideo?.id,
      },
    }))
  }, [
    isDrawingMode,
    annotationDrawing.shapes,
    getAnnotationData,
    drawingTimecodeStart,
    drawingTimecodeEnd,
    selectedVideo?.id,
  ])

  useEffect(() => {
    const handleGetAnnotationDraft = (event: Event) => {
      const callback = (event as CustomEvent).detail?.callback
      if (typeof callback !== 'function' || !isDrawingMode) return

      callback({
        annotations: getAnnotationData(),
        timecodeStart: drawingTimecodeStart,
        timecodeEnd: drawingTimecodeEnd,
        videoId: selectedVideo?.id ?? null,
      })
    }
    const handleAnnotationSubmitted = () => {
      if (!isDrawingMode) return
      setIsDrawingMode(false)
    }

    window.addEventListener('getAnnotationDraft', handleGetAnnotationDraft)
    window.addEventListener('annotationSubmitted', handleAnnotationSubmitted)
    return () => {
      window.removeEventListener('getAnnotationDraft', handleGetAnnotationDraft)
      window.removeEventListener('annotationSubmitted', handleAnnotationSubmitted)
    }
  }, [
    isDrawingMode,
    getAnnotationData,
    drawingTimecodeStart,
    drawingTimecodeEnd,
    selectedVideo?.id,
  ])

  useEffect(() => {
    const clear = () => setPendingAnnotation(null)
    window.addEventListener('commentPosted', clear)
    window.addEventListener('annotationCleared', clear)
    return () => {
      window.removeEventListener('commentPosted', clear)
      window.removeEventListener('annotationCleared', clear)
    }
  }, [])

  useEffect(() => {
    if (selectedVideo?.id) {
      window.dispatchEvent(new CustomEvent('videoChanged', {
        detail: { videoId: selectedVideo.id }
      }))
      window.dispatchEvent(new CustomEvent('reviewVersionChanged', {
        detail: { videoId: selectedVideo.id, versionLabel: selectedVideo.versionLabel }
      }))
    }
  }, [selectedVideo?.id, selectedVideo?.versionLabel])

  useEffect(() => {
    const selectVersion = (event: Event) => {
      const videoId = (event as CustomEvent).detail?.videoId
      const targetIndex = displayVideos.findIndex((video) => video.id === videoId)
      if (targetIndex >= 0) setSelectedVideoId(videoId)
    }
    const openComparison = () => {
      if (allowComparison && displayVideos.length >= 2) {
        pausePlayback()
        setShowComparison(true)
      }
    }
    window.addEventListener('selectReviewVersion', selectVersion)
    window.addEventListener('openReviewComparison', openComparison)
    return () => {
      window.removeEventListener('selectReviewVersion', selectVersion)
      window.removeEventListener('openReviewComparison', openComparison)
    }
  }, [allowComparison, displayVideos, pausePlayback])

  useEffect(() => {
    selectedVideoIdRef.current = selectedVideo?.id ?? null
  }, [selectedVideo?.id])

  useEffect(() => {
    const video = videoRef.current
    pausePlayback()
    if (video) video.currentTime = 0

    currentTimeRef.current = 0
    lastInstalledPositionRef.current = 0
    lastTimeUpdateRef.current = 0
    previousSampleRef.current = null
    seekDriftRef.current = null
    setCurrentTimeState(0)
    setVideoDuration(0)
    setIsPlaying(false)
    setIsBuffering(false)
    setIsSeeking(false)
    setPendingRangeStart(null)
    setPendingRangeEnd(null)
    setIsSelectingRange(false)

    // The selected version is the identity of the keyed video element.
    // Its display name may change before, with or after the new version.
    // Only a real selection change arms the existing review autoplay.
    autoplayFallbackPendingRef.current = Boolean(selectedVideo?.id)
    playIntentRef.current = Boolean(selectedVideo?.id)

    window.dispatchEvent(new CustomEvent('videoPositionChanged', {
      detail: { time: 0, videoId: selectedVideo?.id ?? null },
    }))
  }, [selectedVideo?.id, pausePlayback])

  useEffect(() => {
    // Drop stale manual version choices when entering a different group.
    // The matching-source guard already hides the old URLs. A second pause
    // here would cancel the intent just recorded for the newly selected ID.
    if (selectedVideoId && explicitVideoIndex < 0 && displayVideos.length) setSelectedVideoId(null)
  }, [selectedVideoId, explicitVideoIndex, displayVideos.length])

  useEffect(() => {
    setSelectedVideoId(null)
  }, [followLatestVersion, initialVideoIndex])

  // URL timestamps apply to the newly selected video as well. Reset the
  // one-shot guard when the review item changes, while preserving the current
  // position across a same-video HLS/MP4 source fallback.
  useEffect(() => {
    hasInitiallySeenRef.current = false
    sourceQualitySwitchRef.current = null
    qualitySwitchRef.current = null
    if (sourceQualityResumeTimerRef.current !== null) {
      clearTimeout(sourceQualityResumeTimerRef.current)
      sourceQualityResumeTimerRef.current = null
    }
    if (streamAuthRecoveryTimerRef.current !== null) {
      clearTimeout(streamAuthRecoveryTimerRef.current)
      streamAuthRecoveryTimerRef.current = null
    }
  }, [selectedVideo?.id])

  // A re-minted URL for the same video must keep the recovery position, so
  // only a real video change discards it.
  useEffect(() => {
    recoverySeekRef.current = null
    setRetryStartTime(null)
    lastFailureAtRef.current = 0
    setForcePreviewForQuality(false)
    setQualityFallbackNotice(null)
  }, [selectedVideo?.id])

  // 复位 effect 立好播放意图之后，源一就绪就起播：缓存命中时立即播，否则挂一次性
  // loadeddata/canplay。用户主动暂停会把意图清掉，这里也就不会再抢播。
  useEffect(() => {
    if (!playIntentRef.current || !(activeVideoUrl || activeHlsUrl)) return

    const video = videoRef.current
    if (!video) return
    // 换清晰度/源回退时的位置恢复由 pendingSeek + canplay 负责，别在这里抢跑。
    if (pendingSeekRef.current) return

    if (video.currentSrc && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      requestPlay()
      return
    }

    const tryStart = () => {
      if (playIntentRef.current) requestPlay()
    }
    video.addEventListener('loadeddata', tryStart, { once: true })
    video.addEventListener('canplay', tryStart, { once: true })
    return () => {
      video.removeEventListener('loadeddata', tryStart)
      video.removeEventListener('canplay', tryStart)
    }
  }, [selectedVideo?.id, activeVideoUrl, activeHlsUrl, requestPlay])

  useEffect(() => () => {
    if (sourceQualityResumeTimerRef.current !== null) {
      clearTimeout(sourceQualityResumeTimerRef.current)
    }
    if (streamAuthRecoveryTimerRef.current !== null) {
      clearTimeout(streamAuthRecoveryTimerRef.current)
    }
  }, [])

  // Safety check: ensure selectedVideo exists before accessing properties
  const isVideoApproved = selectedVideo ? (selectedVideo as any).approved === true : false

  const priorSource = useRef<typeof playbackSource | null>(null)
  useEffect(() => {
    const previous = priorSource.current
    priorSource.current = playbackSource
    // The MSE loader consumes refreshed credentials in place. Changing either
    // src here would flush the buffered media and reset the user's intent.
    if (previous?.hlsUrl && playbackSource.hlsUrl && previous.videoId === playbackSource.videoId &&
        previous.quality === playbackSource.quality && !qualitySwitchRef.current && !sourceQualitySwitchRef.current &&
        Hls.isSupported()) return
    const sourceSwitchIntent = sourceQualitySwitchRef.current
    const qualitySwitchIntent = qualitySwitchRef.current
    const switchIntent = sourceSwitchIntent ?? qualitySwitchIntent
    if (!switchIntent) {
      const videoBeforeSwap = videoRef.current
      const positionBeforeSwap = videoBeforeSwap && Number.isFinite(videoBeforeSwap.currentTime)
        ? videoBeforeSwap.currentTime
        : 0
      if (positionBeforeSwap > 0.1) lastInstalledPositionRef.current = positionBeforeSwap
      currentTimeRef.current = 0
    }
    // Publish URL and the matching grant kind together. Otherwise choosing
    // source quality could briefly preflight a preview token as an original.
    setInstalledSourceQuality(sourceQualityActive)
    setResolvedPlaybackQuality(playbackSource.quality)
    setVideoCrossOrigin('anonymous')
    setVideoLoadFailed(false)
    setVideoLoadFailure(null)
    setReconnectingSource(false)
    setVideoUrl(playbackSource.url)
    setHlsUrl(playbackSource.hlsUrl)
    setSourceVideoId(playbackSource.videoId)
    if (switchIntent) {
      pendingSeekRef.current = { time: switchIntent.time, resume: switchIntent.resume }
      sourceQualitySwitchRef.current = null
      qualitySwitchRef.current = null
    } else if (recoverySeekRef.current) {
      pendingSeekRef.current = { ...recoverySeekRef.current, resume: playIntentRef.current }
      recoverySeekRef.current = null
    }
  }, [playbackSource, sourceQualityActive])

  const retryPlayback = useCallback(() => {
    const video = videoRef.current
    manualNativeRetry.current = activeHlsUrl ? (videoLoadFailed ? videoLoadFailure?.nativeIssue ?? null : nativeReview) : null
    const at = manualNativeRetry.current?.position ?? (lastFailureAtRef.current ||
      (video && Number.isFinite(video.currentTime) ? video.currentTime : 0) ||
      currentTimeRef.current)
    setRetryStartTime(at > 0.1 ? at : null)
    playIntentRef.current = true
    streamAuthRetryRef.current = null
    setVideoLoadFailed(false)
    setVideoLoadFailure(null)
    setReconnectingSource(false)
    setQualityFallbackNotice(null)
    setForcePreviewForQuality(false)
    setRetryNonce((value) => value + 1)
  }, [activeHlsUrl, videoLoadFailed, videoLoadFailure, nativeReview])

  useLayoutEffect(() => {
    playbackSelection.current = 'default'
  }, [selectedVideoIdValue, projectId])

  useLayoutEffect(() => () => {
    pending720.current?.abort()
    pending720.current = null
  }, [projectId, selectedVideoIdValue, selectedVideoData?.version, request720, menu720, showComparison, shareToken])

  const handleToggleSourceQuality = useCallback(() => {
    pending720.current?.abort()
    pending720.current = null
    if (!sourceQualityAvailable) return
    const video = videoRef.current
    const time = video && Number.isFinite(video.currentTime)
      ? video.currentTime
      : currentTimeRef.current
    const resume = video ? !video.paused || playIntentRef.current : playIntentRef.current
    const switchTarget = { time, resume }
    // Set the seek intent before the source swap starts. A local file can emit
    // `canplay` before the render effect that would otherwise install it.
    sourceQualitySwitchRef.current = switchTarget
    pendingSeekRef.current = switchTarget
    playIntentRef.current = resume
    if (sourceQualityResumeTimerRef.current !== null) {
      clearTimeout(sourceQualityResumeTimerRef.current)
      sourceQualityResumeTimerRef.current = null
    }
    if (resume) {
      // A source reset can emit a late pause after canplay. Retry once; a real
      // pause clears playIntentRef, so this cannot override the viewer.
      sourceQualityResumeTimerRef.current = setTimeout(() => {
        sourceQualityResumeTimerRef.current = null
        const current = videoRef.current
        if (current && playIntentRef.current && current.paused) {
          void current.play().catch(() => {})
        }
      }, 700)
    }
    playbackSelection.current = 'explicit'
    setSourceQualityMode((previous) => !previous)
  }, [sourceQualityAvailable])

  // The menu only offers renditions that exist. 720 keeps HLS/720 MP4, 1080
  // swaps to the progressive MP4 and turns the original-quality mode off so the
  // source URL cannot win over the explicit choice.
  const menu1080 = local1080Ready && previewTiers?.['1080p'] !== false
  const handleSelectQuality = useCallback(async (quality: '720p' | '1080p') => {
    if (quality === '1080p' && !canPlay1080p) {
      onRestrictedQuality?.('hd_1080_playback')
      return
    }
    if (quality === '720p' ? !menu720 : !menu1080) return
    if (quality === '720p' && pending720.current) return
    pending720.current?.abort()
    pending720.current = null
    if (quality === resolvedPlaybackQuality && !sourceQualityActive) return

    // Keep the current source running while the selected, non-default tier
    // is authorized. A later choice, version change or unmount wins.
    if (quality === '720p' && !menuHls && !selectedStreamUrl720p) {
      if (!request720 || !selectedVideoIdValue) return
      const controller = new AbortController()
      pending720.current = controller
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      const token = await request720(signal).catch(() => '')
      if (pending720.current !== controller) return
      pending720.current = null
      if (signal.aborted || typeof token !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(token)) {
        setQualityFallbackNotice(tControls('qualityUnavailable'))
        return
      }
      setExtra720({ id: selectedVideoIdValue, version: selectedVideoData.version, project: projectId,
        url: '/api/content/' + token })
    }

    const video = videoRef.current
    const time = video && Number.isFinite(video.currentTime) ? video.currentTime : currentTimeRef.current
    const resume = video ? !video.paused || playIntentRef.current : playIntentRef.current
    const switchTarget = { time, resume }
    qualitySwitchRef.current = switchTarget
    pendingSeekRef.current = switchTarget
    playIntentRef.current = resume
    if (sourceQualityMode) setSourceQualityMode(false)
    setQualityFallbackNotice(null)
    playbackSelection.current = 'explicit'
    setPreferredQuality(quality)
  }, [canPlay1080p, onRestrictedQuality, menu720, menu1080, menuHls, projectId, request720, resolvedPlaybackQuality, selectedStreamUrl720p,
    selectedVideoIdValue, selectedVideoData?.version, sourceQualityActive, sourceQualityMode, tControls])

  const handleTimelineSeek = useCallback((timestamp: number, resume = false) => {
    const video = videoRef.current
    if (!video || !Number.isFinite(timestamp)) return

    // A queued timeline debounce belongs to an older intent; tell the controls
    // to drop it (and its preview value) before this seek takes effect.
    window.dispatchEvent(new CustomEvent('externalSeekIntent'))

    const target = clampMediaTime(video, timestamp)
    const shouldResume = resume === true

    if (shouldResume) {
      if (seekResumeTimerRef.current !== null) clearTimeout(seekResumeTimerRef.current)
      seekResumePendingRef.current = true
      playIntentRef.current = true
    } else {
      pausePlayback()
    }

    pendingSeekRef.current = { time: target, resume: shouldResume }
    seekDriftRef.current = null
    setIsSeeking(true)
    setIsBuffering(!isTimeBuffered(video, target))

    try {
      video.currentTime = target
    } catch (error) {
      pendingSeekRef.current = null
      setIsSeeking(false)
      setIsBuffering(false)
      logError('[PLAYER] Unable to seek video:', error)
      return
    }

    currentTimeRef.current = target
    setCurrentTimeState(target)
    lastTimeUpdateRef.current = 0
    window.dispatchEvent(new CustomEvent('videoSeekRequested', {
      detail: { time: target, videoId: selectedVideoIdRef.current },
    }))
    window.dispatchEvent(new CustomEvent('videoPositionChanged', {
      detail: { time: target, videoId: selectedVideoIdRef.current }
    }))

    // Wait for a short quiet period before resuming. Rapid clicks otherwise
    // create a play/pause request for every intermediate timestamp and abort
    // the HLS fragment that was just requested. Only the final seek resumes.
    if (shouldResume) {
      seekResumeTimerRef.current = setTimeout(() => {
        seekResumeTimerRef.current = null
        seekResumePendingRef.current = false
        if (playIntentRef.current) requestPlay()
      }, SEEK_RESUME_DEBOUNCE_MS)
    }
  }, [pausePlayback, requestPlay])

  useEffect(() => {
    const video = videoRef.current
    if (initialSeekTime !== null && video && (activeHlsUrl || activeVideoUrl) && !hasInitiallySeenRef.current) {
      const handleLoadedMetadata = () => {
        if (video && initialSeekTime !== null) {
          const duration = video.duration
          const seekTime = Number.isFinite(duration) && duration > 0
            ? Math.min(Math.max(0, initialSeekTime), duration)
            : Math.max(0, initialSeekTime)

          // 进入审片默认直接播放：深链时间点/上次进度先落位，然后沿续播路径起播。
          // 浏览器拦有声自动播放时由 requestPlay 做一次静音兜底。
          handleTimelineSeek(seekTime, true)

          hasInitiallySeenRef.current = true
        }
      }

      if (video.readyState >= 1) {
        handleLoadedMetadata()
      } else {
        video.addEventListener('loadedmetadata', handleLoadedMetadata, { once: true })
      }

      return () => {
        video.removeEventListener('loadedmetadata', handleLoadedMetadata)
      }
    }
  }, [activeHlsUrl, activeVideoUrl, initialSeekTime, handleTimelineSeek])


  useEffect(() => {
    const handleGetCurrentTime = (e: CustomEvent) => {
      if (e.detail.callback) {
        // The frame on screen, not the throttled timeline display value.
        e.detail.callback(visibleFrameTime(), selectedVideoIdRef.current)
      }
    }

    window.addEventListener('getCurrentTime' as any, handleGetCurrentTime as EventListener)
    return () => {
      window.removeEventListener('getCurrentTime' as any, handleGetCurrentTime as EventListener)
    }
  }, [visibleFrameTime])

  useEffect(() => {
    const handleGetSelectedVideoId = (e: CustomEvent) => {
      if (e.detail.callback) {
        e.detail.callback(selectedVideoIdRef.current)
      }
    }

    window.addEventListener('getSelectedVideoId' as any, handleGetSelectedVideoId as EventListener)
    return () => {
      window.removeEventListener('getSelectedVideoId' as any, handleGetSelectedVideoId as EventListener)
    }
  }, [])


  useEffect(() => {
    let seekTimer: ReturnType<typeof setTimeout> | null = null

    const handleSeekToTime = (e: CustomEvent) => {
      const { timestamp, videoId } = e.detail

      if (videoId && videoId !== selectedVideo?.id) {
        const targetVideoIndex = displayVideos.findIndex(v => v.id === videoId)
        if (targetVideoIndex !== -1) {
          setSelectedVideoId(videoId)
          if (seekTimer !== null) clearTimeout(seekTimer)
          seekTimer = setTimeout(() => {
            if (videoRef.current) {
              handleTimelineSeek(timestamp, false)
              videoRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
            }
          }, 500)
          return
        }
      }

      // Same video - just seek
      if (videoRef.current) {
        handleTimelineSeek(timestamp, false)
        videoRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }

    window.addEventListener('seekToTime' as any, handleSeekToTime as EventListener)
    return () => {
      if (seekTimer !== null) clearTimeout(seekTimer)
      window.removeEventListener('seekToTime' as any, handleSeekToTime as EventListener)
    }
  }, [selectedVideo?.id, displayVideos, handleTimelineSeek])

  useEffect(() => {
    const handlePauseForComment = () => {
      pausePlayback()
    }

    window.addEventListener('pauseVideoForComment', handlePauseForComment)
    return () => {
      window.removeEventListener('pauseVideoForComment', handlePauseForComment)
    }
  }, [pausePlayback])

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed
    }
  }, [playbackSpeed])


  const handleFrameStep = useCallback((direction: 'forward' | 'backward') => {
    const video = videoRef.current
    if (!video || !selectedVideo?.fps || video.error) return
    const target = frameClock.current.step(video.currentTime, selectedVideo.fps,
      video.duration, direction === 'forward', video.seeking)
    handleTimelineSeek(target, false)
    window.dispatchEvent(new CustomEvent('videoTimeUpdated', {
      detail: { time: target, videoId: selectedVideoIdRef.current },
    }))
  }, [handleTimelineSeek, selectedVideo?.fps])

  // Keyboard shortcuts: Ctrl+Space (play/pause), Ctrl+,/. (speed), Ctrl+/ (reset speed), Ctrl+J/L (frame step)
  useEffect(() => {
    const handleKeyboard = (e: KeyboardEvent) => {
      if (!videoRef.current) return

      const video = videoRef.current

      const target = e.target as HTMLElement | null
      if (target?.closest('[data-review-popup], [data-review-popup-trigger]')) return
      const isEditableTarget = Boolean(
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      )

      // Space: Play/Pause from anywhere in the review screen
      if (e.code === 'Space' && !isEditableTarget) {
        e.preventDefault()
        e.stopPropagation()
        togglePlayback()
        return
      }

      // Ctrl+, or Ctrl+<: Decrease speed by 0.25x
      if (e.ctrlKey && (e.code === 'Comma' || e.key === '<')) {
        e.preventDefault()
        e.stopPropagation()
        setPlaybackSpeed(prev => Math.max(0.25, prev - 0.25))
        return
      }

      // Ctrl+. or Ctrl+>: Increase speed by 0.25x
      if (e.ctrlKey && (e.code === 'Period' || e.key === '>')) {
        e.preventDefault()
        e.stopPropagation()
        setPlaybackSpeed(prev => Math.min(2.0, prev + 0.25))
        return
      }

      // Ctrl+/: Reset speed to 1.0x
      if (e.ctrlKey && (e.code === 'Slash' || e.key === '/' || e.key === '?')) {
        e.preventDefault()
        e.stopPropagation()
        setPlaybackSpeed(1.0)
        return
      }

      if (e.ctrlKey && (e.code === 'KeyJ' || e.code === 'KeyL')) {
        e.preventDefault()
        e.stopPropagation()
        handleFrameStep(e.code === 'KeyL' ? 'forward' : 'backward')
        return
      }
    }

    // Use capture phase to intercept events before they reach other elements
    window.addEventListener('keydown', handleKeyboard, { capture: true })
    return () => {
      window.removeEventListener('keydown', handleKeyboard, { capture: true })
    }
  }, [selectedVideo, togglePlayback, handleFrameStep])

  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current
    if (!video || (!video.hasAttribute('src') && !video.currentSrc && lastFailureAtRef.current > 0)) return

    const time = clampMediaTime(video, video.currentTime)
    const previousSample = previousSampleRef.current
    previousSampleRef.current = time
    const pendingSeek = pendingSeekRef.current

    // A source can emit one more timeupdate for its previous buffer after a
    // seek. Keep the requested position visible until the new range is ready.
    if (pendingSeek) {
      const pendingTarget = getPendingSeekTarget(video, pendingSeek)
      if (Math.abs(time - pendingTarget) > judgeSeekDrift.NEAR_TARGET_SECONDS) {
        const drift = judgeSeekDrift({
          targetTime: pendingTarget,
          playheadTime: time,
          previousDriftTime: seekDriftRef.current,
          paused: video.paused,
        })
        seekDriftRef.current = drift.driftTime
        if (!drift.stale) return
        // 播放头连着两次自己往前走 ⇒ 这个目标永远不会落地。丢掉它并关圈，
        // 否则 playing / seeked / canplay 都不会再来，圈就永久钉在转。
        pendingSeekRef.current = null
        setIsSeeking(false)
        setIsBuffering(false)
      } else {
        seekDriftRef.current = null
      }
    } else if (previousSample !== null && !video.paused
      && time - previousSample >= judgeSeekDrift.PROGRESS_SECONDS - 1e-9) {
      // 通用兜底：timeupdate 能带着播放头前进就证明没在等数据。真卡住时这个
      // 事件根本不会发，所以这条不会误关——它正是 requestPlay 打开圈又提前
      // return 那条路唯一的出口。
      setIsBuffering(false)
    }

    currentTimeRef.current = time
    const now = Date.now()
    if (now - lastTimeUpdateRef.current < POSITION_EVENT_INTERVAL_MS) return

    window.dispatchEvent(new CustomEvent('videoPositionChanged', {
      detail: { time, videoId: selectedVideoIdRef.current }
    }))
    lastTimeUpdateRef.current = now

    if (pendingSeek && hasReachedPendingSeek(video, pendingSeek)) {
      pendingSeekRef.current = null
      setIsSeeking(false)
      setIsBuffering(false)
    }
  }, [])

  const handleLoadedMetadata = useCallback(() => {
    if (videoRef.current) {
      const video = videoRef.current
      const size = presentedTier(video.videoWidth, video.videoHeight)
      setMenuSize(size === 'unknown' ? null : size)
      const duration = getFiniteDuration(video)
      if (duration !== null) setVideoDuration(duration)
      setVolume(video.volume)
      setIsMuted(video.muted)
      const pendingSeek = pendingSeekRef.current
      if (pendingSeek) {
        const target = clampMediaTime(video, pendingSeek.time)
        try {
          if (Math.abs(video.currentTime - target) > 0.05) video.currentTime = target
        } catch {
          // The next media event retries the target.
        }
        if (pendingSeek.resume && playIntentRef.current) requestPlay()
      }
    }
  }, [requestPlay])

  const handleDurationChange = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    const duration = getFiniteDuration(video)
    if (duration !== null) {
      setVideoDuration((currentDuration) => currentDuration === duration ? currentDuration : duration)
    }
  }, [])

  const handleVolumeChange = useCallback((newVolume: number) => {
    if (videoRef.current) {
      videoRef.current.volume = newVolume
      setVolume(newVolume)
      if (newVolume > 0 && isMuted) {
        videoRef.current.muted = false
        setIsMuted(false)
      }
    }
  }, [isMuted])

  const handleToggleMute = useCallback(() => {
    if (videoRef.current) {
      videoRef.current.muted = !videoRef.current.muted
      setIsMuted(videoRef.current.muted)
    }
  }, [])

  const handleToggleLoop = useCallback(() => {
    setIsLooping(prev => !prev)
  }, [])

  const handleToggleFullscreen = useCallback(() => {
    if (!containerRef.current || !videoRef.current) return

    // Mobile devices (especially iOS) need special handling
    const isMobile = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    const video = videoRef.current as any // Type cast for webkit APIs
    
    if (!document.fullscreenElement) {
      if (isMobile && video.webkitEnterFullscreen) {
        try {
          video.webkitEnterFullscreen()
          setIsFullscreen(true)
        } catch (error) {
          logError('Failed to enter fullscreen:', error)
        }
      } else if (isMobile && video.requestFullscreen) {
        try {
          video.requestFullscreen()
          setIsFullscreen(true)
        } catch (error) {
          logError('Failed to enter fullscreen:', error)
        }
      } else if (containerRef.current.requestFullscreen) {
        try {
          containerRef.current.requestFullscreen()
          setIsFullscreen(true)
        } catch (error) {
          logError('Failed to enter fullscreen:', error)
        }
      }
    } else {
      try {
        document.exitFullscreen()
        setIsFullscreen(false)
      } catch (error) {
        logError('Failed to exit fullscreen:', error)
      }
    }
  }, [])

  const resetControlsTimeout = useCallback(() => {
    if (controlsTimeoutRef.current) {
      clearTimeout(controlsTimeoutRef.current)
    }
    setShowControls(true)
  }, [])

  useEffect(() => {
    if (isPlaying) {
      resetControlsTimeout()
    } else {
      setShowControls(true)
      if (controlsTimeoutRef.current) {
        clearTimeout(controlsTimeoutRef.current)
      }
    }
  }, [isPlaying, resetControlsTimeout])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const handlePlay = () => {
      if (!playIntentRef.current) {
        if (!video.paused) video.pause()
        return
      }
      setIsPlaying(true)
      resetControlsTimeout()
    }
    const handlePlaying = () => {
      if (!playIntentRef.current) {
        if (!video.paused) video.pause()
        setIsPlaying(false)
        return
      }
      // 真正播起来了，自动静音兜底就不再适用；后续播放问题按用户意图处理。
      autoplayFallbackPendingRef.current = false
      setVideoLoadFailed(false)
      setVideoLoadFailure(null)
      setReconnectingSource(false)
      setIsPlaying(true)
      setIsBuffering(false)
      const pendingSeek = pendingSeekRef.current
      if (!pendingSeek) {
        setIsSeeking(false)
      } else {
        const reachedTarget = hasReachedPendingSeek(video, pendingSeek)
        if (reachedTarget) {
          pendingSeekRef.current = null
          setIsSeeking(false)
          setIsBuffering(false)
        } else {
          // `playing` may fire for the old buffer before the requested HLS
          // fragment has been appended. Keep the seek intent alive.
          setIsBuffering(true)
          setIsSeeking(true)
          if (!pendingSeek.resume && !video.paused) video.pause()
          try {
            const pendingTarget = getPendingSeekTarget(video, pendingSeek)
            if (Math.abs(video.currentTime - pendingTarget) > 0.05) {
              video.currentTime = pendingTarget
            }
          } catch {
            // The next media event will retry the target position.
          }
        }
      }
      resetControlsTimeout()
    }
    const handlePause = () => {
      setIsPlaying(false)
      if (Number.isFinite(video.currentTime) && (video.hasAttribute('src') || video.currentSrc || !lastFailureAtRef.current)) {
        const pendingSeek = pendingSeekRef.current
        const actualTime = clampMediaTime(video, video.currentTime)
        // A pause emitted during a source reset can still expose the previous
        // buffer. Keep the requested position visible until the new source
        // confirms it rather than writing the stale value into the controls.
        currentTimeRef.current = pendingSeek
          ? getPendingSeekTarget(video, pendingSeek)
          : actualTime
        setCurrentTimeState(currentTimeRef.current)
      }
      // A source swap (for example HLS -> MP4 fallback) can emit `pause`
      // while the user still intends to play. Explicit pausePlayback() clears
      // the intent before calling pause(), so preserve it here when present.
    }
    const handleWaitingOrStalled = () => {
      if (playIntentRef.current || !video.paused) {
        setIsBuffering(true)
      }
    }
    const handleSeeking = () => {
      setIsSeeking(true)
      if (playIntentRef.current || !video.paused) {
        setIsBuffering(true)
      }
    }
    const handleSeeked = () => {
      const pendingSeek = pendingSeekRef.current
      if (!pendingSeek) {
        setIsSeeking(false)
        return
      }

      // HLS can dispatch `seeked` before the target fragment is appended. Let
      // `canplay` retry rather than clearing the user's play intent here.
      const reachedTarget = hasReachedPendingSeek(video, pendingSeek)
      if (reachedTarget) {
        pendingSeekRef.current = null
        setIsSeeking(false)
        setIsBuffering(false)
        if (pendingSeek.resume && video.paused && playIntentRef.current && !seekResumePendingRef.current) {
          requestPlay()
        }
      } else {
        // `seeked` only means the media element accepted the timestamp. HLS
        // may still be fetching the corresponding fragment, so keep the
        // pending intent and ask the element to remain at the target.
        setIsSeeking(true)
        setIsBuffering(true)
        try {
          const pendingTarget = getPendingSeekTarget(video, pendingSeek)
          if (Math.abs(video.currentTime - pendingTarget) > 0.05) {
            video.currentTime = pendingTarget
          }
        } catch {
          // A later canplay/seeking event will retry the position.
        }
      }
    }
    const handleCanPlay = () => {
      const pendingSeek = pendingSeekRef.current
      if (pendingSeek) {
        const pendingTarget = getPendingSeekTarget(video, pendingSeek)
        const reachedTarget = Math.abs(video.currentTime - pendingTarget) <= 0.5
        const targetBuffered = reachedTarget && isTimeBuffered(video, pendingTarget)

        // `canplay` can describe an older buffered range while a seek is still
        // being applied. Starting playback here would resume from that old
        // range and leave the requested HLS fragment waiting indefinitely.
        if (!reachedTarget) {
          setIsSeeking(true)
          setIsBuffering(true)
          try {
            if (Math.abs(video.currentTime - pendingTarget) > 0.05) {
              video.currentTime = pendingTarget
            }
          } catch {
            // The media element will retry the seek on its next metadata/event.
          }
          return
        }

        if (!targetBuffered) {
          setIsSeeking(true)
          setIsBuffering(true)
          return
        }

        if (pendingSeek.resume && playIntentRef.current && video.paused && !seekResumePendingRef.current) {
          requestPlay()
          return
        }

        pendingSeekRef.current = null
        setIsSeeking(false)
        setIsBuffering(false)
        return
      }
      if (playIntentRef.current && video.paused && !playRequestRef.current && !seekResumePendingRef.current) {
        // A transient play() rejection leaves the media paused but no request
        // in flight. Retry when the browser reports that data is available.
        requestPlay()
        return
      }
      if (!video.paused) setIsBuffering(false)
    }
    const handleEnded = () => {
      playIntentRef.current = false
      pendingSeekRef.current = null
      setIsPlaying(false)
      setIsBuffering(false)
      setIsSeeking(false)
      currentTimeRef.current = getFiniteDuration(video) ?? currentTimeRef.current
      setCurrentTimeState(currentTimeRef.current)
    }
    const handleVolumeChangeEvent = () => {
      setVolume(video.volume)
      setIsMuted(video.muted)
    }

    video.addEventListener('play', handlePlay)
    video.addEventListener('playing', handlePlaying)
    video.addEventListener('pause', handlePause)
    video.addEventListener('waiting', handleWaitingOrStalled)
    video.addEventListener('stalled', handleWaitingOrStalled)
    video.addEventListener('seeking', handleSeeking)
    video.addEventListener('seeked', handleSeeked)
    video.addEventListener('canplay', handleCanPlay)
    video.addEventListener('canplaythrough', handleCanPlay)
    video.addEventListener('durationchange', handleLoadedMetadata)
    video.addEventListener('ended', handleEnded)
    video.addEventListener('volumechange', handleVolumeChangeEvent)

    return () => {
      video.removeEventListener('play', handlePlay)
      video.removeEventListener('playing', handlePlaying)
      video.removeEventListener('pause', handlePause)
      video.removeEventListener('waiting', handleWaitingOrStalled)
      video.removeEventListener('stalled', handleWaitingOrStalled)
      video.removeEventListener('seeking', handleSeeking)
      video.removeEventListener('seeked', handleSeeked)
      video.removeEventListener('canplay', handleCanPlay)
      video.removeEventListener('canplaythrough', handleCanPlay)
      video.removeEventListener('durationchange', handleLoadedMetadata)
      video.removeEventListener('ended', handleEnded)
      video.removeEventListener('volumechange', handleVolumeChangeEvent)
    }
  }, [handleLoadedMetadata, requestPlay, resetControlsTimeout, selectedVideo?.id])

  useEffect(() => {
    const handleFullscreenChange = () => {
      const isCurrentlyFullscreen = !!(
        document.fullscreenElement ||
        (document as any).webkitFullscreenElement ||
        (document as any).mozFullScreenElement ||
        (document as any).msFullscreenElement
      )
      setIsFullscreen(isCurrentlyFullscreen)
    }

    const video = videoRef.current
    if (video) {
      const handleWebkitBegin = () => setIsFullscreen(true)
      const handleWebkitEnd = () => setIsFullscreen(false)
      
      video.addEventListener('webkitbeginfullscreen', handleWebkitBegin)
      video.addEventListener('webkitendfullscreen', handleWebkitEnd)
      
      // Standard fullscreen events
      document.addEventListener('fullscreenchange', handleFullscreenChange)
      document.addEventListener('webkitfullscreenchange', handleFullscreenChange)
      document.addEventListener('mozfullscreenchange', handleFullscreenChange)
      document.addEventListener('MSFullscreenChange', handleFullscreenChange)
      
      return () => {
        video.removeEventListener('webkitbeginfullscreen', handleWebkitBegin)
        video.removeEventListener('webkitendfullscreen', handleWebkitEnd)
        document.removeEventListener('fullscreenchange', handleFullscreenChange)
        document.removeEventListener('webkitfullscreenchange', handleFullscreenChange)
        document.removeEventListener('mozfullscreenchange', handleFullscreenChange)
        document.removeEventListener('MSFullscreenChange', handleFullscreenChange)
      }
    }
  }, [])

  useEffect(() => {
    const container = containerRef.current
    const controlsTimeout = controlsTimeoutRef.current

    const handleInteraction = () => {
      resetControlsTimeout()
    }

    if (container) {
      container.addEventListener('mousemove', handleInteraction)
      container.addEventListener('touchstart', handleInteraction)
    }

    return () => {
      if (container) {
        container.removeEventListener('mousemove', handleInteraction)
        container.removeEventListener('touchstart', handleInteraction)
      }
      if (controlsTimeout) {
        clearTimeout(controlsTimeout)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying])



  // Expose video state to parent for mobile layout
  useEffect(() => {
    if (onVideoStateChange && selectedVideo) {
      onVideoStateChange({
        selectedVideo,
        selectedVideoIndex,
        isVideoApproved,
        displayVideos,
        displayLabel: isVideoApproved ? t('approvedVersion') : selectedVideo.versionLabel,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedVideo?.id, selectedVideo?.reviewStatus, selectedVideoIndex, isVideoApproved])

  const handleRangeStartChange = useCallback((time: number) => {
    setPendingRangeStart(time)
    window.dispatchEvent(new CustomEvent('commentRangeStartChanged', {
      detail: { time, videoId: selectedVideo?.id },
    }))
  }, [selectedVideo?.id])

  const handleRangeEndChange = useCallback((time: number) => {
    setPendingRangeEnd(time)
    window.dispatchEvent(new CustomEvent('commentRangeEndChanged', {
      detail: { time, videoId: selectedVideo?.id },
    }))
  }, [selectedVideo?.id])

  const handleApprove = useCallback(async () => {
    if (activeVideoName) {
      try {
        sessionStorage.setItem('approvedVideoName', activeVideoName)
      } catch {
        // Remembering the last selection is optional. Approval still goes
        // through its original authorized handler below.
      }
    }
    if (onApprove) {
      await onApprove()
    }
  }, [activeVideoName, onApprove])

  if (!selectedVideo || displayVideos.length === 0) {
    return (
      <div className="p-8 text-center text-muted-foreground">
        No videos available
      </div>
    )
  }

  const displayLabel = isVideoApproved ? t('approvedVersion') : selectedVideo.versionLabel

  return (
    <div className={`flex flex-col ${fillContainer ? 'min-h-0 lg:h-full' : 'space-y-4 max-h-full'}`}>
      {/* Video Player Container */}
      <div
        ref={containerRef}
        aria-busy={isBuffering || Boolean(nativeWait)}
        className={`relative w-full ${
                  fillContainer ? 'lg:flex lg:min-h-0 lg:flex-1 lg:flex-col' : 'flex-shrink min-h-0 lg:order-1'
        } ${isPlaying && !showControls ? 'cursor-none' : ''}`}
      >
        {activeHlsUrl || activeVideoUrl ? (
          <>
            {/*
              Simple letterbox approach:
              - Container fills available space with 16:9 aspect ratio
              - Video uses object-contain to maintain its true aspect ratio
              - Background color matches theme for clean letterboxing
            */}
            <div
              ref={videoWrapperRef}
              data-review-video-stage
              data-review-player-surface
              className={`group relative mb-[76px] w-full max-h-[56vh] lg:mb-[var(--review-surface-mb,67px)] overflow-visible rounded-[8px] aspect-video ${playerSurfaceClassName} ${playerFrameClassName} ${
                fillContainer ? 'lg:max-h-none lg:min-h-0 lg:flex-1 lg:w-auto lg:max-w-full lg:self-center' : ''
              }`}
              style={{
                ...(playerSurfaceColor ? { backgroundColor: playerSurfaceColor } : undefined),
                ...(controlsHeight ? { '--review-surface-mb': `calc(38px + ${controlsHeight}px / 2)` } : undefined),
              } as React.CSSProperties}
            >
              <video
                key={selectedVideo?.id}
                ref={videoRef}
                className={`h-full w-full object-contain ${playerSurfaceClassName} ${isDrawingMode ? 'pointer-events-none' : 'cursor-pointer'}`}
                style={playerSurfaceColor ? { backgroundColor: playerSurfaceColor } : undefined}
                onTimeUpdate={handleTimeUpdate}
                onLoadStart={() => setMenuSize(null)}
                onLoadedMetadata={handleLoadedMetadata}
                onDurationChange={handleDurationChange}
                onContextMenu={!isAdmin ? (e) => e.preventDefault() : undefined}
                onClick={isDrawingMode ? undefined : togglePlayback}
                crossOrigin={videoCrossOrigin || undefined}
                playsInline
                loop={isLooping}
                preload="metadata"
                // @ts-ignore - webkit attributes for iOS
                webkit-playsinline="true"
                x-webkit-airplay="allow"
              />

              <GuideOverlay videoRef={videoRef} containerRef={videoWrapperRef} aspect={guideAspect} maskVisible={guideMaskVisible} />
              <PlatformPreviewOverlay videoRef={videoRef} containerRef={videoWrapperRef} platform={previewPlatform} />

              {(isBuffering || nativeWait) && !videoLoadFailed && (
                <div
                  className="pointer-events-none absolute inset-0 z-[15] flex items-center justify-center"
                  role="status"
                  aria-live="polite"
                >
                  <span className="inline-flex items-center justify-center rounded-full bg-black/55 p-3 text-white shadow-lg">
                    <LoaderCircle className="h-6 w-6 animate-spin" aria-hidden="true" />
                    {nativeWait ? (
                      <span className="ml-2 text-sm">视频数据尚未到达，正在等待播放。</span>
                    ) : <span className="sr-only">{t('loadingVideo')}</span>}
                  </span>
                </div>
              )}

              {videoLoadFailed && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/80 p-4 text-center text-sm text-muted-foreground">
                  <div role="alert">{videoLoadFailure?.nativeIssue && videoLoadFailure.nativeIssue.hlsErrorDetails !== 'nativeHlsMediaError'
                    ? t('nativeStopped', { time: videoLoadFailure.nativeIssue.position.toFixed(3) })
                    : PLAYBACK_FAILURE_MESSAGES[
                        videoLoadFailure?.cause === 'unsupported' && typeof navigator !== 'undefined' && navigator.onLine === false
                          ? 'network'
                          : (videoLoadFailure?.cause ?? 'network')
                      ]}</div>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      retryPlayback()
                    }}
                    className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                  >
                    {t('retryPlayback')}
                  </button>
                </div>
              )}

              {reconnectingSource && !videoLoadFailed && (
                <div className="pointer-events-none absolute left-1/2 top-3 z-[16] -translate-x-1/2 rounded-md bg-black/80 px-3 py-1.5 text-center text-xs text-white shadow-lg">
                  {t('reconnectingSource')}
                </div>
              )}

              {(qualityFallbackNotice || nativeReview) && !videoLoadFailed && !reconnectingSource && (
                <div className="pointer-events-none absolute left-1/2 top-3 z-[16] -translate-x-1/2 rounded-md bg-black/80 px-3 py-1.5 text-center text-xs text-white shadow-lg">
                  {nativeReview?.presentationEnd !== undefined ? (
                    <>
                      <span role="status">{t('nativeGap', { start: nativeReview.position.toFixed(3),
                        end: nativeReview.presentationEnd.toFixed(3) })}</span>
                      <button type="button" className="pointer-events-auto ms-2 rounded px-2 py-1.5 underline focus-visible:ring-2"
                        onClick={event => { event.stopPropagation(); retryPlayback() }}>
                        {t('retryPlayback')}
                      </button>
                    </>
                  ) : qualityFallbackNotice}
                </div>
              )}

              {!isDrawingMode && (onPreviousVideo || onNextVideo) && (
                <div className="pointer-events-none absolute inset-x-0 top-1/2 z-player-navigation flex -translate-y-1/2 items-center justify-between px-3 opacity-100 transition-opacity duration-150 sm:px-4 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:[@media(pointer:coarse)]:opacity-100">
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onPreviousVideo?.()
                    }}
                    disabled={!hasPreviousVideo}
                    aria-label={tShare('previousVideo')}
                    title={tShare('previousVideo')}
                    className="pointer-events-auto inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/65 text-white shadow-lg transition-[background-color,transform] duration-150 hover:scale-105 hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black/60 disabled:pointer-events-none disabled:opacity-25"
                  >
                    <ChevronLeft className="h-6 w-6" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      onNextVideo?.()
                    }}
                    disabled={!hasNextVideo}
                    aria-label={tShare('nextVideo')}
                    title={tShare('nextVideo')}
                    className="pointer-events-auto inline-flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/65 text-white shadow-lg transition-[background-color,transform] duration-150 hover:scale-105 hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black/60 disabled:pointer-events-none disabled:opacity-25"
                  >
                    <ChevronRight className="h-6 w-6" aria-hidden="true" />
                  </button>
                </div>
              )}

                {/* Annotation Overlay (read-only, renders saved drawing annotations during playback) */}
                <AnnotationOverlay
                  comments={selectedVideoComments as any[]}
                  currentTime={currentTimeState}
                  videoFps={selectedVideo?.fps || 24}
                  containerRef={videoWrapperRef}
                  videoRef={videoRef}
                  videoKey={selectedVideo?.id}
                  hidden={isDrawingMode}
                  pendingAnnotation={pendingAnnotation}
                />

                {/* Drawing Mode: Interactive Canvas + Toolbar */}
                {isDrawingMode && (
                  <AnnotationCanvas
                    containerRef={videoWrapperRef}
                    videoRef={videoRef}
                    shapes={annotationDrawing.shapes}
                    activeShape={annotationDrawing.activeShape}
                    onStartShape={annotationDrawing.startShape}
                    onUpdateShape={annotationDrawing.updateShape}
                    onFinishShape={annotationDrawing.finishShape}
                  />
                )}
                {drawingToolbarPresence.mounted && (
                  <AnnotationToolbar
                    placement="composer"
                    open={isDrawingMode}
                    activeTool={annotationDrawing.activeTool}
                    activeColor={annotationDrawing.activeColor}
                    strokeWidth={annotationDrawing.strokeWidth}
                    opacity={annotationDrawing.opacity}
                    canUndo={annotationDrawing.undoStack.length > 0}
                    onColorChange={annotationDrawing.setActiveColor}
                    onToolChange={annotationDrawing.setActiveTool}
                    onStrokeWidthChange={annotationDrawing.setStrokeWidth}
                    onOpacityChange={annotationDrawing.setOpacity}
                    onUndo={annotationDrawing.undo}
                    onCancel={handleDrawingCancel}
                  />
                )}

                {/* Mobile-only center playback overlay (frame back / play / frame forward) */}
                {!isDrawingMode && (
                  <div
                    className={`sm:hidden absolute inset-0 z-player-video flex items-center justify-center gap-6 pointer-events-none transition-opacity duration-300 ${
                      showControls || !isPlaying ? 'opacity-100' : 'opacity-0'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleFrameStep('backward')}
                      className="pointer-events-auto flex items-center justify-center w-10 h-10 rounded-full bg-black/50 active:bg-black/70 touch-manipulation"
                      aria-label={tControls('previousFrame')}
                    >
                      <SkipBack className="w-5 h-5 text-white" />
                    </button>
                    <button
                      type="button"
                      onClick={togglePlayback}
                      className="pointer-events-auto flex items-center justify-center w-12 h-12 rounded-full bg-black/50 active:bg-black/70 touch-manipulation"
                      aria-label={isPlaying ? tControls('pauseVideo') : tControls('playVideo')}
                    >
                      {isPlaying ? (
                        <Pause className="w-6 h-6 text-white fill-white" />
                      ) : (
                        <Play className="w-6 h-6 text-white fill-white" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleFrameStep('forward')}
                      className="pointer-events-auto flex items-center justify-center w-10 h-10 rounded-full bg-black/50 active:bg-black/70 touch-manipulation"
                      aria-label={tControls('nextFrame')}
                    >
                      <SkipForward className="w-5 h-5 text-white" />
                    </button>
                  </div>
                )}

                {/* Custom Video Controls with Integrated Timeline */}
                <div
                  ref={controlsHostRef}
                  className="relative z-player-controls"
                >
                  <CustomVideoControls
                    videoRef={videoRef as React.RefObject<HTMLVideoElement>}
                    previewVideoUrl={isUsingHls || sourceQualityActive ? null : activeVideoUrl}
                    videoDuration={videoDuration}
                    currentTime={currentTimeState}
                    isPlaying={isPlaying}
                    volume={volume}
                    isMuted={isMuted}
                    isFullscreen={isFullscreen}
                    onPlayPause={togglePlayback}
                    onSeek={handleTimelineSeek}
                    onVolumeChange={handleVolumeChange}
                    onToggleMute={handleToggleMute}
                    onToggleFullscreen={handleToggleFullscreen}
                    onFrameStep={handleFrameStep}
                    isLooping={isLooping}
                    onToggleLoop={handleToggleLoop}
                    sourceQualityAvailable={sourceQualityAvailable}
                    isSourceQuality={sourceQualityActive}
                    onToggleSourceQuality={handleToggleSourceQuality}
                    hd1080PlanLocked={!canPlay1080p}
                    sourceQualityPlanLocked={!canPlaySourceQuality}
                    onRestrictedQuality={onRestrictedQuality}
                    local1080Status={local1080StatusKnown ? selectedLocal1080Status : undefined}
                    is720Available={menu720}
                    is1080Available={menu1080}
                    local1080Label={selectedLocal1080Label}
                    playbackSpeed={playbackSpeed}
                    onPlaybackSpeedChange={setPlaybackSpeed}
                    guideAspect={guideAspect}
                    onGuideAspectChange={setGuideAspect}
                    guideMaskVisible={guideMaskVisible}
                    onToggleGuideMask={() => setGuideMaskVisible((value) => !value)}
                    previewPlatform={previewPlatform}
                    onPreviewPlatformChange={setPreviewPlatform}
                    currentQuality={menuSize ?? resolvedPlaybackQuality}
                    onSelectQuality={handleSelectQuality}
                    comments={selectedVideoComments}
                    videoFps={selectedVideo?.fps || 24}
                    videoId={selectedVideo?.id}
                    isAdmin={isAdmin}
                    onMarkerClick={onCommentFocus}
                    pendingRangeStart={pendingRangeStart}
                    pendingRangeEnd={pendingRangeEnd}
                    isSelectingRange={isSelectingRange && pendingRangeStart !== null}
                    onRangeStartChange={handleRangeStartChange}
                    onRangeEndChange={handleRangeEndChange}
                    surfaceClassName={controlsSurfaceClassName}
                  />
                </div>

                {/* Playback Speed Indicator - positioned inside video wrapper */}
                {playbackSpeed !== 1.0 && (
                  <div className="absolute top-4 right-4 bg-black/80 text-white px-3 py-1.5 rounded-md text-sm font-medium pointer-events-none z-player-controls">
                    {playbackSpeed.toFixed(2)}x
                  </div>
                )}
            </div>
          </>
        ) : (
          <div
            data-review-video-stage={fillContainer ? '' : undefined}
            className={
              fillContainer
                ? `mb-[76px] flex aspect-video max-h-[56vh] w-full items-center justify-center rounded-[8px] text-card-foreground ${playerSurfaceClassName} ${playerFrameClassName} lg:mb-[var(--review-surface-mb,67px)] lg:max-h-none lg:min-h-0 lg:w-auto lg:max-w-full lg:flex-1 lg:self-center`
                : 'w-full h-full flex items-center justify-center text-card-foreground'
            }
            style={fillContainer && playerSurfaceColor ? { backgroundColor: playerSurfaceColor } : undefined}
          >
            {selectedVideoData?.previewRequestFinished && !playbackSource.url && !playbackSource.hlsUrl ? (
              <div className="flex max-w-md flex-col items-center gap-2 px-4 text-center text-sm">
                <p role="status" aria-live="polite">{t('previewUnavailable')}</p>
                {onStreamAuthExpired && (
                  <button
                    type="button"
                    disabled={retryingPreview}
                    aria-busy={retryingPreview}
                    className="min-h-[48px] min-w-[48px] rounded-full bg-primary px-5 font-medium text-primary-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-60"
                    onClick={async (event) => {
                      event.stopPropagation()
                      setRetryingPreview(true)
                      try {
                        await onStreamAuthExpired(selectedVideoIdValue, undefined, true)
                      } catch {
                        // Keep the actionable message if the request itself fails.
                      } finally {
                        setRetryingPreview(false)
                      }
                    }}
                  >
                    {retryingPreview ? t('loadingVideo') : t('retryPlayback')}
                  </button>
                )}
              </div>
            ) : t('loadingVideo')}
          </div>
        )}
      </div>

      {/* Video Comparison Modal */}
      {comparisonPresence.mounted && displayVideos.length >= 2 && (
        <VideoComparison
          open={comparisonOpen}
          videoVersions={displayVideos}
          renewStream={onStreamAuthExpired}
          projectId={projectId}
          comments={comments}
          defaultQuality={normalizedDefaultQuality}
          onClose={() => setShowComparison(false)}
        />
      )}

      {/* Video & Project Information */}
      <ProjectInfo
        selectedVideo={selectedVideo}
        displayLabel={displayLabel}
        isVideoApproved={isVideoApproved}
        projectId={projectId}
        projectTitle={projectTitle}
        projectDescription={projectDescription}
        clientName={clientName}
        isPasswordProtected={isPasswordProtected}
        watermarkEnabled={watermarkEnabled}
        defaultQuality={normalizedDefaultQuality}
        onApprove={onApprove ? handleApprove : undefined}
        isAdmin={isAdmin}
        clientCanApprove={clientCanApprove}
        isGuest={isGuest}
        hideDownloadButton={hideDownloadButton}
        downloadRestricted={downloadRestricted}
        allowAssetDownload={allowAssetDownload}
        shareToken={shareToken}
        onDownloadToken={onDownloadToken}
        activeVideoName={activeVideoName}
        authenticatedEmail={authenticatedEmail}
        authenticatedName={authenticatedName}
        className={projectInfoClassName}
        usePreviewForApprovedPlayback={usePreviewForApprovedPlayback}
        playbackQuality={resolvedPlaybackQuality}
        isSourceQuality={sourceQualityActive}
        sourceQualityUnavailableReason={selectedVideoData?.sourceQualityUnavailableReason || null}
        hideApprovalAction={hideApprovalAction}
      />
    </div>
  )
}
