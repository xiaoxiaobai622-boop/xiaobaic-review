'use client'

import Hls, { ErrorTypes, Events, type ErrorData } from 'hls.js'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { capturePresentation, observePresentation, reportObservedFailure, terminalEvidence, type PlaybackSelection } from '@/lib/playback-observation'
import { settleBufferIssue, type BufferIssue } from '@/lib/mp4-buffer-error'
import { attachProgressive } from '@/lib/progressive-client'
import { hlsLease, type RenewStream, type StreamKind } from '@/lib/hls-lease'
import { watchNativeHls, matchNativeRetry, type NativeFailure, type NativeIssue, type NativeWait } from '@/lib/native-hls-watch'
import { isTimeBuffered } from '@/lib/media-buffer'

interface UseHlsSourceOptions {
  videoRef: RefObject<HTMLVideoElement | null>
  hlsUrl?: string | null
  fallbackUrl?: string | null
  enabled?: boolean
  attachmentKey?: string | number
  videoId?: string
  projectId?: string
  progressiveQuality?: Exclude<StreamKind, 'hls'>
  renewStream?: RenewStream
  latestHlsUrl?: string
  playbackSelection?: PlaybackSelection
  playIntentRef?: { current: boolean }
  onPlaybackError?: (info: PlaybackFailureInfo) => void
  onPlaybackRecovered?: (info?: PlaybackRecoveryInfo) => void
  /** A bounded retry is waiting for a fresh manifest before giving up. */
  onPlaybackRecovering?: (attempt: number) => void
  /** Position to restore when a user-requested retry re-attaches the source. */
  manualNativeRetry?: { current: NativeIssue | null }
  nativeVersion?: number
  initialPosition?: number | null
}

/**
 * Why playback stopped. A refused media URL, an unsupported codec and an
 * unreachable network look identical to the viewer unless the cause is carried
 * out of the player.
 */
export type PlaybackFailureCause = 'auth' | 'decode' | 'unsupported' | 'unavailable' | 'network'

export interface PlaybackFailureInfo {
  nativeIssue?: NativeIssue
  controlled?: boolean
  redirectedRange?: boolean
  reported?: boolean
  probeStatus?: number
  cause: PlaybackFailureCause
  /** HTTP status of the last failed manifest/fragment request, if any. */
  httpStatus?: number
  /** `HTMLMediaElement.error.code`: 3 = decode, 4 = unsupported source. */
  mediaErrorCode?: number
  /** hls.js ErrorTypes value (networkError/mediaError/otherError). */
  hlsErrorType?: string
  /** hls.js ErrorDetails value, for example fragLoadError. */
  hlsErrorDetails?: string
}

export interface PlaybackRecoveryInfo {
  cause: PlaybackFailureCause
  httpStatus?: number
  /** hls.js ErrorTypes value when the recovered session was HLS. */
  hlsErrorType?: string
  /** True when the retry succeeded on the progressive fallback rendition. */
  fallback?: boolean
}

type PlaybackProbe = {
  redirected: boolean
  status?: number
  retryAfterMs?: number
}

const classifyPlaybackFailure = (
  httpStatus?: number,
  mediaErrorCode?: number,
): PlaybackFailureCause => {
  if (httpStatus === 401 || httpStatus === 403) return 'auth'
  // A progressive token for an HLS-only video has no rendition to play. That
  // is a format/capability mismatch, not a server outage.
  if (httpStatus === 415) return 'unsupported'
  // A media element reports every HTTP failure as MediaError 3/4, so an error
  // response from the content endpoint must not be dressed up as a codec or a
  // network problem. 404/409/5xx are a server-side "not available", not the
  // viewer's connection.
  if (httpStatus !== undefined && httpStatus >= 400) return 'unavailable'
  if (mediaErrorCode === 3) return 'decode'
  if (mediaErrorCode === 4) return 'unsupported'
  return 'network'
}

const PLAYBACK_PROBE_TIMEOUT_MS = 4000
const FALLBACK_NETWORK_RETRY_DELAYS_MS = [1000, 3000]
const UNAVAILABLE_PROBE_DELAYS_MS = [1000, 3000, 5000, 7000]
const UNAVAILABLE_MAX_RETRIES = 2
// A CDN edge can refuse segment traffic for tens of seconds (Tencent returns
// 418 while a node cannot read its config, and the browser cannot read that
// status without CORS). The normal HLS budget burns through in about half a
// minute, which is shorter than those blips. Keep one quiet retry cycle with a
// freshly signed manifest so a transient edge failure recovers on its own.
// Bounded: two attempts, then the real failure is surfaced.
const HLS_ONLY_RECOVERY_DELAYS_MS = [15000, 45000]
// Explicit codec incompatibility details reported by hls.js when the browser's
// MediaSource Extensions cannot decode the container/track codecs.
const HLS_UNSUPPORTED_CODEC_DETAILS = new Set([
  'manifestIncompatibleCodecsError',
  'bufferIncompatibleCodecsError',
  'bufferAddCodecError',
])

interface UseHlsSourceResult {
  isUsingHls: boolean
  nativeWait: NativeWait | null
  nativeReview: NativeIssue | null
}

const SEEK_LOAD_DEBOUNCE_MS = 180
const SEEK_LOAD_RESTART_COOLDOWN_MS = 750

