import { mediaCdnEnabled, MediaDeliveryError } from '@/lib/media-cdn'
import { progressiveGrant } from '@/lib/progressive-grant'
import { progressiveRange } from '@/lib/progressive-range'
import { digest } from '@/lib/playback-identity'
import { readVideoCover } from '@/lib/video-cover'
import { inlinePlayback } from '@/lib/inline-playback'
import { verifiedPlayback } from '@/lib/verified-playback'
import { PlaybackMismatch } from '@/lib/playback-block-stream'
import { resolvePlanPreview } from '@/lib/resolve-plan-preview'
import { isOnboardingTutorialPath } from '@/lib/plan-preview'
import { readPlanHls } from '@/lib/plan-hls'
import { previewMatches } from '@/lib/plan-media-probe'
import { visibleVideoAssets } from '@/lib/comment-asset-policy'
import { NextRequest, NextResponse } from 'next/server'
import { TOKEN_MAX_LIFETIME_SECONDS, verifyVideoAccessToken, detectHotlinking, trackVideoAccess, logSecurityEvent, getSecuritySettings } from '@/lib/video-access'
import { getRedis } from '@/lib/redis'
import { prisma } from '@/lib/db'
import { LIVE_PROJECT } from '@/lib/project-recycle-policy'
import { createReadStream, existsSync, statSync } from 'fs'
import { getFilePath, getVideoContentType, isS3Mode, createWebReadableStream, downloadFile } from '@/lib/storage'
import sharp from 'sharp'
import { contentDispositionAttachment } from '@/lib/download-names'
import { canDownloadMedia } from '@/lib/download-permission'
import { sanitizeContentType } from '@/lib/file-validation'
import { reviewObjectResponse } from '@/lib/review-object-response'
import { rateLimit } from '@/lib/rate-limit'
import { getClientIpAddress } from '@/lib/utils'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError, logMessage } from '@/lib/logging'
import { isSourceQualityPlaybackEnabled } from '@/lib/settings'
import { trackSourceQualityEvent } from '@/lib/source-quality-analytics'
import { resolveSourceQualityPath } from '@/lib/video-playback'
import { isLocal1080AllowedForDimensions } from '@/lib/playback-quality'
import { getTeamEntitlements, PLAN_ENTITLEMENT_ERROR_CODE } from '@/lib/team-entitlements'
import {
  STREAM_CHUNK_SIZE_BYTES,
  STREAM_HIGH_WATER_MARK_BYTES,
  parseBoundedRangeHeader,
  parseDownloadRangeHeader,
} from '@/lib/transfer-tuning'


export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const CONTENT_SESSION_WINDOW_SECONDS = 60
// Keep the existing single fixed-window key and ceiling, including during a
// rolling upgrade. Refused artwork must neither spend a playback slot nor
// extend the window. Check + debit is atomic across all app instances.
const ADMIT_SESSION_REQUEST = `
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
local ttl = redis.call('TTL', KEYS[1])
if ttl == -1 then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
  ttl = tonumber(ARGV[2])
end
if used >= tonumber(ARGV[1]) then return math.max(1, ttl) end
if redis.call('INCR', KEYS[1]) == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return 0
`
const HLS_MANIFEST_QUERY_PARAM = 'manifest'

// Coalesce only concurrent metadata reads. Approval can change between ranges.
type VideoMetadata = {
  id: string
  projectId: string
  originalFileName: string
  originalFileSize: bigint
  originalStoragePath: string
  codec: string | null
  hlsPath: string | null
  sourceQualityPath: string | null
  sourceQualityBytes: bigint | null
  sourceQualityError: string | null
  cleanPreview2160Path: string | null
  cleanPreview1080Path: string | null
  cleanPreview720Path: string | null
  preview2160Path: string | null
  preview1080Path: string | null
  preview720Path: string | null
  thumbnailPath: string | null
  width: number
  height: number
  approved: boolean
  status: string
  project: {
    teamId: string
    title: string
    allowAssetDownload: boolean
    watermarkEnabled: boolean
    applyPreviewLut: boolean
  }
}

// Error messages are needed only when a request is rejected, but this route is
// also used for every local Range request. Cache the merged locale messages so
// those hot-path requests do not repeatedly deep-merge the JSON dictionaries.
const contentShareMessagesCache = new Map<string, Promise<Record<string, any>>>()

function getContentShareMessages(locale: string): Promise<Record<string, any>> {
  const cached = contentShareMessagesCache.get(locale)
  if (cached) return cached

  const loadPromise = loadLocaleMessages(locale).then((messages) => messages?.share || {})
  contentShareMessagesCache.set(locale, loadPromise)
  void loadPromise.catch(() => {
    if (contentShareMessagesCache.get(locale) === loadPromise) contentShareMessagesCache.delete(locale)
  })
  return loadPromise
}

