import { readVideoCover } from '@/lib/video-cover'
import { inlinePlayback } from '@/lib/inline-playback'
import { verifiedPlayback } from '@/lib/verified-playback'
import { PlaybackMismatch } from '@/lib/playback-block-stream'
import { resolvePlanPreview } from '@/lib/resolve-plan-preview'
import { readPlanHls } from '@/lib/plan-hls'
import { previewMatches } from '@/lib/plan-media-probe'
import { visibleVideoAssets } from '@/lib/comment-asset-policy'
import { NextRequest, NextResponse } from 'next/server'
import { verifyVideoAccessToken, detectHotlinking, trackVideoAccess, logSecurityEvent, getSecuritySettings } from '@/lib/video-access'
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
import { logError } from '@/lib/logging'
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

const videoMetadataInflight = new Map<string, Promise<VideoMetadata | null>>()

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
  const cacheKey = `${projectId}:${videoId}`
  const existing = videoMetadataInflight.get(cacheKey)
  if (existing) return existing

  const lookup = prisma.video.findFirst({
    where: {
      id: videoId,
      projectId,
      project: LIVE_PROJECT,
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

  videoMetadataInflight.set(cacheKey, lookup)
  try {
    return await lookup
  } finally {
    if (videoMetadataInflight.get(cacheKey) === lookup) videoMetadataInflight.delete(cacheKey)
  }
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

    const { token } = await params
    const { searchParams } = request.nextUrl
    const isDownload = searchParams.get('download') === 'true'
    const isInline = searchParams.get('inline') === 'true'
    const isThumb = searchParams.get('thumb') === 'true'
    const assetId = searchParams.get('assetId')
    const requestedManifestPath = searchParams.get(HLS_MANIFEST_QUERY_PARAM)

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
  return contentRefusal(403, shareMessages.accessDenied || 'Access denied')
    }

    const preliminaryTokenData = JSON.parse(rawTokenData)

    const sessionId = preliminaryTokenData.sessionId

    if (!sessionId) {
  return contentRefusal(401, shareMessages.accessDenied || 'Access denied')
    }

    const verifiedToken = await verifyVideoAccessToken(token, request, sessionId, rawTokenData)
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

    // Session-based content rate limiting.
    // Range requests (video scrubbing/seeking) are normal browser behaviour and are
    // already guarded by the IP rate limit, hotlink detection, and the per-video
    // frequency counter in detectHotlinking (>3000 req / 5 min). Only count
    // non-range requests (initial video loads, downloads, thumbnails) against the
    // session budget so that scrubbing never triggers a 429.
    const rangeHeader = request.headers.get('range')
    const isRangeRequest = !!rangeHeader

    if (!isRangeRequest) {
      const sessionCounterKey = `content-session-count:${sessionId}`
      const sessionCount = await redis.incr(sessionCounterKey)
      if (sessionCount === 1) {
        await redis.expire(sessionCounterKey, CONTENT_SESSION_WINDOW_SECONDS)
      }

      const sessionRateLimit = isAdminRequest
        ? securitySettings.sessionRateLimit
        : securitySettings.shareSessionRateLimit

      if (sessionCount > sessionRateLimit) {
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
          { 'Retry-After': String(CONTENT_SESSION_WINDOW_SECONDS) })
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
    const requestedQuality = verifiedToken.quality
    const hlsPath = (video as any).hlsPath as string | null | undefined

    // Enforce team plan entitlements on every playback & download request so a
    // downgraded team's previously minted tokens converge immediately.
    if (requestedQuality !== 'thumbnail') {
      const entitlements = await getTeamEntitlements(video.project.teamId)
      if (requestedQuality === 'hls') {
        if (!hlsPath || !isS3Mode()) return contentRefusal(415, 'HLS unavailable', undefined, 'HLS_NOT_READY')
        const hls = await readPlanHls({
          root: hlsPath, hd: entitlements.canPlay1080p,
          manifest: requestedManifestPath, part: searchParams.get('part'),
        }, token)
        if (!hls) return contentRefusal(403, '当前没有可用的合规预览', undefined, 'HLS_PREVIEW_UNAVAILABLE')
        const headers = {
          'Cache-Control': 'private, no-store',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
          'X-Content-Type-Options': 'nosniff',
        }
        if ('manifest' in hls) {
          return new NextResponse(hls.manifest, { headers: { ...headers, 'Content-Type': 'application/vnd.apple.mpegurl' } })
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
        return contentRefusal(403, '下载功能为企业版功能，请联系客服开通企业版', undefined, PLAN_ENTITLEMENT_ERROR_CODE)
      }
      if (requestedQuality === 'source' && !entitlements.canPlaySourceQuality) {
        return contentRefusal(403, '原画质视频审阅为企业版功能，请联系客服开通企业版', undefined, PLAN_ENTITLEMENT_ERROR_CODE)
      }
      if (requestedQuality === '1080p' && !entitlements.canPlay1080p) {
        return contentRefusal(403, '1080P 高清视频审阅为企业版功能，免费版最高支持 720P 审阅', undefined, PLAN_ENTITLEMENT_ERROR_CODE)
      }
      if (requestedQuality === '1080p' && !isLocal1080AllowedForDimensions(video.width, video.height)) {
        return contentRefusal(403, '1080P rendition unavailable for this video resolution', undefined, 'QUALITY_UNAVAILABLE')
      }
      if (requestedQuality === '2160p') {
        if (!entitlements.canPlay1080p) {
          return contentRefusal(403, '1080P 高清视频审阅为企业版功能，免费版最高支持 720P 审阅', undefined, PLAN_ENTITLEMENT_ERROR_CODE)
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
      if (!(await isSourceQualityPlaybackEnabled())) {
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
      const firstPlay = await redis.set(playKey, '1', 'EX', 600, 'NX').catch(() => null)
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
        if (!cover) return contentRefusal(404, shareMessages.accessDenied || 'Thumbnail unavailable')
        if (typeof cover !== 'string') {
          const size = cover.length
          const range = rangeHeader ? parseBoundedRangeHeader(rangeHeader, size, size) : null
          if (rangeHeader && !range) return contentEmpty(416, { 'Content-Range': 'bytes */' + size })
          const bytes = range ? cover.subarray(range.start, range.end + 1) : cover
          return new NextResponse(new Uint8Array(bytes), {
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
        if (filePath && !await previewMatches(filePath, requestedQuality)) {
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

    // The token, approval and watermark policy select the input first.
    // A compatibility copy can only replace inline delivery of that input.
    if (!isDownload && !assetId && requestedQuality === 'source') {
      try {
        const rendition = await inlinePlayback(filePath, video)
        if (rendition) {
          const response = await verifiedPlayback(rendition.path, rendition, request, request.method === 'HEAD', 'private, no-store')
          if (!response) return contentRefusal(404, 'Missing playback copy', undefined, 'PLAYBACK_RENDITION_REQUIRED')
          response.headers.set('Access-Control-Allow-Origin', '*')
          return response
        }
      } catch (error) {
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
        return new NextResponse(new Uint8Array(thumbnail), {
          headers: {
            'Content-Type': 'image/webp',
            'Content-Length': thumbnail.length.toString(),
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      } catch (error) {
        logError('Comment attachment thumbnail generation failed:', error)
        return new NextResponse(new Uint8Array(original), {
          headers: {
            'Content-Type': contentType,
            'Content-Length': original.length.toString(),
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      }
    }

    if (isS3Mode()) {
      const rawFilename = filename || (video.approved
        ? video.originalFileName
        : `${video.project.title}_${verifiedToken.quality}${(video.originalFileName || '.mp4').slice((video.originalFileName || '.mp4').lastIndexOf('.'))}`)
      const type = assetId ? contentType
        : requestedQuality === 'thumbnail' ? 'image/jpeg'
        : isDownload || filePath === originalPath ? getVideoContentType(video.originalFileName || '')
        : 'video/mp4'
      const response = await reviewObjectResponse(request, filePath, type, isDownload ? rawFilename : undefined)
      if (isDownload && response.ok && !isRangeRequest && !isAdminRequest) {
        void trackVideoAccess({
          videoId: verifiedToken.videoId, projectId: verifiedToken.projectId, sessionId,
          tokenId: token, request, quality: verifiedToken.quality, bandwidth: 0,
          eventType: 'DOWNLOAD_COMPLETE',
          assetId: assetId || undefined,
        }).catch(() => {})
      }
      return response
    }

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
        if (!isAdminRequest) {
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

        const fileStream = createReadStream(fullPath, { highWaterMark: STREAM_HIGH_WATER_MARK_BYTES })
        const readableStream = createWebReadableStream(fileStream)

        return new NextResponse(readableStream, {
          headers: {
            'Content-Type': contentType,
            'Content-Length': stat.size.toString(),
            'Accept-Ranges': 'bytes',
            'Content-Disposition': contentDispositionAttachment(rawFilename),
            'Cache-Control': 'private, no-cache',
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

      const fileStream = createReadStream(fullPath, { start, end, highWaterMark: STREAM_HIGH_WATER_MARK_BYTES })
      const readableStream = createWebReadableStream(fileStream)

      return new NextResponse(readableStream, {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize.toString(),
          'Content-Type': contentType,
          'Content-Disposition': contentDispositionAttachment(rawFilename),
          'Cache-Control': 'private, no-cache',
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

      const fileStream = createReadStream(fullPath, { start, end, highWaterMark: STREAM_HIGH_WATER_MARK_BYTES })
      const readableStream = createWebReadableStream(fileStream)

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
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'CF-Cache-Status': 'DYNAMIC',
        },
      })
    }

    const fileStream = createReadStream(fullPath, { highWaterMark: STREAM_HIGH_WATER_MARK_BYTES })
    const readableStream = createWebReadableStream(fileStream)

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
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'CF-Cache-Status': 'DYNAMIC',
      },
    })
  } catch (error) {
    // Stream errors are technical issues, not security events
    logError('[STREAM] Video streaming error:', error)

    const locale = await getConfiguredLocale().catch(() => 'en')
    const messages = await loadLocaleMessages(locale).catch(() => null)
    const shareMessages = messages?.share || {}
    return contentRefusal(500, shareMessages.failedToStreamVideo || 'Failed to stream video')
  }
}
