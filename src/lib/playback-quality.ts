/**
 * Playback rendition selection shared by the player and the quality menu.
 *
 * The background 1080p MP4 (`local1080Status`) is a progressive-only rendition:
 * there is no 1080 HLS ladder, so a 1080 preference must not be answered with
 * the 720p HLS manifest. The helpers here keep that decision pure and testable
 * without mounting the player.
 */

export type PlaybackQuality = '720p' | '1080p'

export type Local1080Status = 'NONE' | 'PENDING' | 'PROCESSING' | 'READY' | 'ERROR'

const LOCAL_1080_STATUSES: ReadonlySet<string> = new Set([
  'NONE',
  'PENDING',
  'PROCESSING',
  'READY',
  'ERROR',
])

/**
 * Normalize historical or stored quality preferences (including retired 2160p/900p)
 * to the two supported preview tiers: 720p and 1080p.
 */
export function normalizePlaybackQuality(
  value: string | null | undefined,
  allow1080p = true,
): PlaybackQuality {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (raw === '1080p' || raw === '2160p') {
    return allow1080p ? '1080p' : '720p'
  }
  return '720p'
}

/**
 * Whether the payload actually carries the local-1080 contract. Share links and
 * older project payloads omit both fields; those surfaces keep their previous
 * playback behaviour and do not render the menu.
 */
export function isLocal1080StatusKnown(status: string | null | undefined): status is Local1080Status {
  return typeof status === 'string' && LOCAL_1080_STATUSES.has(status)
}

/**
 * True when dimensions are either unknown or at least 1080p-class.
 * Prevents real 900p files from being falsely labelled or served as 1080p.
 */
export function isLocal1080AllowedForDimensions(
  width?: number | null,
  height?: number | null,
): boolean {
  const w = Number(width ?? 0)
  const h = Number(height ?? 0)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return true
  const shortSide = Math.min(w, h)
  return shortSide >= 1080
}

/** A 1080 rendition is playable only when the worker marked it READY and a URL exists. */
export function isLocal1080Ready(input: {
  local1080Status?: string | null
  streamUrl1080p?: string | null
  width?: number | null
  height?: number | null
}): boolean {
  return (
    input.local1080Status === 'READY' &&
    Boolean(input.streamUrl1080p) &&
    isLocal1080AllowedForDimensions(input.width, input.height)
  )
}

/**
 * Menu label for the local 1080p MP4 rendition. Always '1080P'; 900p is no
 * longer surfaced as a separate tier.
 */
export function local1080TierLabel(_width?: number | null, _height?: number | null): string {
  return '1080P'
}

export type Local1080MenuState = 'ready' | 'processing' | 'unavailable'

/**
 * What the 1080 menu row should say and whether it can be clicked.
 * PENDING/PROCESSING are the only states the worker will still resolve on its
 * own; READY without a URL and every other state (including NONE/ERROR) are
 * unavailable. A READY rendition only counts once its token-minted URL exists.
 */
export function local1080MenuState(
  status: string | null | undefined,
  hasStream: boolean,
): Local1080MenuState {
  if (status === 'READY') return hasStream ? 'ready' : 'unavailable'
  if (status === 'PENDING' || status === 'PROCESSING') return 'processing'
  return 'unavailable'
}

/**
 * Clip a requested quality to what the selected video and team plan can actually play.
 */
export function clipPreferredQuality(
  quality: PlaybackQuality | string,
  input: {
    local1080Status?: string | null
    streamUrl1080p?: string | null
    width?: number | null
    height?: number | null
  },
  canPlay1080p = true,
): PlaybackQuality {
  const normalized = normalizePlaybackQuality(quality, canPlay1080p)
  if (normalized !== '1080p') return '720p'
  if (!isLocal1080AllowedForDimensions(input.width, input.height)) return '720p'
  if (!isLocal1080StatusKnown(input.local1080Status)) return '1080p'
  return isLocal1080Ready(input) ? '1080p' : '720p'
}

export interface PlaybackSource {
  videoId: string | null
  url: string
  hlsUrl: string
  quality: PlaybackQuality
}

/**
 * Resolve which rendition to hand the media element.
 *
 * `supportsHls` is the caller's final answer: false (a 1080 MP4 preference, or
 * a forced progressive fallback) must bypass HLS even when a manifest exists.
 */
export function resolvePlaybackSource(
  video: {
    id?: string
    streamUrl720p?: string | null
    streamUrl1080p?: string | null
    hlsUrl720p?: string | null
    sourceUrl?: string | null
  } | null,
  defaultQuality: PlaybackQuality | string,
  supportsHls: boolean,
  preferSourceQuality = false,
): PlaybackSource {
  const normalizedDefault = normalizePlaybackQuality(defaultQuality, true)
  if (!video) {
    return { videoId: null, url: '', hlsUrl: '', quality: normalizedDefault }
  }

  if (preferSourceQuality && video.sourceUrl) {
    return { videoId: video.id || null, url: video.sourceUrl, hlsUrl: '', quality: normalizedDefault }
  }

  let url = ''
  let quality: PlaybackQuality = normalizedDefault

  if (normalizedDefault === '1080p') {
    if (video.streamUrl1080p) {
      url = video.streamUrl1080p
      quality = '1080p'
    } else {
      url = video.streamUrl720p || ''
      quality = '720p'
    }
  } else if (video.streamUrl720p) {
    url = video.streamUrl720p
    quality = '720p'
  }

  const hlsUrl = supportsHls ? (video.hlsUrl720p || '') : ''
  if (hlsUrl) quality = '720p'

  return { videoId: video.id || null, url, hlsUrl, quality }
}