export function useHlsSource({
  videoRef,
  hlsUrl,
  fallbackUrl,
  enabled = true,
  attachmentKey,
  videoId, projectId, renewStream, latestHlsUrl, progressiveQuality,
  playIntentRef, playbackSelection,
  onPlaybackError,
  onPlaybackRecovered,
  onPlaybackRecovering,
  initialPosition, manualNativeRetry, nativeVersion,
}: UseHlsSourceOptions): UseHlsSourceResult {
  const [isUsingHls, setIsUsingHls] = useState(false)
  const failedNative = useRef<NativeFailure | undefined>(undefined)
  const [nativeReview, setNativeReview] = useState<NativeIssue | null>(null)
  const [nativeWait, setNativeWait] = useState<NativeWait | null>(null)
  const renewal = useRef({ renewStream, latestHlsUrl, videoId, fallbackUrl })
  useEffect(() => {
    renewal.current = { renewStream, latestHlsUrl, videoId, fallbackUrl }
  }, [renewStream, latestHlsUrl, videoId, fallbackUrl])
  // Parent polling can replace a token string even during active playback.
  // For a managed URL the attachment is identified by video, project, kind
  // and explicit user selection. A newer credential alone must not unload it.
  const fallbackBinding = videoId && progressiveQuality && fallbackUrl &&
    /^\/api\/content\/[A-Za-z0-9_-]{1,128}$/.test(fallbackUrl) ? true : fallbackUrl
  const onPlaybackErrorRef = useRef(onPlaybackError)
  const onPlaybackRecoveredRef = useRef(onPlaybackRecovered)
  const onPlaybackRecoveringRef = useRef(onPlaybackRecovering)
  const initialPositionRef = useRef(initialPosition)
  // Carry the position only on an explicit same-video attachment change.
  const carriedPositionRef = useRef<{ key: string; position: number; playing?: boolean } | null>(null)

  useEffect(() => {
    onPlaybackErrorRef.current = onPlaybackError
  }, [onPlaybackError])

  useEffect(() => {
    onPlaybackRecoveredRef.current = onPlaybackRecovered
  }, [onPlaybackRecovered])

  useEffect(() => {
    onPlaybackRecoveringRef.current = onPlaybackRecovering
  }, [onPlaybackRecovering])

  useEffect(() => {
    initialPositionRef.current = initialPosition
  }, [initialPosition])

  useEffect(() => {
    const video = videoRef.current
    const previousFailure = failedNative.current
    failedNative.current = undefined
    setNativeReview(null)
    const ticket = manualNativeRetry?.current
    if (manualNativeRetry) manualNativeRetry.current = null
    if (!video || !enabled) {
      setIsUsingHls(false)
      return
    }

    const fallbackUrl = fallbackBinding === true ? renewal.current.fallbackUrl : fallbackBinding
    let hls: Hls | null = null
    let nativeWatch: ReturnType<typeof watchNativeHls> | undefined
    let progressive: ReturnType<typeof attachProgressive>
    let lease: ReturnType<typeof hlsLease> | undefined
    let sourceType: 'hls' | 'fallback' | 'none' = 'none'
    let networkRecoveryAttempts = 0
    let manifestReady = false
    const previousPreload = video.preload
    let seekLoadTimer: ReturnType<typeof setTimeout> | null = null
    let pendingSeekPosition: number | null = null
    let pendingForceLoad = false
    let recoveryTimer: ReturnType<typeof setTimeout> | null = null
    let restartTimer: ReturnType<typeof setTimeout> | null = null
    let fallbackRetryTimer: ReturnType<typeof setTimeout> | null = null
    let sourceRestartAttempts = 0
    let fallbackNetworkAttempts = 0
    let fallbackProbeInFlight = false
    let fallbackResumeOnReconnect = false
    let unavailableProbeTimer: ReturnType<typeof setTimeout> | null = null
    let unavailableRetryTimer: ReturnType<typeof setTimeout> | null = null
    let unavailableProbeStarted = false
    let unavailableRetryAttempts = 0
    let unavailableReported = false
    let unavailableResume = false
    let pendingRecoveryInfo: PlaybackRecoveryInfo | null = null
    // Once a terminal refusal has been handed to the player, later media
    // element errors must not restart the session or silently downgrade it.
    let mediaFailed = false
    let terminalFailureReported = false
    let lastLoadRequestPosition: number | null = null
    let lastLoadRequestAt = 0
    let lastScheduledPosition: number | null = null
    let disposed = false
    let lastNetworkStatus: number | undefined
    // The last fatal error survives session rebuilds: the cause the viewer saw
    // must not turn into a generic "network" just because a restart cleared the
    // transient status that produced it.
    let lastFailureInfo: PlaybackFailureInfo | null = null
    let currentHlsUrl = hlsUrl ?? ''
    const canUseHlsJs = Hls.isSupported()
    const canUseNativeHls = Boolean(video.canPlayType('application/vnd.apple.mpegurl'))
    let triedNativeHlsFallback = false
    let sawUnsupportedCodecError = false
    let hlsOnlyRecoveryAttempts = 0
    let hlsOnlyRecoveryTimer: ReturnType<typeof setTimeout> | null = null
    // Last position the media element actually reached. Recovery uses this when
    // the element has already reset to 0, so a restart cannot resurrect a stale
    // pending target from an earlier attempt.
    let lastPlaybackPosition = 0
    const carryKey = String(attachmentKey ?? '')
    const carried = carriedPositionRef.current
    const nativeScope = { videoId, projectId, version: nativeVersion, quality: progressiveQuality, manifest: currentHlsUrl }
    const manual = !canUseHlsJs && canUseNativeHls
      ? matchNativeRetry(previousFailure, ticket ?? undefined, nativeScope) : undefined
    let released = false
    if (manual) {
      pendingSeekPosition = manual.position
    } else if (carried && carried.key === carryKey && carried.position > 0.1) {
      pendingSeekPosition = carried.position
    } else if (typeof initialPositionRef.current === 'number' && initialPositionRef.current > 0.1) {
      pendingSeekPosition = initialPositionRef.current
    }
    // A re-signed URL is the same playback, not a new play intent: resume once
    // the carried position is applied, but only if it was actually playing.
    let resumeAfterCarry = Boolean(
      (manual || (carried && carried.key === carryKey && carried.playing)) && playIntentRef?.current
    )

    // Registered in attach order so teardown replays the same order.
    const videoListeners: Array<[string, () => void]> = []
    const listenToVideo = (type: string, handler: () => void) => {
      video.addEventListener(type, handler)
      videoListeners.push([type, handler])
    }

    const clampToDuration = (position: number): number => {
      const duration = video.duration
      return Number.isFinite(duration) && duration > 0
        ? Math.min(position, duration)
        : position
    }

    const isBufferedAt = (position: number): boolean => isTimeBuffered(video, position)

    const scheduleLoadAt = (position: number, force = false) => {
      if (mediaFailed) return
      if (disposed || !hls || !Number.isFinite(position)) return

      const target = Math.max(0, position)
      const isNewTarget = lastScheduledPosition === null || Math.abs(lastScheduledPosition - target) >= 0.25
      if (isNewTarget) {
        // A new user seek supersedes recovery work for the previous fragment.
        // Do not let intentionally aborted requests consume the retry budget
        // for the final position in a rapid click sequence.
        networkRecoveryAttempts = 0
        lastNetworkStatus = undefined
        lastScheduledPosition = target
        if (recoveryTimer !== null) {
          clearTimeout(recoveryTimer)
          recoveryTimer = null
        }
      }
      pendingSeekPosition = target
      pendingForceLoad = pendingForceLoad || force

      if (!manifestReady) return
      if (!pendingForceLoad && isBufferedAt(target)) {
        pendingSeekPosition = null
        return
      }

      // The media element and hls.js both emit seek-related events. Coalesce
      // them so a drag/seek cannot restart the fragment loader repeatedly.
      if (seekLoadTimer !== null) clearTimeout(seekLoadTimer)
      seekLoadTimer = setTimeout(() => {
        seekLoadTimer = null
        if (disposed || !hls || !manifestReady || mediaFailed || (lease?.pending() && !video.seeking)) return

        const forceLoad = pendingForceLoad

        const currentTarget = Number.isFinite(video.currentTime)
          ? Math.max(0, video.currentTime)
          : target
        if (!forceLoad && isBufferedAt(currentTarget)) {
          pendingSeekPosition = null
          return
        }

        const now = Date.now()
        const elapsedSinceLastLoad = now - lastLoadRequestAt
        const sameTarget = lastLoadRequestPosition !== null && Math.abs(lastLoadRequestPosition - currentTarget) < 0.25
        const cooldown = sameTarget ? 2000 : SEEK_LOAD_RESTART_COOLDOWN_MS
        if (!forceLoad && lastLoadRequestAt > 0 && elapsedSinceLastLoad < cooldown) {
          // Keep the target alive. A seek can emit `waiting` only once, so
          // dropping it here can leave a paused player stuck forever. The
          // cooldown also prevents different rapid targets from repeatedly
          // aborting the active fragment request.
          const retryDelay = Math.max(50, cooldown - elapsedSinceLastLoad + 25)
          seekLoadTimer = setTimeout(() => {
            seekLoadTimer = null
            if (pendingSeekPosition !== null) {
              scheduleLoadAt(pendingSeekPosition, pendingForceLoad)
            }
          }, retryDelay)
          return
        }

        lastLoadRequestPosition = currentTarget
        lastLoadRequestAt = now
        pendingForceLoad = false

        // Run after hls.js' own media-seeking listener. startLoad(..., true)
        // aborts stale fragment work and makes the requested position the next
        // load position without moving the media element back to zero.
        try {
          hls.startLoad(currentTarget, true)
          pendingSeekPosition = null
        } catch {
          // Retain the target and let a later waiting/stalled event retry.
        }
      }, force ? 0 : SEEK_LOAD_DEBOUNCE_MS)
    }

    const applyPendingSeek = () => {
      if (disposed || mediaFailed || pendingSeekPosition === null) return

      // Native WebKit can advance its clock without another frame callback
      // when the initial seek is made on metadata alone. For a manual retry,
      // let loadeddata arrive before seeking once to the saved position.
      if (manual && video.readyState < 2) return
      const target = clampToDuration(pendingSeekPosition)
      // A metadata/duration notification is not a request to replay an old
      // target. Apply once; only put it back when the element refuses the seek.
      pendingSeekPosition = null

      if (Number.isFinite(target)) {
        try {
          if (Math.abs(video.currentTime - target) > 0.05) {
            video.currentTime = target
          }
        } catch {
          // The media element can reject a seek while metadata is changing;
          // retain pendingSeekPosition and retry on the next metadata event.
          pendingSeekPosition = target
          return
        }
      }

      if (manifestReady) scheduleLoadAt(target)

      if (resumeAfterCarry) {
        resumeAfterCarry = false
        if (playIntentRef?.current) void video.play().catch(() => {})
      }
    }

    // Terminal for this installation only. In particular, a late playing
    // event, connectivity change or pending network timer cannot reset it.
    const reportMediaFailure = (info: PlaybackFailureInfo) => {
      if (mediaFailed || disposed) return
      mediaFailed = true
      // Element errors and hls.js fatal callbacks may arrive in either
      // order. The first terminal callback owns the incident, including for
      // comparisons and previews whose parent only pauses or shows a notice.
      if (!info.reported && (info.cause === 'decode' || info.mediaErrorCode === 3)) {
        const quality = sourceType === 'hls' ? 'hls' : progressiveQuality
        reportObservedFailure(video, {
          ...terminalEvidence(video, videoId, lastPlaybackPosition), cause: 'decode', videoId, projectId,
          quality, sourceQuality: quality === 'source', recovered: false, fallback: false,
          mediaErrorCode: info.mediaErrorCode, hlsErrorType: info.hlsErrorType,
          hlsErrorDetails: info.hlsErrorDetails, httpStatus: info.httpStatus, probeStatus: info.probeStatus,
        })
        info = { ...info, reported: true }
      }
      lease?.close()
      progressive?.close()
      pendingSeekPosition = null
      resumeAfterCarry = false
      terminalFailureReported = true
      pendingRecoveryInfo = null
      for (const timer of [seekLoadTimer, recoveryTimer, restartTimer,
        fallbackRetryTimer, unavailableProbeTimer, unavailableRetryTimer, hlsOnlyRecoveryTimer]) {
        if (timer !== null) clearTimeout(timer)
      }
      if (info.nativeIssue && manualNativeRetry) failedNative.current = { scope: nativeScope, issue: info.nativeIssue }
      onPlaybackErrorRef.current?.(info)
    }

    let finishBufferIssue: (() => void) | undefined
    const stopProgressive = (status: number, reported: boolean, issue?: BufferIssue) => {
      if (disposed || mediaFailed || finishBufferIssue) return
      if (issue && !reported && !status) {
        // Capture the time and ID now, not after pause, a source change or
        // a later native error. Revoke outstanding range proofs immediately.
        const evidence = terminalEvidence(video, videoId, lastPlaybackPosition)
        const presentation = capturePresentation(video, videoId)
        terminalFailureReported = true
        if (!video.paused) video.pause()
        finishBufferIssue = settleBufferIssue(video, issue, diagnosis => {
          reportObservedFailure(video, { ...evidence, ...diagnosis, projectId, videoId,
            quality: progressiveQuality, sourceQuality: progressiveQuality === 'source',
            recovered: false, fallback: false }, presentation)
          if (!disposed) reportMediaFailure({ ...diagnosis, controlled: true, reported: true })
        })
        return
      }
      const httpStatus = status || undefined
      const mediaErrorCode = video.error?.code
      const cause = httpStatus || mediaErrorCode === 3 ? classifyPlaybackFailure(httpStatus, mediaErrorCode)
        : mediaErrorCode === 2 || !mediaErrorCode ? 'network' : 'unavailable'
      if (!reported) reportObservedFailure(video, { cause, httpStatus, mediaErrorCode,
        ...terminalEvidence(video, videoId, lastPlaybackPosition), projectId, videoId, quality: progressiveQuality,
        sourceQuality: progressiveQuality === 'source', recovered: false, fallback: false })
      if (!video.paused) video.pause()
      reportMediaFailure({ cause, httpStatus, reported: true, mediaErrorCode, controlled: true })
    }

    const setVideoSource = (source: string, type: 'hls' | 'fallback') => {
      if (mediaFailed) return
      nativeWatch?.close()
      nativeWatch = undefined
      sourceType = type
      terminalFailureReported = false
      setIsUsingHls(type === 'hls')
      // HLS needs the first media segment available before the first play or seek.
      // Keep the existing metadata behaviour for ordinary MP4 fallbacks.
      video.preload = type === 'hls' ? 'auto' : previousPreload
      if (type === 'fallback' && videoId && progressiveQuality) {
        progressive = attachProgressive(video, source, { videoId, projectId, quality: progressiveQuality },
          async () => {
            const live = renewal.current
            if (disposed || live.videoId !== videoId || !live.renewStream) return false
            return live.renewStream(videoId, progressiveQuality)
          }, stopProgressive, typeof playbackSelection === 'object' && playbackSelection.current === 'explicit' &&
            (progressiveQuality === '720p' || progressiveQuality === '1080p'))
        if (progressive) return
      }
      if (type === 'hls') {
        nativeWatch = watchNativeHls(video, {
          manualRetry: manual,
          intended: () => disposed || mediaFailed ? false : playIntentRef?.current,
          notice: setNativeWait,
          report: (issue, recovered) => reportObservedFailure(video, {
            ...issue, hlsErrorType: 'nativeMedia', projectId, videoId, quality: 'hls',
            sourceQuality: false, recovered, fallback: false,
          }),
          review: issue => {
            if (disposed || mediaFailed) return
            if (manualNativeRetry) failedNative.current = issue ? { scope: nativeScope, issue } : undefined
            setNativeReview(issue)
          },
          terminal: issue => {
            if (issue.cause === 'observation') return
            reportMediaFailure({ cause: issue.cause, hlsErrorType: 'nativeMedia',
              hlsErrorDetails: issue.hlsErrorDetails, nativeIssue: issue, controlled: true, reported: true })
            if (!video.paused) video.pause()
            // pause() alone leaves WebKit fetching the rejected segment.
            // Abort the terminal resource only. Never assign another URL.
            if (video.getAttribute('src') === source && !video.srcObject && !video.querySelector('source')) {
              released = true
              video.preload = 'none'
              video.removeAttribute('src')
              video.load()
            }
          },
        })
      }
      video.src = source
      video.load()
    }

    const withRecoveryNonce = (url: string, attempt: number): string => {
      try {
        const next = new URL(url, window.location.origin)
        // The manifest is cached for five minutes and hls.js reuses its signed
        // segment URLs across session rebuilds; a retry must fetch a fresh one.
        next.searchParams.set('_hls_retry', String(attempt))
        return next.toString()
      } catch {
        return url
      }
    }

    const scheduleHlsOnlyRecovery = (): boolean => {
      if (fallbackUrl || !currentHlsUrl || sawUnsupportedCodecError) return false
      // Auth and unavailable answers already have their own recovery paths.
      // A statusless network failure (including a CDN refusal the browser
      // could not read) or a fatal parse of a cached fragment can be healed by
      // a fresh manifest; both are retried a bounded number of times.
      const recoverable = lastFailureInfo?.cause === 'network' || lastFailureInfo?.cause === 'decode'
      if (!recoverable) return false
      if (hlsOnlyRecoveryAttempts >= HLS_ONLY_RECOVERY_DELAYS_MS.length) return false
      if (hlsOnlyRecoveryTimer !== null) return true

      const attempt = hlsOnlyRecoveryAttempts + 1
      hlsOnlyRecoveryAttempts = attempt
      onPlaybackRecoveringRef.current?.(attempt)
      hlsOnlyRecoveryTimer = setTimeout(() => {
        hlsOnlyRecoveryTimer = null
        if (disposed) return

        const at = Number.isFinite(video.currentTime) && video.currentTime > 0
          ? video.currentTime
          : lastPlaybackPosition
        if (at > 0) pendingSeekPosition = at
        // A successful `playing` reports this recovery with the original cause
        // instead of pretending the first failure never happened.
        pendingRecoveryInfo = {
          cause: lastFailureInfo?.cause ?? 'network',
          httpStatus: lastFailureInfo?.httpStatus,
          hlsErrorType: lastFailureInfo?.hlsErrorType,
        }
        currentHlsUrl = withRecoveryNonce(currentHlsUrl, attempt)
        sourceRestartAttempts = 0
        networkRecoveryAttempts = 0
        manifestReady = false
        lastNetworkStatus = undefined
        terminalFailureReported = false

        // The fatal error paused the element and the player has not been told
        // yet, so the viewer's play intent is still in the ref. Restore it once
        // the fresh source has metadata.
        if (playIntentRef?.current) {
          video.addEventListener('loadedmetadata', () => {
            if (!disposed && !mediaFailed) void video.play().catch(() => {})
          }, { once: true })
        }
        startHlsJs()
      }, HLS_ONLY_RECOVERY_DELAYS_MS[attempt - 1])
      return true
    }

    const activateFallback = () => {
      if (mediaFailed) return
      if (disposed) return

      // Carry the fatal error we actually saw. Rebuilding a session clears the
      // transient status, and an HLS-only video has no progressive fallback to
      // hide behind: without this every manifest/media failure reached the
      // viewer as "network" with no status and no media error code.
      const failureInfo: PlaybackFailureInfo = lastFailureInfo ?? {
        cause: classifyPlaybackFailure(lastNetworkStatus, video.error?.code),
        httpStatus: lastNetworkStatus,
        mediaErrorCode: video.error?.code,
      }
      fallbackNetworkAttempts = 0
      const current = Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : 0
      const fallbackPosition = pendingSeekPosition ?? (
        current > 0 ? current : lastPlaybackPosition > 0 ? lastPlaybackPosition : null
      )
      const shouldResume = !video.paused || playIntentRef?.current === true

      if (shouldResume && playIntentRef) {
        // Loading a new source emits a pause event. Preserve the user's play
        // intent across that reset so the player can resume after metadata.
        playIntentRef.current = true
      }

      hls?.destroy()
      hls = null

      if (fallbackUrl) {
        pendingRecoveryInfo = {
          cause: failureInfo.cause,
          httpStatus: failureInfo.httpStatus,
          hlsErrorType: failureInfo.hlsErrorType,
          fallback: true,
        }
        setVideoSource(fallbackUrl, 'fallback')
        if (fallbackPosition !== null) {
          const restoreFallbackPosition = () => {
            if (disposed) return
            const target = clampToDuration(fallbackPosition)
            try {
              video.currentTime = target
              if (shouldResume) void video.play().catch(() => {})
            } catch {
              // A later loadedmetadata event will retry the position.
              video.addEventListener('loadedmetadata', restoreFallbackPosition, { once: true })
            }
          }
          if (video.readyState >= 1) restoreFallbackPosition()
          else video.addEventListener('loadedmetadata', restoreFallbackPosition, { once: true })
        }
      } else {
        sourceType = 'none'
        setIsUsingHls(false)
        if (terminalFailureReported) return
        terminalFailureReported = true
        onPlaybackErrorRef.current?.(failureInfo)
      }
    }

    // A transient CDN failure can kill the media element before hls.js has a
    // chance to retry the fragment (our repro aborted one segment and the
    // element reported DEMUXER_ERROR_COULD_NOT_PARSE). Rebuilding only the
    // buffer is not enough when the loader has already stopped; tear down the
    // whole HLS session and attach a fresh one before falling back. HLS-only
    // videos have no progressive URL, so a premature fallback is a dead end.
    const restartHls = () => {
      if (mediaFailed) return
      const media = video
      if (disposed || !media) return
      // Several errors can arrive for the same dying session (media element,
      // hls.js media error, stalled loader). One pending rebuild supersedes
      // all of them; without this gate they exhaust the retry budget before
      // the first rebuild even starts.
      if (restartTimer !== null) return
      if (!hls || sourceRestartAttempts >= 2) {
        if (
          canUseNativeHls &&
          !triedNativeHlsFallback &&
          lastFailureInfo?.cause !== 'auth' &&
          lastFailureInfo?.cause !== 'unavailable'
        ) {
          triedNativeHlsFallback = true
          lastNetworkStatus = undefined
          if (hls) {
            try {
              hls.destroy()
            } catch {
              // Ignore teardown errors when falling back to native HLS.
            }
            hls = null
          }
          const atFallback = Number.isFinite(media.currentTime) && media.currentTime > 0
            ? media.currentTime
            : lastPlaybackPosition
          if (atFallback > 0) pendingSeekPosition = atFallback
          currentHlsUrl = withRecoveryNonce(currentHlsUrl, sourceRestartAttempts + 1)
          if (playIntentRef?.current) {
            media.addEventListener('loadedmetadata', () => {
              if (!disposed && !mediaFailed) void media.play().catch(() => {})
            }, { once: true })
          }
          setVideoSource(currentHlsUrl, 'hls')
          return
        }
        if (scheduleHlsOnlyRecovery()) return
        activateFallback()
        return
      }
      sourceRestartAttempts += 1
      manifestReady = false
      networkRecoveryAttempts = 0
      lastNetworkStatus = undefined
      if (recoveryTimer !== null) {
        clearTimeout(recoveryTimer)
        recoveryTimer = null
      }
      if (restartTimer !== null) clearTimeout(restartTimer)
      restartTimer = setTimeout(() => {
        restartTimer = null
        if (disposed) return
        // Snapshot the playhead at the moment the old session is actually torn
        // down. If the element already reset itself, resume from the last
        // position it really reached instead of an older pending target.
        const atReset = Number.isFinite(media.currentTime) && media.currentTime > 0
          ? media.currentTime
          : lastPlaybackPosition
        if (atReset > 0) pendingSeekPosition = atReset
        currentHlsUrl = withRecoveryNonce(currentHlsUrl, sourceRestartAttempts)
        startHlsJs()
        // Rebuilding paused the element; a viewer who was watching should get
        // playback back once the fresh session has data, not a silently paused
        // frame that they have to click again.
        if (playIntentRef?.current) {
          media.addEventListener('loadedmetadata', () => {
            if (!disposed && !mediaFailed) void media.play().catch(() => {})
          }, { once: true })
        }
      }, 400 * sourceRestartAttempts)
    }

    // A media element only exposes MediaError 3/4. Ask the exact URL what the
    // server said before turning a refused token into a codec/network verdict.
    // The body is cancelled as soon as headers arrive, so this is a header-only
    // round trip even for a multi-gigabyte original.
    const probePlaybackStatus = async (url: string | null | undefined): Promise<PlaybackProbe | undefined> => {
      if (!url || disposed) return undefined
      try {
        const response = await fetch(url, {
          method: 'GET',
          cache: 'no-store',
          // Keep the probe off the non-range session counter and stop the body
          // as soon as the status line is known.
          headers: { Range: 'bytes=0-1' },
          signal: AbortSignal.timeout(PLAYBACK_PROBE_TIMEOUT_MS),
        })
        const status = response.status
        let retryAfterMs: number | undefined
        const retryAfterHeader = response.headers.get('retry-after')
        if (retryAfterHeader) {
          const seconds = Number(retryAfterHeader)
          if (Number.isFinite(seconds)) {
            retryAfterMs = Math.max(0, seconds * 1000)
          } else {
            const date = Date.parse(retryAfterHeader)
            if (Number.isFinite(date)) retryAfterMs = Math.max(0, date - Date.now())
          }
        }
        try {
          await response.body?.cancel()
        } catch {
          // The response may already be closed; the status is all we need.
        }
        return { status, retryAfterMs, redirected: response.redirected }
      } catch {
        return undefined
      }
    }

    const replayFallbackAt = (position: number, resumeOverride?: boolean) => {
      if (mediaFailed) return
      if (disposed || !fallbackUrl) return
      const shouldResume = resumeOverride ?? (!video.paused || playIntentRef?.current === true)
      if (shouldResume && playIntentRef) playIntentRef.current = true
      if (position > 0) pendingSeekPosition = position
      setVideoSource(fallbackUrl, 'fallback')
      if (shouldResume) {
        video.addEventListener('loadedmetadata', () => {
          if (!disposed && !mediaFailed) void video.play().catch(() => {})
        }, { once: true })
      }
    }

    const fallbackPosition = (fallback: number): number => {
      if (Number.isFinite(video.currentTime) && video.currentTime > 0) return video.currentTime
      if (lastPlaybackPosition > 0) return lastPlaybackPosition
      return Math.max(0, fallback)
    }

    const scheduleUnavailableReload = (
      httpStatus: number | undefined,
      retryAfterMs: number | undefined,
      fallbackAt: number,
      resume: boolean,
    ) => {
      if (disposed || !fallbackUrl || unavailableRetryAttempts >= UNAVAILABLE_MAX_RETRIES) return
      if (unavailableRetryTimer !== null) return
      const delay = retryAfterMs && retryAfterMs > 0 ? retryAfterMs : 5000
      unavailableRetryAttempts += 1
      unavailableRetryTimer = setTimeout(() => {
        unavailableRetryTimer = null
        if (disposed || sourceType !== 'fallback') return
        pendingRecoveryInfo = { cause: 'unavailable', httpStatus, fallback: true }
        replayFallbackAt(fallbackPosition(fallbackAt), resume)
      }, delay)
    }

    // A 503/5xx is usually transient. Keep the overlay honest, but poll for a
    // health transition and reload as soon as the endpoint is readable again.
    // The actual reload still honours Retry-After; the poll only asks for the
    // status line (Range: bytes=0-1).
    const startUnavailableRecovery = (
      httpStatus: number | undefined,
      retryAfterMs: number | undefined,
      fallbackAt: number,
      resume: boolean,
    ) => {
      if (disposed || !fallbackUrl || unavailableProbeStarted) {
        if (unavailableProbeStarted) scheduleUnavailableReload(httpStatus, retryAfterMs, fallbackAt, resume)
        return
      }
      unavailableProbeStarted = true
      unavailableResume = resume
      let probeIndex = 0
      const runProbe = async () => {
        unavailableProbeTimer = null
        if (disposed || !fallbackUrl) return
        const probe = await probePlaybackStatus(fallbackUrl)
        if (disposed || mediaFailed) return
        const status = probe?.status
        if (status !== undefined && status < 400) {
          pendingRecoveryInfo = { cause: 'unavailable', httpStatus, fallback: true }
          replayFallbackAt(fallbackPosition(fallbackAt), unavailableResume)
          return
        }
        if (probeIndex < UNAVAILABLE_PROBE_DELAYS_MS.length - 1) {
          probeIndex += 1
          unavailableProbeTimer = setTimeout(runProbe, UNAVAILABLE_PROBE_DELAYS_MS[probeIndex])
          return
        }
        scheduleUnavailableReload(httpStatus, retryAfterMs, fallbackAt, unavailableResume)
      }
      unavailableProbeTimer = setTimeout(runProbe, UNAVAILABLE_PROBE_DELAYS_MS[0])
    }

    const reportFallbackFailure = async () => {
      if (disposed || fallbackProbeInFlight) return
      fallbackProbeInFlight = true
      const mediaErrorCode = video.error?.code
      const failedAt = video.currentTime || lastPlaybackPosition
      const probe = lastNetworkStatus === undefined
        ? await probePlaybackStatus(fallbackUrl)
        : undefined
      fallbackProbeInFlight = false
      if (disposed || mediaFailed) return
      const httpStatus = probe?.status ?? lastNetworkStatus
      const probedStatus = probe?.status
      const retryAfterMs = probe?.retryAfterMs
      let cause = classifyPlaybackFailure(httpStatus, mediaErrorCode)
      // The media element hides the status of its final Range. A later
      // redirected probe can succeed on a different signed CDN URL. Never
      // identify that 206 as the failing response or retry the cached URL.
      if (probe?.status === 206 && (mediaErrorCode === 2 || mediaErrorCode === 4)) {
        const redirectedRange = Boolean(probe.redirected && failedAt > 0 && fallbackUrl &&
          new URL(fallbackUrl, location.href).origin === location.origin &&
          /^\/api\/content\/[^/]+$/.test(new URL(fallbackUrl, location.href).pathname))
        reportMediaFailure({ cause: mediaErrorCode === 2 ? 'network' : 'unavailable',
          mediaErrorCode, probeStatus: probe.status, redirectedRange })
        return
      }
      // Re-arming the media element turns the retry's own failure into code 4
      // even when the original problem was an unreachable network. Keep the
      // cause we were already retrying instead of flipping to "unsupported".
      if (cause === 'unsupported' && probedStatus === undefined && fallbackNetworkAttempts > 0) {
        cause = 'network'
      }

      // The media element has no retry layer of its own. A short outage used to
      // turn into a permanent failure, and the crossOrigin retry's second code-4
      // error overwrote the network cause. Retry the same source with backoff;
      // a successful `playing` resets the budget.
      if (cause === 'network') {
        fallbackResumeOnReconnect = !video.paused || playIntentRef?.current === true
      }
      if (cause === 'network' && fallbackUrl && fallbackNetworkAttempts < FALLBACK_NETWORK_RETRY_DELAYS_MS.length) {
        const delay = FALLBACK_NETWORK_RETRY_DELAYS_MS[fallbackNetworkAttempts]
        fallbackNetworkAttempts += 1
        if (fallbackRetryTimer !== null) clearTimeout(fallbackRetryTimer)
        fallbackRetryTimer = setTimeout(() => {
          fallbackRetryTimer = null
          if (disposed || sourceType !== 'fallback') return
          pendingRecoveryInfo = { cause: 'network', httpStatus, fallback: true }
          replayFallbackAt(fallbackPosition(0))
        }, delay)
        return
      }

      // 503/5xx: the endpoint is telling us it is transiently unavailable.
      // Show the honest overlay once, then keep polling/reloading in the
      // background so a recovered endpoint clears it without a page refresh.
      if (cause === 'unavailable' && httpStatus !== undefined && httpStatus >= 500) {
        const wasPlaying = !video.paused || playIntentRef?.current === true
        if (!unavailableReported) {
          unavailableReported = true
          terminalFailureReported = true
          onPlaybackErrorRef.current?.({ cause, httpStatus, mediaErrorCode })
        }
        startUnavailableRecovery(httpStatus, retryAfterMs, fallbackPosition(0), wasPlaying)
        return
      }

      if (terminalFailureReported) return
      terminalFailureReported = true
      onPlaybackErrorRef.current?.({ cause, httpStatus: probedStatus === undefined ? httpStatus : undefined,
        probeStatus: probedStatus, mediaErrorCode })
    }

    // A native media error is terminal for this source. An optional startup
    // manifest check describes that check only, never the failed segment.
    const failNative = () => {
      if (!nativeWatch || disposed || mediaFailed || terminalFailureReported) return
      terminalFailureReported = true
      const reported = nativeWatch.pending()
      const retry = nativeWatch.retrying()
      nativeWatch.close()
      const code = video.error?.code
      const position = video.currentTime > 0 ? video.currentTime : lastPlaybackPosition
      const finish = (probeStatus?: number) => {
        const cause = probeStatus && probeStatus >= 400 ? classifyPlaybackFailure(probeStatus, code)
          : code === 3 ? 'decode' : code === 2 ? 'network' : 'unavailable'
        const info: PlaybackFailureInfo = { cause, mediaErrorCode: code, probeStatus,
          hlsErrorType: 'nativeMedia', hlsErrorDetails: 'nativeHlsMediaError' }
        // A still-refused explicit retry keeps the original incident. A new
        // failure at another position or with different evidence is distinct.
        const repeat = retry?.hlsErrorDetails === 'nativeHlsMediaError' && retry.cause === cause &&
          retry.mediaErrorCode === code && retry.probeStatus === probeStatus && Math.abs(retry.position - position) < 0.025
        const nativeIssue: NativeIssue = reported || (repeat ? retry : {
          incidentId: globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(36).slice(2),
          cause, mediaErrorCode: code, probeStatus, hlsErrorDetails: 'nativeHlsMediaError', position,
        })
        if (!reported && !repeat) reportObservedFailure(disposed ? null : video, {
          ...info, incidentId: nativeIssue.incidentId,
          position, projectId, videoId, quality: 'hls', sourceQuality: false, recovered: false, fallback: false,
        })
        reportMediaFailure({ ...info, nativeIssue, controlled: true, reported: true })
      }
      if (!reported && !position && (code === 2 || code === 4)) {
        void probePlaybackStatus(currentHlsUrl).then(probe => finish(probe?.status))
      } else {
        finish()
      }
    }

    function startHlsJs() {
      if (mediaFailed) return
      const media = video
      const sourceUrl = currentHlsUrl
      if (disposed || !media || !sourceUrl) return
      if (hls) {
        try {
          hls.destroy()
        } catch {
          // The previous instance may already have torn down its media source.
        }
        hls = null
      }
      sourceType = 'hls'
      terminalFailureReported = false
      setIsUsingHls(true)
      media.preload = 'auto'
      lease?.close()
      lease = videoId ? hlsLease({
        video: media, videoId, projectId, manifest: sourceUrl,
        canRenew: !!renewal.current.renewStream,
        renew: async signal => {
          const before = renewal.current
          if (before.videoId !== videoId || !before.renewStream) return null
          const result = await before.renewStream(videoId, 'hls')
          if (!result || signal.aborted || renewal.current.videoId !== videoId) return null
          if (typeof result === 'string') return result
          // Boolean callers commit the replacement URL via React props.
          while (!signal.aborted && renewal.current.videoId === videoId) {
            const next = renewal.current.latestHlsUrl
            if (next && next !== before.latestHlsUrl) return next
            await new Promise(resolve => setTimeout(resolve, 20))
          }
          return null
        },
        invalid: () => {
          if (disposed || mediaFailed) return
          reportMediaFailure({ cause: 'unavailable', hlsErrorType: 'networkError',
            hlsErrorDetails: 'manifestIdentityMismatch' })
          hls?.stopLoad()
          media.pause()
        },
        refuse: (httpStatus, hlsErrorDetails, cause) => {
          if (disposed || mediaFailed) return
          reportMediaFailure({ cause, reported: true, controlled: true, httpStatus,
            hlsErrorType: 'networkError', hlsErrorDetails })
          hls?.stopLoad()
          media.pause()
        },
      }) : undefined
      hls = new Hls({
        ...(lease ? { loader: lease.loader } : {
          manifestLoadingMaxRetry: 4,
          manifestLoadingRetryDelay: 1000,
          manifestLoadingMaxRetryTimeout: 8000,
          fragLoadingMaxRetry: 4,
          fragLoadingRetryDelay: 1000,
          fragLoadingMaxRetryTimeout: 8000,
        }),
        enableWorker: true,
        lowLatencyMode: false,
        // Keep enough media around the playhead to avoid an immediate stall
        // after a seek while still allowing hls.js to discard stale data.
        backBufferLength: 30,
        maxBufferLength: 12,
        maxMaxBufferLength: 24,
        maxFragLookUpTolerance: 0.1,
      })

      hls.on(Events.MEDIA_ATTACHED, () => {
        if (!disposed && !mediaFailed) hls?.loadSource(sourceUrl)
      })

      hls.on(Events.MANIFEST_PARSED, () => {
        if (disposed || mediaFailed) return
        manifestReady = true
        networkRecoveryAttempts = 0
        lastNetworkStatus = undefined
        applyPendingSeek()
      })

      hls.on(Events.FRAG_LOADED, () => {
        if (disposed || mediaFailed) return
        // A completed fragment proves the current source is healthy. Network
        // failures from earlier seek targets must not carry into later seeks,
        // and a rebuilt session starts its retry budget over.
        if (networkRecoveryAttempts > 0) {
          onPlaybackRecoveredRef.current?.({
            cause: lastFailureInfo?.cause ?? 'network',
            httpStatus: lastFailureInfo?.httpStatus ?? lastNetworkStatus,
            hlsErrorType: lastFailureInfo?.hlsErrorType,
          })
        }
        networkRecoveryAttempts = 0
        sourceRestartAttempts = 0
        hlsOnlyRecoveryAttempts = 0
        triedNativeHlsFallback = false
        sawUnsupportedCodecError = false
        lastFailureInfo = null
        lastNetworkStatus = undefined
      })

      hls.on(Events.ERROR, (_event, data: ErrorData) => {
        if (disposed || !hls || mediaFailed) return
        // A known corrupt VOD segment must not be marked as a gap and skipped.
        // Benign nonfatal signals such as a short buffer stall remain advisory.
        const corrupt = ['fragParsingError', 'fragDecryptError', 'manifestParsingError',
          'levelParsingError', 'fragGap'].includes(String(data.details))
        if (!data.fatal && !(lease && corrupt)) return

        const rawStatus = data.response?.code
        const status = typeof rawStatus === 'number' && rawStatus > 0 ? rawStatus : undefined
        if (status !== undefined) lastNetworkStatus = status
        const failureStatus = status ?? lastNetworkStatus
        const mediaErrorCode = video.error?.code
        const isCodecError = HLS_UNSUPPORTED_CODEC_DETAILS.has(String(data.details))
        if (isCodecError) sawUnsupportedCodecError = true
        let cause = classifyPlaybackFailure(failureStatus, mediaErrorCode)
        // A dead connection has no HTTP status, and the media element reports
        // it as code 4 — the same code a truly unsupported source uses. The
        // browser's own reachability flag is the tiebreaker; a real format
        // refusal resolves to 415/unsupported once the network is back.
        const browserOffline = typeof navigator !== 'undefined' && navigator.onLine === false
        if (browserOffline && cause !== 'auth') cause = 'network'
        if (
          cause === 'unsupported' &&
          data.type === ErrorTypes.NETWORK_ERROR &&
          failureStatus === undefined
        ) {
          cause = 'network'
        }
        if ((cause === 'network' || cause === 'unsupported') && data.type === ErrorTypes.MEDIA_ERROR) {
          // A fatal media error (or a Chromium MSE
          // DEMUXER_ERROR_COULD_NOT_PARSE mapped to MediaError 4) means the
          // buffer could not be parsed/appended, not an unsupported HLS player.
          cause = 'decode'
        } else if (isCodecError && cause === 'unsupported' && failureStatus === undefined) {
          cause = 'decode'
        }
        // Keep the fatal error across session rebuilds. `lastNetworkStatus`
        // alone is cleared by restartHls(), which used to turn every terminal
        // failure into a statusless "network" one.
        lastFailureInfo = {
          cause,
          httpStatus: failureStatus,
          mediaErrorCode,
          hlsErrorType: String(data.type),
          hlsErrorDetails: String(data.details),
        }

        if (lease) {
          const terminal = { ...lastFailureInfo, cause: mediaErrorCode === 3 ? 'decode' as const : cause }
          reportObservedFailure(media, { ...terminal, videoId, projectId, quality: 'hls',
            ...terminalEvidence(media, videoId, lastPlaybackPosition), recovered: false, fallback: false })
          reportMediaFailure({ ...terminal, controlled: true, reported: true })
          hls?.stopLoad()
          media.pause()
          return
        }

        if (mediaErrorCode === 3 || cause === 'decode' || data.type === ErrorTypes.MEDIA_ERROR) {
          reportMediaFailure({ ...lastFailureInfo, cause: mediaErrorCode === 3 ? 'decode' : cause })
          return
        }
        if (data.type === ErrorTypes.NETWORK_ERROR) {
          // A 401/403 means the media URL itself was refused. The player owns
          // the re-mint and fallback decision: hand it the auth cause instead
          // of silently swapping to the progressive rendition.
          if (status === 401 || status === 403) {
            if (terminalFailureReported) return
            terminalFailureReported = true
            onPlaybackErrorRef.current?.({
              cause: 'auth',
              httpStatus: status,
              mediaErrorCode,
              hlsErrorType: String(data.type),
              hlsErrorDetails: String(data.details),
            })
            return
          }
          if (networkRecoveryAttempts < 5) {
            networkRecoveryAttempts += 1
            const retryDelay = Math.min(8000, 500 * Math.pow(2, networkRecoveryAttempts - 1))
            if (recoveryTimer !== null) clearTimeout(recoveryTimer)
            recoveryTimer = setTimeout(() => {
              recoveryTimer = null
              if (disposed || !hls) return
              if (manifestReady && Number.isFinite(media.currentTime)) {
                scheduleLoadAt(media.currentTime, true)
              } else {
                hls.startLoad()
              }
            }, retryDelay)
            return
          }
        }

        restartHls()
      })

      hls.attachMedia(media)
    }

    const handleMediaElementError = () => {
      if (terminalFailureReported) return
      if (nativeWatch) return failNative()
      if (video.error?.code === 3) {
        reportMediaFailure({ cause: 'decode', mediaErrorCode: 3,
          hlsErrorType: sourceType === 'hls' ? 'mediaElement' : undefined })
        return
      }
      if (sourceType === 'hls') {
        // Only fill the gap if the element failed before hls.js provided details.
        if (!lastFailureInfo) {
          const rawCause = classifyPlaybackFailure(lastNetworkStatus, video.error?.code)
          lastFailureInfo = {
            cause: hls && lastNetworkStatus === undefined && rawCause === 'unsupported' ? 'decode' : rawCause,
            httpStatus: lastNetworkStatus,
            mediaErrorCode: video.error?.code,
            hlsErrorType: 'mediaElement',
          }
        }
        if (lastFailureInfo.cause === 'decode') {
          reportMediaFailure(lastFailureInfo)
          return
        }
        if (hls) restartHls()
      } else if (sourceType === 'fallback') {
        if (progressive) {
          const { httpStatus, reported } = progressive.status()
          stopProgressive(httpStatus || 0, reported)
          return
        }
        void reportFallbackFailure()
      }
    }

    listenToVideo('error', handleMediaElementError)

    // Keep seeks made before the manifest/metadata is ready. hls.js cannot
    // select a fragment for those seeks yet, so replay the latest target as
    // soon as the level is available. Registered once; a rebuilt HLS session
    // reuses the same listeners.
    listenToVideo('seeking', () => {
      if (disposed || !Number.isFinite(video.currentTime)) return
      pendingSeekPosition = Math.max(0, video.currentTime)
      if (manifestReady) scheduleLoadAt(video.currentTime)
    })

    const rememberPlaybackPosition = () => {
      if (Number.isFinite(video.currentTime) && video.currentTime > 0) {
        lastPlaybackPosition = video.currentTime
        carriedPositionRef.current = { key: carryKey, position: video.currentTime }
      }
    }
    listenToVideo('timeupdate', rememberPlaybackPosition)
    // A completed seek has reached its target; keeping the target pending makes
    // the next metadata/duration notification rewind the playhead to it later.
    listenToVideo('seeked', () => {
      if (Number.isFinite(video.currentTime)) {
        lastPlaybackPosition = video.currentTime
        carriedPositionRef.current = { key: carryKey, position: video.currentTime }
      }
      if (pendingSeekPosition === null || !Number.isFinite(video.currentTime)) return
      // hls.js cannot select a fragment for a seek made before the manifest is
      // parsed; keep that target for MANIFEST_PARSED.
      if (!manifestReady && hls) return
      if (Math.abs(video.currentTime - clampToDuration(pendingSeekPosition)) <= 0.5) {
        pendingSeekPosition = null
      }
    })

    // hls.js exposes `loadingEnabled` as a start/stop switch, not as an
    // indication that a fragment request is currently in flight. Let the
    // position/cooldown guard in scheduleLoadAt decide whether a restart
    // is useful so a stalled loader can recover as well.
    const handleWaiting = () => {
      if (disposed || mediaFailed || lease?.pending() || !manifestReady || !Number.isFinite(video.currentTime)) return
      scheduleLoadAt(video.currentTime)
    }
    listenToVideo('waiting', handleWaiting)
    listenToVideo('stalled', handleWaiting)

    listenToVideo('playing', () => {
      if (mediaFailed || nativeWatch) return
      const recovered = pendingRecoveryInfo ?? (
        networkRecoveryAttempts > 0
          ? {
              cause: lastFailureInfo?.cause ?? 'network' as const,
              httpStatus: lastFailureInfo?.httpStatus ?? lastNetworkStatus,
              hlsErrorType: lastFailureInfo?.hlsErrorType,
            }
          : undefined
      )
      pendingRecoveryInfo = null
      hlsOnlyRecoveryAttempts = 0
      triedNativeHlsFallback = false
      sawUnsupportedCodecError = false
      lastFailureInfo = null
      fallbackNetworkAttempts = 0
      fallbackResumeOnReconnect = false
      unavailableProbeStarted = false
      unavailableRetryAttempts = 0
      unavailableReported = false
      unavailableResume = false
      if (unavailableProbeTimer !== null) {
        clearTimeout(unavailableProbeTimer)
        unavailableProbeTimer = null
      }
      if (unavailableRetryTimer !== null) {
        clearTimeout(unavailableRetryTimer)
        unavailableRetryTimer = null
      }
      // A healthy playback proves the last refused URL is no longer in play.
      // Without this, a later fallback failure could inherit an old HLS 403.
      lastNetworkStatus = undefined
      terminalFailureReported = false
      onPlaybackRecoveredRef.current?.(recovered)
    })
    if (manual) listenToVideo('loadeddata', applyPendingSeek)
    listenToVideo('loadedmetadata', applyPendingSeek)
    listenToVideo('durationchange', applyPendingSeek)

    // A progressive source has no reconnection layer in the media element. If
    // the browser had already given up while the device was offline, coming
    // back online should reload the same URL at the last position instead of
    // leaving a dead element behind the failure message.
    const handleOnline = () => {
      if (mediaFailed || progressive) return
      if (disposed || sourceType !== 'fallback' || !fallbackUrl) return
      const stalled = Boolean(video.error) || (!video.paused && video.readyState < 3)
      if (!stalled) return
      const at = Number.isFinite(video.currentTime) && video.currentTime > 0
        ? video.currentTime
        : lastPlaybackPosition
      // The failure handler cleared the play intent; a viewer who was watching
      // should get that intent back when the device reconnects.
      if (fallbackResumeOnReconnect && playIntentRef) playIntentRef.current = true
      fallbackResumeOnReconnect = false
      pendingRecoveryInfo = { cause: 'network', httpStatus: lastNetworkStatus, fallback: true }
      replayFallbackAt(at)
    }
    window.addEventListener('online', handleOnline)

    if (currentHlsUrl && canUseHlsJs) {
      startHlsJs()
    } else if (currentHlsUrl && canUseNativeHls) {
      setVideoSource(currentHlsUrl, 'hls')
    } else if (fallbackUrl) {
      setVideoSource(fallbackUrl, 'fallback')
    } else {
      // An HLS-only source in a browser that supports neither MSE nor
      // native playback has no way to play it, whatever the network does.
      onPlaybackErrorRef.current?.({ cause: 'unsupported' })
    }

    return () => {
      disposed = true
      finishBufferIssue?.()
      nativeWatch?.close()
      progressive?.close()
      lease?.close()
      if (Number.isFinite(video.currentTime) && video.currentTime > 0) {
        carriedPositionRef.current = { key: carryKey, position: video.currentTime, playing: !video.paused }
      }
      for (const [type, handler] of videoListeners) video.removeEventListener(type, handler)
      window.removeEventListener('online', handleOnline)
      if (seekLoadTimer !== null) clearTimeout(seekLoadTimer)
      if (recoveryTimer !== null) clearTimeout(recoveryTimer)
      if (restartTimer !== null) clearTimeout(restartTimer)
      if (fallbackRetryTimer !== null) clearTimeout(fallbackRetryTimer)
      if (unavailableProbeTimer !== null) clearTimeout(unavailableProbeTimer)
      if (unavailableRetryTimer !== null) clearTimeout(unavailableRetryTimer)
      if (hlsOnlyRecoveryTimer !== null) clearTimeout(hlsOnlyRecoveryTimer)
      pendingForceLoad = false
      hls?.destroy()
      video.pause()
      video.preload = previousPreload
      if (!released) {
        video.removeAttribute('src')
        video.load()
      }
    }
  }, [manualNativeRetry, nativeVersion, attachmentKey, enabled, fallbackBinding, hlsUrl, playIntentRef, videoRef, videoId, projectId, progressiveQuality, playbackSelection])

  // Independent of the attachment effect. Observing a selection can never
  // change a URL, invalidate an HLS loader or clear a buffered interval.
  useEffect(() => {
    const element = videoRef.current
    if (enabled && element && videoId) return observePresentation(element, videoId, playbackSelection)
  }, [enabled, videoId, videoRef, attachmentKey, playbackSelection, projectId, progressiveQuality, hlsUrl, fallbackBinding])

  return { isUsingHls, nativeWait, nativeReview }
}