async function getVideoMetadata(videoId: string, projectId: string): Promise<VideoMetadata | null> {
  return prisma.video.findFirst({
    where: {
      id: videoId,
      projectId,
      project: { ...LIVE_PROJECT, team: { status: 'ACTIVE' } },
      // A token can outlive a rollback for a few minutes. Do not serve the
      // superseded file while its access token remains in Redis.
      status: { not: 'ROLLED_BACK' },
    },
    select: {
      id: true,
      projectId: true,
      originalFileName: true,
      originalFileSize: true,
      originalStoragePath: true,
      codec: true,
      hlsPath: true,
      sourceQualityPath: true,
      sourceQualityBytes: true,
      sourceQualityError: true,
      cleanPreview2160Path: true,
      cleanPreview1080Path: true,
      cleanPreview720Path: true,
      preview2160Path: true,
      preview1080Path: true,
      preview720Path: true,
      thumbnailPath: true,
      width: true,
      height: true,
      approved: true,
      status: true,
      project: { select: { teamId: true, title: true, allowAssetDownload: true, watermarkEnabled: true, applyPreviewLut: true } },
    },
  }).then((video) => video as VideoMetadata | null)
}

// A refusal the player cannot read is indistinguishable from a dead network:
// without this header the browser reports status 0 to a CORS-mode request, so
// hls.js never learns it was a 403 and the reviewer is told to check their
// connection when the real cause is an expired viewing token. The body is only
// "access denied", and the success path already allows any origin.
function contentRefusal(
  status: number,
  error: string,
  headers?: Record<string, string>,
  code?: string,
): NextResponse {
  return NextResponse.json(code ? { error, code } : { error }, {
    status,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Retry-After, Content-Range, Content-Length, Accept-Ranges',
      'Cache-Control': 'no-store',
      'Server-Timing': 'mp4denied;desc="' + status + '"',
      ...headers,
    },
  })
}

// Range/empty responses still go through CORS so a cross-origin player can
// read the status instead of seeing an opaque network failure.
function contentEmpty(status: number, headers?: Record<string, string>): NextResponse {
  return new NextResponse(null, {
    status,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Retry-After, Content-Range, Content-Length, Accept-Ranges',
      'Cache-Control': 'no-store',
      ...headers,
    },
  })
}

