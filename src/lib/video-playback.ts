import { within720 } from './plan-preview'

type PlaybackVideoShape = {
  status?: string | null
  approved?: boolean
  width?: number | null
  height?: number | null
  hlsPath?: string | null
  preview2160Path?: string | null
  cleanPreview2160Path?: string | null
  preview1080Path?: string | null
  preview720Path?: string | null
  cleanPreview1080Path?: string | null
  cleanPreview720Path?: string | null
  originalStoragePath?: string | null
}

// The initial project preference may resolve to a neighbouring preview. A
// menu selection may only use its own approved (or watermarked) object.
// Some legacy imports stored the original in every preview column.
export function previewMenuTiers(video: PlaybackVideoShape) {
  const pick = (clean?: string | null, preview?: string | null) =>
    (video.approved && clean) || preview || null
  const low = pick(video.cleanPreview720Path, video.preview720Path)
  const hd = pick(video.cleanPreview1080Path, video.preview1080Path)
  const uhd = pick(video.cleanPreview2160Path, video.preview2160Path)
  const original = video.originalStoragePath
  // A same-path legacy record is only a candidate for a separate derivative.
  // The grant endpoint verifies the derivative before issuing its exact tier.
  return {
    '720p': hasProgressivePlayback(video) && (!low || low === original || (low !== hd && low !== uhd)),
    '1080p': !!hd && (hd === original || (hd !== low && hd !== uhd)),
  }
}

/**
 * Whether /api/content can actually answer a progressive playback request.
 *
 * The content endpoint answers 415 for an HLS-only video with no preview; an
 * original is only a progressive source when there is no HLS rendition. Share
 * and studio surfaces must make the same decision before minting a 720p token,
 * otherwise a non-HLS browser is handed a URL that is guaranteed to fail.
 */
export function hasProgressivePlayback(video: PlaybackVideoShape | null | undefined): boolean {
  if (!video) return false
  if (video.preview720Path || (video.approved && video.cleanPreview720Path)) return true
  return !video.hlsPath && video.status === 'READY' && Boolean(video.originalStoragePath) && within720(video.width, video.height)
}

/**
 * Which source a quick preview should mint. A progressive preview keeps the
 * 720p behaviour; an HLS-only video must mint an HLS token instead of a
 * progressive one that can only answer 415.
 */
export type QuickPreviewSource = 'progressive' | 'hls' | 'unavailable'

export function pickQuickPreviewSource(video: PlaybackVideoShape | null | undefined): QuickPreviewSource {
  if (hasProgressivePlayback(video)) return 'progressive'
  if (video?.hlsPath) return 'hls'
  return 'unavailable'
}

export type SourceQualityVideoShape = {
  status?: string | null
  sourceQualityPath?: string | null
  sourceQualityError?: string | null
  originalStoragePath?: string | null
  originalFileName?: string | null
  codec?: string | null
}

const INLINE_ORIGINAL_EXTENSIONS = ['.mp4', '.m4v', '.mov', '.webm'] as const

const NON_BROWSER_ORIGINAL_CODECS = new Set([
  'prores',
  'dnxhd',
  'dnxhr',
  'cfhd',
  'v210',
  'r210',
  'rawvideo',
  'qtrle',
  'hap',
  'mpeg1video',
  'mpeg2video',
  'wmv1',
  'wmv2',
  'wmv3',
  'vc1',
  'msmpeg4v1',
  'msmpeg4v2',
  'msmpeg4v3',
  'rv10',
  'rv20',
  'rv30',
  'rv40',
  'cinepak',
  'svq1',
  'svq3',
  'dvvideo',
])

export function canPlayOriginalInline(video: SourceQualityVideoShape | null | undefined): boolean {
  if (!video || video.status !== 'READY' || !video.originalStoragePath) return false
  if (video.sourceQualityError && video.sourceQualityError.includes('Alpha-channel')) return false

  const name = (video.originalFileName || video.originalStoragePath || '').toLowerCase()
  if (!INLINE_ORIGINAL_EXTENSIONS.some((ext) => name.endsWith(ext))) return false

  const codec = video.codec?.trim().toLowerCase()
  if (codec && NON_BROWSER_ORIGINAL_CODECS.has(codec)) return false

  return true
}

export function resolveSourceQualityPath(video: SourceQualityVideoShape | null | undefined): string | null {
  if (!video) return null
  if (video.sourceQualityPath) return video.sourceQualityPath
  return canPlayOriginalInline(video) ? video.originalStoragePath || null : null
}

export function canPlaySourceQuality(video: SourceQualityVideoShape | null | undefined): boolean {
  return Boolean(resolveSourceQualityPath(video))
}