/**
 * Content delivery endpoint - streams video/thumbnail content with security checks
 * Handles both admin and share token authentication with rate limiting and hotlink protection
 * Supports range requests for video streaming and direct downloads
 *
 * @param request - NextRequest with authorization header and optional range header
 * @param params - Route params containing the video access token
 * @returns Video/thumbnail stream with appropriate headers, or error response
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const locale = await getConfiguredLocale()
    const shareMessages = await getContentShareMessages(locale)


    const { token: root } = await params
    const { searchParams } = request.nextUrl
    const isDownload = searchParams.get('download') === 'true'
    const isInline = searchParams.get('inline') === 'true'
    const isThumb = searchParams.get('thumb') === 'true'
    const assetId = searchParams.get('assetId')
    const requestedManifestPath = searchParams.get(HLS_MANIFEST_QUERY_PARAM)
    const part = searchParams.get('part')
    const object = searchParams.get('object')
    const player = searchParams.get('_mp4')
    if (player !== null && (!/^[a-f0-9]{32}$/.test(player) || isDownload || isThumb || assetId || isInline || requestedManifestPath !== null || part !== null || object !== null)) {
      return contentRefusal(400, 'Invalid progressive playback request')
    }

    const grant = player ? progressiveGrant(request, root, player) : null
    if ((player && !grant) || (request.method === 'POST' && !grant?.control)) {
      return contentRefusal(403, 'Invalid playback control')
    }
    const token = grant?.token ?? root
    const securitySettings = await getSecuritySettings()

    const ipRateLimitResult = await rateLimit(request, {
      windowMs: 60 * 1000,
      maxRequests: securitySettings.ipRateLimit,
      message: shareMessages.tooManyNetworkRequests || 'Too many requests from your network. Please slow down and try again later.'
    }, 'content-stream-ip')

    if (ipRateLimitResult) {
      // Fire-and-forget: a rate-limit storm turns every blocked request into an
      // extra round trip to Postgres on the response path.
      void logSecurityEvent({
        type: 'RATE_LIMIT_HIT',
        severity: 'WARNING',
        ipAddress: getClientIpAddress(request),
        details: { limit: 'IP-based', window: '1 minute' },
        wasBlocked: true
      })

      ipRateLimitResult.headers.set('Access-Control-Allow-Origin', '*')
      ipRateLimitResult.headers.set('Access-Control-Expose-Headers', 'Retry-After, Content-Range, Content-Length, Accept-Ranges')
      ipRateLimitResult.headers.set('Cache-Control', 'no-store')
      return ipRateLimitResult
    }

    const redis = getRedis()
    const tokenKey = `video_access:${token}`
    const rawTokenData = await redis.get(tokenKey)

    if (!rawTokenData) {
      return contentRefusal(403, shareMessages.accessDenied || 'Access denied',
        grant?.control ? { 'X-Playback-Error': 'MP4_GRANT_MISSING' } : undefined)
    }

    const preliminaryTokenData = JSON.parse(rawTokenData)

    const sessionId = preliminaryTokenData.sessionId

    if (!sessionId) {
      return contentRefusal(401, shareMessages.accessDenied || 'Access denied')
    }

    // Authorization is live for every request. Only the frequency of idle
    // writes varies between controlled players and legacy requests.
    const verifiedToken = await verifyVideoAccessToken(token, request, sessionId, rawTokenData, !!player, !grant?.control || grant.touch)
    if (!verifiedToken) {
      return contentRefusal(403, shareMessages.accessDenied || 'Access denied')
    }
    const isAdminRequest = verifiedToken.isAdmin === true

    // Asset bytes require a token minted for that exact asset; a playback token
    // cannot be turned into an arbitrary asset read by adding `assetId`.
    if ((verifiedToken.assetId ?? null) !== assetId ||
        (isDownload && verifiedToken.quality !== 'original') ||
        (verifiedToken.quality === 'original' && !isDownload && !(assetId && isInline)) ||
        (isDownload && isInline)) {
      return contentRefusal(403, shareMessages.accessDenied || 'Access denied')
    }

    // Ordinary video scrubbing remains protected by the IP and per-video
    // limits. A Range header cannot make an image or playlist a video seek.
    const rangeHeader = request.headers.get('range')
    const isRangeRequest = !!rangeHeader
    const requestedQuality = verifiedToken.quality
    if (!isRangeRequest || requestedQuality === 'thumbnail' || requestedQuality === 'hls') {
      const sessionRateLimit = isAdminRequest
        ? securitySettings.sessionRateLimit
        : securitySettings.shareSessionRateLimit
      // Reserve the last tenth for verified playback only. Never infer the
      // resource class from a client-supplied format flag or Sec-Fetch-Dest.
      const playback = !isDownload && !isInline && !isThumb && !assetId && !verifiedToken.assetId &&
        ['hls', '720p', '1080p', 'source'].includes(requestedQuality)
      const ceiling = playback ? sessionRateLimit : sessionRateLimit - Math.floor(sessionRateLimit / 10)
      const retryAfter = await redis.eval(ADMIT_SESSION_REQUEST, 1,
        `content-session-count:${sessionId}`, ceiling, CONTENT_SESSION_WINDOW_SECONDS) as number
      if (retryAfter > 0) {
        void logSecurityEvent({
          type: 'RATE_LIMIT_HIT',
          severity: 'INFO',
          projectId: preliminaryTokenData.projectId,
          sessionId,
          ipAddress: getClientIpAddress(request),
          details: {
            limit: isAdminRequest ? 'Admin session-based' : 'Share session-based',
            window: '1 minute'
          },
          wasBlocked: true
        })

        return contentRefusal(429,
          shareMessages.videoStreamingRateLimitExceeded || 'Video streaming rate limit exceeded. Please wait a moment.',
          { 'Retry-After': String(retryAfter) })
      }
    }

    const hotlinkCheck = await detectHotlinking(
      request,
      sessionId,
      verifiedToken.videoId,
      verifiedToken.projectId
    )

    if (hotlinkCheck.isHotlinking) {
      if (securitySettings.hotlinkProtection === 'BLOCK_STRICT') {
        await logSecurityEvent({
          type: 'HOTLINK_BLOCKED',
          severity: hotlinkCheck.severity || 'WARNING',
          projectId: verifiedToken.projectId,
          videoId: verifiedToken.videoId,
          sessionId,
          ipAddress: getClientIpAddress(request),
          referer: request.headers.get('referer') || undefined,
          details: { reason: hotlinkCheck.reason },
          wasBlocked: true
        })
        
        return contentRefusal(403, shareMessages.accessDenied || 'Access denied')
      }
    }

    const video = await getVideoMetadata(verifiedToken.videoId, verifiedToken.projectId)

    if (!video) {
      return contentRefusal(404, shareMessages.accessDenied || 'Access denied')
    }

    const originalPath = video.originalStoragePath
    if (requestedQuality !== 'hls' && (requestedManifestPath !== null || part !== null || object !== null)) {
      return contentRefusal(400, 'Unexpected HLS selector')
    }
    if (player && (!['720p', '1080p', 'source'].includes(requestedQuality) || verifiedToken.assetId)) {
      return contentRefusal(403, 'Invalid playback permission')
    }
    const hlsPath = (video as any).hlsPath as string | null | undefined
    const cdn = !isDownload && !assetId && requestedQuality !== 'thumbnail' && mediaCdnEnabled()
    const planned = request.headers.get('X-Media-Plan') === '2'
    if (request.headers.has('X-Media-Plan') && !planned) {
      return contentRefusal(409, 'Update media reader', undefined, 'MEDIA_READER_REQUIRED')
    }
    if (planned && (request.headers.get('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) {
      return contentRefusal(403, 'Media plan must be same-origin')
    }
    if (planned && (!player || !cdn || request.method !== 'GET' || searchParams.get('_edge') !== '1')) {
      return contentRefusal(409, 'Controlled CDN playback unavailable')
    }
    if (searchParams.has('_edge') && !planned && !grant?.control) {
      return contentRefusal(409, 'Media reader unavailable', undefined, 'MEDIA_READER_REQUIRED')
    }

    // Never let the origin URL become a second, independently valid grant.
    // Check again after slow I/O, before disclosing a response or the next
    // page of a progressive transfer. This check does not extend idle time.
    const fingerprint = (v: VideoMetadata) => JSON.stringify(v, (_, value) =>
      typeof value === 'bigint' ? value.toString() : value)
    const stillAuthorized = async (assetKey?: string, hlsHd?: boolean) => {
      const again = await verifyVideoAccessToken(token, request, sessionId, undefined, false, false)
      if (!again || JSON.stringify(again) !== JSON.stringify(verifiedToken)) return false
      const live = await getVideoMetadata(again.videoId, again.projectId)
      if (!live || fingerprint(live) !== fingerprint(video)) return false
      if (assetId && !await prisma.videoAsset.findFirst({
        where: {
          id: assetId, videoId: live.id, storagePath: assetKey, uploadCompletedAt: { not: null },
          ...visibleVideoAssets(isAdminRequest, again.permissions, live.id),
          ...(isInline ? { uploadedBy: 'client' } : {}),
        },
        select: { id: true },
      })) return false
      if (requestedQuality === 'thumbnail') return true
      const plan = await getTeamEntitlements(live.project.teamId)
      if (isDownload && !plan.canDownloadAssets) return false
      if ((requestedQuality === '1080p' || hlsHd) && !plan.canPlay1080p) return false
      return requestedQuality !== 'source' || (plan.canPlaySourceQuality && again.sourceQualityAllowed === true &&
        (isAdminRequest || live.approved) && await isSourceQualityPlaybackEnabled({ fresh: true }))
    }
    const denied = () => contentRefusal(403, shareMessages.accessDenied || 'Access denied')
    const restricted = (message: string) => isAdminRequest && !verifiedToken.shareId
      ? contentRefusal(403, message, undefined, PLAN_ENTITLEMENT_ERROR_CODE)
      : denied()

    // Enforce team plan entitlements on every playback & download request so a
    // downgraded team's previously minted tokens converge immediately.
    if (requestedQuality !== 'thumbnail') {
      const entitlements = await getTeamEntitlements(video.project.teamId)
      if (requestedQuality === 'hls') {
        if (!hlsPath || !isS3Mode()) return contentRefusal(415, 'HLS unavailable', undefined, 'HLS_NOT_READY')
        const hls = await readPlanHls({
          root: hlsPath, hd: entitlements.canPlay1080p,
          manifest: requestedManifestPath, part, object,
        }, token)
        if (!hls) return contentRefusal(403, '当前没有可用的合规预览', undefined, 'HLS_PREVIEW_UNAVAILABLE')
        if (!await stillAuthorized(undefined, entitlements.canPlay1080p)) return denied()
        const headers = {
          'X-Playback-Video': verifiedToken.videoId,
          'X-Playback-Quality': 'hls',
          'Cache-Control': 'private, no-store',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Retry-After, Content-Length, Content-Range, Accept-Ranges, X-Playback-Video, X-Playback-Quality, X-Playback-Segment-Ms',
          'X-Content-Type-Options': 'nosniff',
        }
        if ('manifest' in hls) {
          // The part URLs carry the content token, not a CDN signature.
          // Signal its fixed renewal deadline. The rolling idle TTL can
          // itself be 60s (the client's renewal lead time). Check it live
          // here and on every read, never reset or advertise it as a new lease.
          const ttl = await redis.pttl(tokenKey)
          const maximum = TOKEN_MAX_LIFETIME_SECONDS * 1000
          const remaining = verifiedToken.createdAt + maximum - Date.now()
          if (!Number.isSafeInteger(ttl) || ttl <= 0 || !Number.isSafeInteger(remaining) ||
              remaining <= 0 || remaining > maximum) return denied()
          return new NextResponse(request.method === 'HEAD' ? null : hls.manifest, {
            headers: { ...headers, 'Content-Type': 'application/vnd.apple.mpegurl',
              'X-Playback-Segment-Ms': String(remaining) },
          })
        }
        const size = hls.bytes.length
        const range = rangeHeader ? parseBoundedRangeHeader(rangeHeader, size, size) : null
        if (rangeHeader && !range) return contentEmpty(416, { 'Content-Range': 'bytes */' + size })
        const bytes = range ? hls.bytes.subarray(range.start, range.end + 1) : hls.bytes
        return new NextResponse(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
          status: range ? 206 : 200,
          headers: {
            ...headers, 'Content-Type': hls.mime, 'Accept-Ranges': 'bytes', 'Content-Length': String(bytes.length),
            ...(range ? { 'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + size } : {}),
          },
        })
      }
      if (isDownload && !entitlements.canDownloadAssets) {
        return restricted('下载功能为企业版功能，请联系客服开通企业版')
      }
      if (requestedQuality === 'source' && !entitlements.canPlaySourceQuality) {
        return restricted('原画质视频审阅为企业版功能，请联系客服开通企业版')
      }
      if (requestedQuality === '1080p' && !entitlements.canPlay1080p) {
        return restricted('1080P 高清视频审阅为企业版功能，免费版最高支持 720P 审阅')
      }
      if (requestedQuality === '1080p' && !isLocal1080AllowedForDimensions(video.width, video.height)) {
        return contentRefusal(403, '1080P rendition unavailable for this video resolution', undefined, 'QUALITY_UNAVAILABLE')
      }
      if (requestedQuality === '2160p') {
        if (!entitlements.canPlay1080p) {
          return restricted('1080P 高清视频审阅为企业版功能，免费版最高支持 720P 审阅')
        }
        return contentRefusal(410, '2160P tier has been retired; please reload playback', undefined, 'QUALITY_TIER_RETIRED')
      }
    }

    let filePath: string | null = null
    let filename: string | null = null
    let contentType = getVideoContentType(video.originalFileName || '')

    if (requestedQuality === 'source') {
      const trackSourceFailure = () => {
        void trackSourceQualityEvent({
          eventType: 'SOURCE_QUALITY_FAILURE',
          videoId: video.id,
          projectId: video.projectId,
        }).catch(() => {})
      }
      // Source-quality is playback only. It must never become a download or
      // bypass the platform switch that hides it from the review surfaces.
      if (isDownload) {
        trackSourceFailure()
        return contentRefusal(403, shareMessages.accessDenied || 'Access denied')
      }
      if (verifiedToken.sourceQualityAllowed !== true) {
        trackSourceFailure()
        return contentRefusal(403, 'Source quality unavailable', undefined, 'SOURCE_QUALITY_TOKEN_REQUIRED')
      }
      if (!(await isSourceQualityPlaybackEnabled({ fresh: true }))) {
        trackSourceFailure()
        return contentRefusal(403, 'Source quality unavailable', undefined, 'SOURCE_QUALITY_UNAVAILABLE')
      }
      // Project policy and approval
      // can change while a source token is alive. Read approval fresh so
      // an approval rollback takes effect on the next request.
      const liveSourcePolicy = await prisma.video.findUnique({
        where: { id: video.id },
        select: {
          approved: true,
        },
      })
      if (!liveSourcePolicy) {
        trackSourceFailure()
        return contentRefusal(404, shareMessages.accessDenied || 'Access denied')
      }
      if (!isAdminRequest && !liveSourcePolicy.approved) {
        trackSourceFailure()
        return contentRefusal(403, 'Source quality unavailable', undefined, 'SOURCE_QUALITY_APPROVAL_REQUIRED')
      }
      const sourcePath = resolveSourceQualityPath(video)
      if (!sourcePath) {
        trackSourceFailure()
        return contentRefusal(409, 'Source quality not ready', undefined, 'SOURCE_QUALITY_NOT_READY')
      }
      filePath = sourcePath
      contentType = video.sourceQualityPath ? 'video/mp4' : getVideoContentType(video.originalFileName || '')

      // Count one play per access token. Range requests are the normal way a
      // progressive source is delivered, so the generic trackVideoAccess path
      // deliberately skips them; this narrower counter still needs them.
      const playKey = `source_quality_play:${token}`
      const firstPlay = grant?.control || request.method === 'HEAD' ? null : await redis.set(playKey, '1', 'EX', 600, 'NX').catch(() => null)
      if (firstPlay === 'OK') {
        void trackSourceQualityEvent({
          eventType: 'SOURCE_QUALITY_PLAY',
          videoId: video.id,
          projectId: video.projectId,
          bytes: Number(video.sourceQualityBytes || video.originalFileSize || 0),
        }).catch(() => {})
      }
    } else if (assetId && (isDownload || isInline)) {
      const asset = await prisma.videoAsset.findFirst({
        where: { id: assetId, uploadCompletedAt: { not: null }, ...visibleVideoAssets(isAdminRequest, verifiedToken.permissions, video.id) }
      })

      if (!asset || asset.videoId !== video.id) {
        return contentRefusal(404, shareMessages.assetNotFound || 'Asset not found')
      }

      if (isInline) {
        // Inline preview is reserved for client comment attachments; project
        // assets still go through the download grant.
        if (asset.uploadedBy !== 'client') {
          return contentRefusal(403, shareMessages.accessDenied || 'Access denied')
        }
      } else {
        // Client-uploaded comment attachments keep their download affordance;
        // every other asset also needs the link's own download permission.
        if (!canDownloadMedia({
          isAdmin: isAdminRequest,
          permissions: verifiedToken.permissions,
        })) {
          return contentRefusal(403, shareMessages.assetDownloadsNotAllowed || 'Asset downloads not allowed')
        }
      }

      filePath = asset.storagePath
      filename = asset.originalFileName || asset.fileName
      // Rejected uploads store 'INVALID - <mime>', which is not a legal header value
      contentType = sanitizeContentType(asset.fileType)
    } else {
      if (isDownload && !canDownloadMedia({
        isAdmin: isAdminRequest,
        permissions: verifiedToken.permissions,
      })) {
        return contentRefusal(403, shareMessages.accessDenied || 'Access denied')
      }

      if (verifiedToken.quality === 'thumbnail') {
        const cover = await readVideoCover(video).catch(() => null)
        if (!await stillAuthorized()) return denied()
        if (!cover) return contentRefusal(404, shareMessages.accessDenied || 'Thumbnail unavailable')
        if (typeof cover !== 'string') {
          const size = cover.length
          const range = rangeHeader ? parseBoundedRangeHeader(rangeHeader, size, size) : null
          if (rangeHeader && !range) return contentEmpty(416, { 'Content-Range': 'bytes */' + size })
          const bytes = range ? cover.subarray(range.start, range.end + 1) : cover
          return new NextResponse(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
            status: range ? 206 : 200,
            headers: {
              'Content-Type': 'image/jpeg', 'Content-Length': String(bytes.length),
              'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
              'Accept-Ranges': 'bytes', 'X-Frame-Options': 'SAMEORIGIN',
              'Referrer-Policy': 'strict-origin-when-cross-origin',
              ...(range ? { 'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + size } : {}),
            },
          })
        }
        filePath = cover
      } else if (isDownload && isAdminRequest && originalPath) {
        // Admin downloads should always use the original file, even before approval
        filePath = originalPath
      } else if (isDownload && originalPath) {
        filePath = originalPath
      } else {
        // Playback is preview-only. Originals are retained exclusively for explicit downloads.
        if (requestedQuality !== '720p' && requestedQuality !== '1080p') {
          return contentRefusal(403, 'Invalid preview quality')
        }
        filePath = await resolvePlanPreview(video, requestedQuality, false)
        if (filePath && !isOnboardingTutorialPath(video.originalStoragePath) && !await previewMatches(filePath, requestedQuality)) {
          return contentRefusal(409, '预览文件未通过画质校验', undefined, 'PREVIEW_NOT_READY')
        }
        if (!filePath) {
          if (hlsPath && requestedQuality === '720p') {
            return contentRefusal(415, 'Only HLS playback is available for this video', undefined, 'PROGRESSIVE_RENDITION_UNAVAILABLE')
          }
          return contentRefusal(409, '预览尚未就绪，请稍后重试', { 'Retry-After': '10' }, 'PREVIEW_NOT_READY')
        }
        contentType = 'video/mp4'
      }
    }

    if (!filePath) {
      return contentRefusal(404, shareMessages.accessDenied || 'Access denied')
    }

    // An attachment may not silently span different objects, approval states
    // or renditions. The Redis pin is never an authorization credential.
    const pin = 'mp4:pin:' + grant?.id
    const strong = 'mp4:strong:' + grant?.id
    const bind = async (identity: string, immutable?: string, requireExisting = false) => {
      if (!player) return true
      const value = digest(JSON.stringify([video.id, video.projectId, requestedQuality, filePath, identity]))
      // Keep the original pin format for readers on the previous release.
      // The extra digest never grants access. It proves a HEAD replacement
      // returned the very same immutable object this attachment used before.
      const proof = immutable && digest(JSON.stringify([value, immutable]))
      if (requireExisting) {
        return !!proof && await redis.get(pin) === value && await redis.get(strong) === proof
      }
      const fresh = await redis.set(pin, value, 'EX', 14400, 'NX') === 'OK'
      if (!fresh && await redis.get(pin) !== value) return false
      if (proof && (fresh || identity.startsWith('verified:'))) {
        return await redis.set(strong, proof, 'EX', 14400, 'NX') === 'OK' || await redis.get(strong) === proof
      }
      return true
    }

    const inlineVideo = !isDownload && isInline && !!assetId && !isThumb &&
      (contentType.startsWith('video/') || /\.(mp4|m4v|mov|webm|ogv|mkv)$/i.test(filename || filePath))
    const viaCdn = cdn || (inlineVideo && mediaCdnEnabled())
    const paged = isS3Mode() && request.method === 'GET' && (viaCdn || !!player)

    // The token, approval and watermark policy select the input first.
    // A compatibility copy can only replace inline delivery of that input.
    if (!isDownload && !assetId && requestedQuality !== 'thumbnail') {
      const hasExplicitPreview = [video.preview2160Path, video.preview1080Path, video.preview720Path,
        video.cleanPreview2160Path, video.cleanPreview1080Path, video.cleanPreview720Path].includes(filePath)
      const preview = requestedQuality !== 'source'
      if (preview && ((video.project.watermarkEnabled && !video.approved &&
          [originalPath, video.cleanPreview720Path, video.cleanPreview1080Path, video.cleanPreview2160Path].includes(filePath)) ||
          (video.project.applyPreviewLut && !hasExplicitPreview && filePath === originalPath))) {
        return contentRefusal(415, 'Required preview unavailable', undefined, 'PROGRESSIVE_RENDITION_UNAVAILABLE')
      }
      if (grant) {
        if (!await stillAuthorized()) return denied()
        const control = await grant.accept(verifiedToken, filePath)
        if (control) {
          if (control.ok && cdn) control.headers.set('X-Playback-Delivery', 'cdn-v1')
          return control
        }
      }
      try {
        // The compatibility object can be an original-resolution tutorial.
        // A plan preview is already an independently verified derivative.
        const rendition = paged || requestedQuality !== 'source' ? null : await inlinePlayback(filePath, video)
        if (rendition) {
          if (!await bind('verified:' + rendition.revision)) return contentRefusal(409, 'Playback revision changed')
          const response = await verifiedPlayback(rendition.path, rendition, request, request.method === 'HEAD', 'private, no-store')
          if (!response) return contentRefusal(404, 'Missing playback copy', undefined, 'PLAYBACK_RENDITION_REQUIRED')
          if (!await stillAuthorized()) {
            await response.body?.cancel().catch(() => {})
            return denied()
          }
          response.headers.set('Access-Control-Allow-Origin', '*')
          if (grant?.receipt && response.ok) response.headers.append('Server-Timing', grant.receipt)
          return response
        }
      } catch (error) {
        if (error instanceof MediaDeliveryError) return contentRefusal(error.status, 'CDN unavailable', undefined, error.code)
        logError('[CONTENT] Inline playback verification failed', error)
        return contentRefusal(error instanceof PlaybackMismatch ? 409 : 503,
          'Playback verification failed', undefined, 'PLAYBACK_RENDITION_REQUIRED')
      }
    }

    // Inline comment-image thumbnails are resized on demand so a comment never
    // downloads a multi-megabyte original just to draw a small preview.
    if (isInline && isThumb && assetId) {
      if (!contentType.startsWith('image/')) {
        return contentRefusal(400, shareMessages.accessDenied || 'Access denied')
      }

      const stream = await downloadFile(filePath)
      const chunks: Buffer[] = []
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      const original = Buffer.concat(chunks)

      try {
        const thumbnail = await sharp(original)
          .rotate()
          .resize({ width: 480, withoutEnlargement: true })
          .webp({ quality: 72 })
          .toBuffer()
        if (!await stillAuthorized(filePath)) return denied()
        return new NextResponse(request.method === 'HEAD' ? null : new Uint8Array(thumbnail), {
          headers: {
            'Content-Type': 'image/webp',
            'Content-Length': thumbnail.length.toString(),
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      } catch (error) {
        logError('Comment attachment thumbnail generation failed:', error)
        return contentRefusal(415, 'Attachment thumbnail unavailable')
      }
    }

    if (isS3Mode()) {
      if (paged) {
        const source = requestedQuality === 'source'
        const response = await progressiveRange(request, {
          key: filePath, source, bind, cdn: viaCdn, planned,
          hasProof: async () => !!player && !!await redis.get(strong) && !!await redis.get(pin),
          resolve: source ? read => inlinePlayback(filePath, video, read) : undefined,
          type: inlineVideo ? getVideoContentType(filename || filePath) : contentType,
          authorized: () => stillAuthorized(filePath),
          record: ({ id, status, fault }, offset) => logMessage(fault === 'auth' ? '[PLAYBACK_RANGE_AUTH]' : '[PLAYBACK_RANGE_NETWORK]', {
            incidentId: id, videoId: video.id, projectId: video.projectId,
            requestedQuality, quality: 'unknown', protocol: 'progressive',
            stage: 'mp4-range', cause: fault === 'auth' ? 'auth' : 'network', rangeFault: fault,
            httpStatus: status || null, offset, recovered: false,
          }),
        })
        if (grant?.receipt && response.ok) response.headers.append('Server-Timing', grant.receipt)
        return response
      }
      const rawFilename = filename || (video.approved
        ? video.originalFileName
        : `${video.project.title}_${verifiedToken.quality}${(video.originalFileName || '.mp4').slice((video.originalFileName || '.mp4').lastIndexOf('.'))}`)
      const type = assetId ? contentType
        : requestedQuality === 'thumbnail' ? 'image/jpeg'
        : isDownload || filePath === originalPath ? getVideoContentType(video.originalFileName || '')
        : 'video/mp4'
      const response = await reviewObjectResponse(request, filePath, type, isDownload ? rawFilename : undefined)

      if (response.ok && !await stillAuthorized(filePath)) {
        await response.body?.cancel().catch(() => {})
        return denied()
      }
      if (isDownload && request.method === 'GET' && response.ok && !isRangeRequest && !isAdminRequest) {
        void trackVideoAccess({
          videoId: verifiedToken.videoId, projectId: verifiedToken.projectId, sessionId,
          tokenId: token, request, quality: verifiedToken.quality, bandwidth: 0,
          eventType: 'DOWNLOAD_COMPLETE',
          assetId: assetId || undefined,
        }).catch(() => {})
      }
      return response
    }

    if (!await stillAuthorized(filePath)) return denied()
    const fullPath = getFilePath(filePath)
    
    if (!existsSync(fullPath)) {
      return contentRefusal(404, shareMessages.accessDenied || 'Access denied')
    }

    const stat = statSync(fullPath)

    if (isDownload && verifiedToken.quality === 'thumbnail') {
      return contentRefusal(403, shareMessages.thumbnailsCannotBeDownloaded || 'Thumbnails cannot be downloaded directly')
    }

    const range = request.headers.get('range')

    const isThumbnail = verifiedToken.quality === 'thumbnail'
    const cacheControl = 'private, no-store'

    if (isDownload) {
      // Use asset filename if available, otherwise generate from video info
      const rawFilename = filename || (video.approved
        ? video.originalFileName
        : `${video.project.title}_${verifiedToken.quality}${(video.originalFileName || '.mp4').slice((video.originalFileName || '.mp4').lastIndexOf('.'))}`)

      if (!assetId) {
        contentType = isThumbnail ? 'image/jpeg' : getVideoContentType(video.originalFileName || '')
      }

      // Fire-and-forget — must NOT block the first response byte. The browser's
      // download dialog only appears after Content-Disposition headers are sent,
      // so any await here would visibly delay the "save as" prompt.
      const trackDownloadOnce = () => {
        if (request.method === 'GET' && !isAdminRequest) {
          void trackVideoAccess({
            videoId: verifiedToken.videoId,
            projectId: verifiedToken.projectId,
            sessionId,
            tokenId: token,
            request,
            quality: verifiedToken.quality,
            bandwidth: stat.size,
            eventType: 'DOWNLOAD_COMPLETE',
            assetId: assetId || undefined,
          }).catch(() => {})
        }
      }

      // If no Range header, stream entire file with 200 so downloads aren't truncated
      if (!range) {
        trackDownloadOnce()

        const readableStream = request.method === 'HEAD' ? null :
          createWebReadableStream(createReadStream(fullPath, { highWaterMark: STREAM_HIGH_WATER_MARK_BYTES }))

        return new NextResponse(readableStream, {
          headers: {
            'Content-Type': contentType,
            'Content-Length': stat.size.toString(),
            'Accept-Ranges': 'bytes',
            'Content-Disposition': contentDispositionAttachment(rawFilename),
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Referrer-Policy': 'strict-origin-when-cross-origin',
          },
        })
      }

      // For downloads, honor the client's range as given. Open-ended
      // (bytes=0-) means "stream the rest" — capping it forced download
      // managers into many sequential round-trips through Prisma and
      // crippled throughput.
      const parsedRange = parseDownloadRangeHeader(range || 'bytes=0-', stat.size)
      if (!parsedRange) {
        return contentEmpty(416, { 'Content-Range': `bytes */${stat.size}` })
      }
      const { start, end } = parsedRange
      const chunksize = (end - start) + 1

      if (start === 0) {
        trackDownloadOnce()
      }

      const readableStream = request.method === 'HEAD' ? null :
        createWebReadableStream(createReadStream(fullPath, { start, end, highWaterMark: STREAM_HIGH_WATER_MARK_BYTES }))

      return new NextResponse(readableStream, {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize.toString(),
          'Content-Type': contentType,
          'Content-Disposition': contentDispositionAttachment(rawFilename),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
        },
      })
    }

    if (range) {
      const parsedRange = parseBoundedRangeHeader(range, stat.size, STREAM_CHUNK_SIZE_BYTES)
      if (!parsedRange) {
        return contentEmpty(416, { 'Content-Range': `bytes */${stat.size}` })
      }
      const { start, end } = parsedRange
      const chunksize = (end - start) + 1

      const readableStream = request.method === 'HEAD' ? null :
        createWebReadableStream(createReadStream(fullPath, { start, end, highWaterMark: STREAM_HIGH_WATER_MARK_BYTES }))

      if (!assetId) {
        if (isThumbnail) {
          contentType = 'image/jpeg'
        } else if (filePath === originalPath) {
          contentType = getVideoContentType(video.originalFileName || '')
        } else {
          contentType = 'video/mp4' // transcoded previews are always mp4
        }
      }

      return new NextResponse(readableStream, {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize.toString(),
          'Content-Type': contentType,
          'Cache-Control': cacheControl,
          ...(grant?.receipt ? { 'Server-Timing': grant.receipt } : {}),
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'CF-Cache-Status': 'DYNAMIC',
        },
      })
    }

    const readableStream = request.method === 'HEAD' ? null :
      createWebReadableStream(createReadStream(fullPath, { highWaterMark: STREAM_HIGH_WATER_MARK_BYTES }))

    if (!assetId) {
      if (isThumbnail) {
        contentType = 'image/jpeg'
      } else if (filePath === originalPath) {
        contentType = getVideoContentType(video.originalFileName || '')
      } else {
        contentType = 'video/mp4' // transcoded previews are always mp4
      }
    }

    return new NextResponse(readableStream, {
      headers: {
        'Content-Type': contentType,
        'Content-Length': stat.size.toString(),
        'Accept-Ranges': 'bytes',
        'Cache-Control': cacheControl,
          ...(grant?.receipt ? { 'Server-Timing': grant.receipt } : {}),
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'CF-Cache-Status': 'DYNAMIC',
      },
    })
  } catch (error) {
    if (error instanceof MediaDeliveryError) return contentRefusal(error.status, 'CDN unavailable', undefined, error.code)
    // Stream errors are technical issues, not security events
    logError('[STREAM] Video streaming error:', error)

    const locale = await getConfiguredLocale().catch(() => 'en')
    const messages = await loadLocaleMessages(locale).catch(() => null)
    const shareMessages = messages?.share || {}
    return contentRefusal(500, shareMessages.failedToStreamVideo || 'Failed to stream video')
  }
}

// Same permissions, policy and storage choice as GET. The control branch
// always returns before storage I/O and never redirects.
export async function POST(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  return GET(request, context)
}
