import { mediaCdnEnabled, MediaDeliveryError, cdnMediaUrl } from '@/lib/media-cdn'
import { redirectVideo } from '@/lib/media-redirect'
import { assertPlaylistLine, playlistKey } from '@/lib/cdn-playlist'
import { progressiveGrant } from '@/lib/progressive-grant'
import { progressiveRange } from '@/lib/progressive-range'
import { digest } from '@/lib/playback-identity'
import { inlinePlayback } from '@/lib/inline-playback'
import { verifiedPlayback } from '@/lib/verified-playback'
import { PlaybackMismatch } from '@/lib/playback-block-stream'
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
import { s3GetPresignedDownloadUrl, s3GetPresignedStreamUrl, s3FileExists, s3DownloadFile } from '@/lib/s3-storage'
import { rateLimit } from '@/lib/rate-limit'
import { getClientIpAddress } from '@/lib/utils'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError, logMessage } from '@/lib/logging'
import { isSourceQualityPlaybackEnabled } from '@/lib/settings'
import { trackSourceQualityEvent } from '@/lib/source-quality-analytics'
import { previewMenuTiers, resolveSourceQualityPath } from '@/lib/video-playback'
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
const HLS_MANIFEST_CACHE_TTL_SECONDS = 300
// A VOD playlist is parsed once and hls.js keeps using its segment URLs while
// playback continues. Match the progressive stream lifetime so a review that
// lasts longer than 15 minutes does not turn valid later segments into 403s.
const HLS_SEGMENT_URL_TTL_SECONDS = 4 * 60 * 60
const HLS_MANIFEST_QUERY_PARAM = 'manifest'

// Coalesce only concurrent metadata reads. Approval can change between ranges.
type VideoMetadata = {
  id: string
  projectId: string
  originalFileName: string
  width: number | null
  height: number | null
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
  approved: boolean
  status: string
  project: {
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
      width: true,
      height: true,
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
      approved: true,
      status: true,
      project: { select: { title: true, allowAssetDownload: true, watermarkEnabled: true, applyPreviewLut: true } },
    },
  }).then((video) => video as VideoMetadata | null)

  videoMetadataInflight.set(cacheKey, lookup)
  try {
    return await lookup
  } finally {
    if (videoMetadataInflight.get(cacheKey) === lookup) videoMetadataInflight.delete(cacheKey)
  }
}

// A page can mount more than one player (or issue duplicate manifest loads
// while the first response is still in flight). Coalesce those requests in a
// process so COS and URL-signing work is done once per manifest cache miss.
type HlsDocument = { body: string; signedUntil?: number }
const hlsManifestInflight = new Map<string, Promise<HlsDocument | null>>()

const hlsManifestHeaders = {
  'Content-Type': 'application/vnd.apple.mpegurl',
  // The token-scoped server cache is consulted only after live authorization.
  // A fresh visit may not re-use a browser copy after session revocation.
  'Cache-Control': 'private, no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Retry-After, Content-Range, Content-Length, Accept-Ranges',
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

function normalizeHlsObjectKey(candidate: string): string | null {
  const segments: string[] = []
  for (const segment of candidate.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (segments.length === 0) return null
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.length > 0 ? segments.join('/') : null
}

/**
 * Resolve a URI from an HLS playlist against that playlist's object key.
 * Playlist files are trusted server output, but normalizing here keeps a
 * malformed or encoded `..` path from escaping the bucket namespace.
 */
function resolveHlsObjectKey(manifestPath: string, uri: string): string | null {
  const rawUri = uri.trim()
  if (!rawUri || /^https?:\/\//i.test(rawUri) || /^data:/i.test(rawUri) || rawUri.startsWith('//')) {
    return null
  }

  let decodedUri = rawUri
  try {
    decodedUri = decodeURIComponent(rawUri)
  } catch {
    // Keep the original path when a provider returns a malformed escape.
  }
  const pathOnly = decodedUri.split(/[?#]/, 1)[0]
  const basePath = manifestPath.slice(0, manifestPath.lastIndexOf('/') + 1)
  const candidate = pathOnly.startsWith('/')
    ? pathOnly.slice(1)
    : `${basePath}${pathOnly}`
  return normalizeHlsObjectKey(candidate)
}

function resolveHlsManifestPath(rootPath: string, requestedPath: string | null): string | null {
  if (!requestedPath) return rootPath

  let decodedPath = requestedPath
  try {
    decodedPath = decodeURIComponent(requestedPath)
  } catch {
    // URLSearchParams normally decodes this already; retain the raw value.
  }
  if (!decodedPath || decodedPath.includes('\0')) return null

  const rootDirectory = rootPath.slice(0, rootPath.lastIndexOf('/') + 1)
  const candidate = decodedPath === rootPath
    ? rootPath
    : decodedPath.startsWith(rootDirectory)
      ? normalizeHlsObjectKey(decodedPath)
    : resolveHlsObjectKey(rootPath, decodedPath)
  if (!candidate || !candidate.toLowerCase().endsWith('.m3u8')) return null
  if (candidate !== rootPath && !candidate.startsWith(rootDirectory)) return null
  return candidate
}

function isHlsObjectWithinRoot(rootPath: string, objectKey: string): boolean {
  const rootDirectory = rootPath.slice(0, rootPath.lastIndexOf('/') + 1)
  // HLS objects are normally stored alongside the root playlist. If a legacy
  // key has no directory component, only allow other objects at that same
  // bucket level rather than permitting a path traversal into a subdirectory.
  return rootDirectory ? objectKey.startsWith(rootDirectory) : !objectKey.includes('/')
}

async function buildHlsManifest(
  hlsPath: string,
  redis: ReturnType<typeof getRedis>,
  manifestCacheKey: string,
  accessToken: string,
  skipCache = false,
  cdnRoot?: string,
): Promise<HlsDocument | null> {
  if (!skipCache) {
    const cachedManifest = await redis.get(manifestCacheKey)
    if (cachedManifest) {
      if (!cdnRoot) return { body: cachedManifest }
      // Store the actual earliest signature expiry alongside its playlist.
      // Never grant another four hours merely because Redis served the text.
      try {
        const item = JSON.parse(cachedManifest) as HlsDocument
        if (typeof item.body === 'string' && item.body.startsWith('#EXTM3U') &&
            (item.signedUntil === undefined || (Number.isSafeInteger(item.signedUntil) &&
              item.signedUntil > Date.now() + 60000))) return item
      } catch { /* A stale or incomplete cache entry is a miss. */ }
    }
  }

  const existing = skipCache ? undefined : hlsManifestInflight.get(manifestCacheKey)
  if (existing) return existing

  const buildPromise = (async () => {
    // hlsPath is persisted as soon as MPS reports success, but COS can take a
    // short moment to expose the object. Preserve the existing 409 response for
    // that transient state while avoiding this HEAD request on cache hits.
    if (!(await s3FileExists(hlsPath))) return null

    const manifestStream = await s3DownloadFile(hlsPath)
    const chunks: Buffer[] = []
    for await (const chunk of manifestStream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }

    const manifest = Buffer.concat(chunks).toString('utf8')
    if (cdnRoot && !/^#EXTM3U(?:\r?\n|$)/.test(manifest)) {
      throw new MediaDeliveryError(409, 'HLS_INVALID_MANIFEST')
    }
    let signedUntil: number | undefined
    const signed = (unixSeconds: number) => {
      signedUntil = Math.min(signedUntil ?? Infinity, unixSeconds * 1000)
    }
    const signedUriPromises = new Map<string, Promise<string>>()

    const signUri = (uri: string): Promise<string> => {
      const objectKey = cdnRoot ? playlistKey(cdnRoot, hlsPath, uri) : resolveHlsObjectKey(hlsPath, uri)
      if (!objectKey || !isHlsObjectWithinRoot(cdnRoot || hlsPath, objectKey)) {
        if (cdnRoot) throw new MediaDeliveryError(409, 'HLS_MEDIA_REFERENCE_INVALID')
        return Promise.resolve(uri)
      }

      // A master playlist can reference a media playlist. Route that request
      // back through this authenticated endpoint so its own segment URIs are
      // rewritten as well; a direct COS URL would leave them relative/unsigned.
      if (objectKey.toLowerCase().endsWith('.m3u8')) {
        const nestedUrl = `/api/content/${encodeURIComponent(accessToken)}?${HLS_MANIFEST_QUERY_PARAM}=${encodeURIComponent(objectKey)}`
        return Promise.resolve(skipCache ? nestedUrl + '&_hls_retry=1' : nestedUrl)
      }

      const existingPromise = signedUriPromises.get(objectKey)
      if (existingPromise) return existingPromise

      const signedPromise = cdnRoot
        ? Promise.resolve(cdnMediaUrl(objectKey, HLS_SEGMENT_URL_TTL_SECONDS, skipCache, signed))
        : s3GetPresignedStreamUrl(
        objectKey,
        HLS_SEGMENT_URL_TTL_SECONDS,
        'video/mp2t',
        undefined,
        skipCache,
      )
      signedUriPromises.set(objectKey, signedPromise)
      return signedPromise
    }

    const rewriteUriAttributes = async (line: string): Promise<string> => {
      const uriPattern = /URI=(['"])(.*?)\1/gi
      const matches = Array.from(line.matchAll(uriPattern))
      if (matches.length === 0) return line

      const replacements = await Promise.all(matches.map((match) => signUri(match[2])))
      let rewrittenLine = line
      for (let index = matches.length - 1; index >= 0; index -= 1) {
        const match = matches[index]
        const replacement = replacements[index]
        const valueStart = match.index! + match[0].indexOf(match[2])
        rewrittenLine = `${rewrittenLine.slice(0, valueStart)}${replacement}${rewrittenLine.slice(valueStart + match[2].length)}`
      }
      return rewrittenLine
    }

    const rewritten = await Promise.all(manifest.split(/\r?\n/).map(async (line) => {
      const trimmed = line.trim()
      if (cdnRoot) assertPlaylistLine(trimmed)
      if (!trimmed || (!cdnRoot && /^https?:\/\//i.test(trimmed))) {
        return line
      }
      if (trimmed.startsWith('#')) return rewriteUriAttributes(line)
      return signUri(trimmed)
    }))
    const rewrittenManifest = rewritten.join('\n')

    // Cache is an optimization; a transient Redis write failure must not turn
    // an otherwise valid manifest into a playback error.
    const result: HlsDocument = { body: rewrittenManifest, signedUntil }
    await redis.setex(
      manifestCacheKey,
      HLS_MANIFEST_CACHE_TTL_SECONDS,
      cdnRoot ? JSON.stringify(result) : rewrittenManifest,
    ).catch(() => undefined)

    return result
  })()

  hlsManifestInflight.set(manifestCacheKey, buildPromise)
  try {
    return await buildPromise
  } finally {
    if (hlsManifestInflight.get(manifestCacheKey) === buildPromise) {
      hlsManifestInflight.delete(manifestCacheKey)
    }
  }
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
    const isHlsRetry = searchParams.has('_hls_retry')
    const player = searchParams.get('_mp4')
    if (player !== null && (!/^[a-f0-9]{32}$/.test(player) || isDownload || isThumb || assetId || isInline || requestedManifestPath)) {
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
    // A slow origin check can outlive a grant. Before handing out bearer
    // links, verify the same record again without extending its lifetime.
    const canIssueLinks = async () => {
      const current = await verifyVideoAccessToken(token, request, sessionId, undefined, false, false)
      return current !== null && JSON.stringify(current) === JSON.stringify(verifiedToken)
    }

    // Asset bytes require a token minted for that exact asset; a playback token
    // cannot be turned into an arbitrary asset read by adding `assetId`.
    if (assetId && verifiedToken.assetId !== assetId) {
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
        ['hls', '720p', '1080p', '2160p', 'source'].includes(requestedQuality)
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
    if (player && (!['720p', '1080p', '2160p', 'source'].includes(requestedQuality) || verifiedToken.assetId)) {
      return contentRefusal(403, 'Invalid playback permission')
    }
    const hlsPath = (video as any).hlsPath as string | null | undefined
    const cdn = !isDownload && !assetId && requestedQuality !== 'thumbnail' && mediaCdnEnabled()
    const planned = request.headers.get('X-Media-Plan') === '1'
    if (planned && (request.headers.get('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) {
      return contentRefusal(403, 'Media plan must be same-origin')
    }
    if (planned && (!player || !cdn || request.method !== 'GET' || searchParams.get('_edge') !== '1')) {
      return contentRefusal(409, 'Controlled CDN playback unavailable')
    }
    if (searchParams.has('_edge') && !planned && !grant?.control) {
      return contentRefusal(409, 'Media reader unavailable', undefined, 'MEDIA_READER_REQUIRED')
    }

    // HLS manifests are served through the authenticated token endpoint. Each
    // media URI is rewritten to a short-lived COS/CDN URL so segment requests
    // do not need a second application token.
    if (requestedQuality === 'hls' && hlsPath && isS3Mode()) {
      const manifestPath = resolveHlsManifestPath(hlsPath, requestedManifestPath)
      if (!manifestPath) {
        return contentRefusal(400, shareMessages.accessDenied || 'Access denied', undefined, 'HLS_MANIFEST_PATH_INVALID')
      }

      // Cache the rewritten manifest to avoid repeated S3 downloads and
      // presigning overhead during scrubbing/seeking, where the player may
      // re-request the manifest several times in quick succession.
      // Nested playlist URLs carry the caller's access token. Keep the cache
      // token-scoped so one viewer never receives another viewer's URL.
      // Segments signed by an old build or another bucket cannot satisfy this policy.
      const manifestCacheKey = cdn ? 'hls_manifest:edge-v2:' + digest(JSON.stringify([
        process.env.S3_ENDPOINT, process.env.S3_BUCKET, hlsPath, manifestPath, token,
      ])) : 'hls_manifest:' + manifestPath + ':' + token
      const rewrittenManifest = await buildHlsManifest(manifestPath, redis, manifestCacheKey, token, isHlsRetry, cdn ? hlsPath : undefined)
      if (!rewrittenManifest) {
        return contentRefusal(
          409,
          '视频正在处理，请稍后再试',
          { 'Retry-After': '10' },
          'HLS_NOT_READY',
        )
      }
      if (!await canIssueLinks()) return contentRefusal(403, shareMessages.accessDenied || 'Access denied')
      const response = new NextResponse(rewrittenManifest.body, { headers: hlsManifestHeaders })
      if (cdn && rewrittenManifest.signedUntil !== undefined) {
        const remaining = Math.max(0, rewrittenManifest.signedUntil - Date.now())
        response.headers.set('X-Playback-Segment-Ms', String(remaining))
      }
      response.headers.set('X-Playback-Video', verifiedToken.videoId)
      response.headers.set('X-Playback-Quality', 'hls')
      return response
    }

    if (requestedQuality === 'hls') {
      return contentRefusal(415, 'HLS unavailable', undefined, 'HLS_NOT_READY')
    }

    const getPreferredPreviewPath = (preferClean: boolean): string | null => {
      const clean2160 = (video as any).cleanPreview2160Path as string | null | undefined
      const clean1080 = video.cleanPreview1080Path
      const clean720 = video.cleanPreview720Path
      const wm2160 = (video as any).preview2160Path as string | null | undefined
      const wm1080 = video.preview1080Path
      const wm720 = video.preview720Path

      const pick = (...paths: Array<string | null | undefined>): string | null => {
        return paths.find((p): p is string => Boolean(p)) || null
      }

      if (requestedQuality === '2160p') {
        return preferClean
          ? pick(clean2160, wm2160, clean1080, wm1080, clean720, wm720)
          : pick(wm2160, wm1080, wm720)
      }

      if (requestedQuality === '1080p') {
        return preferClean
          ? pick(clean1080, wm1080, clean720, wm720, clean2160, wm2160)
          : pick(wm1080, wm720, wm2160)
      }

      return preferClean
        ? pick(clean720, wm720, clean1080, wm1080, clean2160, wm2160)
        : pick(wm720, wm1080, wm2160)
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
      const firstPlay = grant?.control ? null : await redis.set(playKey, '1', 'EX', 600, 'NX').catch(() => null)
      if (firstPlay === 'OK') {
        void trackSourceQualityEvent({
          eventType: 'SOURCE_QUALITY_PLAY',
          videoId: video.id,
          projectId: video.projectId,
          bytes: Number(video.sourceQualityBytes || video.originalFileSize || 0),
        }).catch(() => {})
      }
    } else if (assetId && (isDownload || isInline)) {
      const asset = await prisma.videoAsset.findUnique({
        where: { id: assetId }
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
          isClientUploadedAsset: asset.uploadedBy === 'client',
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
        filePath = video.thumbnailPath
      } else if (isDownload && isAdminRequest && originalPath) {
        // Admin downloads should always use the original file, even before approval
        filePath = originalPath
      } else if (isDownload && originalPath) {
        filePath = originalPath
      } else {
        // Playback is preview-only. Originals are retained exclusively for explicit downloads.
        // A manual choice is stricter than a project preference. Re-check at
        // open and on every range in case the menu snapshot has gone stale.
        if (player && searchParams.has('_exact') &&
            (requestedQuality === '720p' || requestedQuality === '1080p') &&
            !previewMenuTiers(video)[requestedQuality]) {
          return contentRefusal(415, 'Selected preview unavailable', undefined, 'PROGRESSIVE_RENDITION_UNAVAILABLE')
        }
        filePath = getPreferredPreviewPath(video.approved)
        if (!filePath) {
          // MPS videos have a playable HLS rendition but no local MP4 preview.
          // A progressive token for this video is not pointing at a transient
          // outage: the rendition does not exist. Answer 415 so the player can
          // show the unsupported/download guidance instead of retrying a 503.
          if (hlsPath && requestedQuality !== 'thumbnail') {
            return contentRefusal(
              415,
              'Only HLS playback is available for this video',
              undefined,
              'PROGRESSIVE_RENDITION_UNAVAILABLE',
            )
          }

          // Browser-compatible MP4 uploads can intentionally be READY without a
          // generated preview. In that case the original is the playback source.
          if (video.status === 'READY' && originalPath) {
            filePath = originalPath
          } else {
            return contentRefusal(
              409,
              '视频正在处理，请稍后再试',
              { 'Retry-After': '10' },
              'PREVIEW_NOT_READY',
            )
          }
        }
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
    // A real HEAD on an indexed copy keeps its existing whole-file check.
    // Only an authorized native GET opts into paged, receipt-checked reads.
    const paged = !!player && isS3Mode() && request.method === 'GET' && (!cdn || planned)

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
        const control = await grant.accept(verifiedToken, filePath)
        if (control) {
          if (control.ok && cdn) control.headers.set('X-Playback-Delivery', 'cdn-v1')
          return control
        }
      }
      try {
        const rendition = paged ? null : await inlinePlayback(filePath, video)
        if (rendition) {
          if (!await bind('verified:' + rendition.revision)) return contentRefusal(409, 'Playback revision changed')
          if (cdn && request.method !== 'HEAD') {
            return await redirectVideo(request, rendition.path, requestedQuality === 'source' ? 900 : 14400, rendition, canIssueLinks)
          }
          const response = await verifiedPlayback(rendition.path, rendition, request, request.method === 'HEAD', 'private, no-store')
          if (!response) return contentRefusal(404, 'Missing playback copy', undefined, 'PLAYBACK_RENDITION_REQUIRED')
          if (!isRangeRequest && !isAdminRequest && response.ok) {
            void trackVideoAccess({ videoId: video.id, projectId: video.projectId, sessionId, tokenId: token,
              request, quality: verifiedToken.quality, bandwidth: 0, eventType: 'PAGE_VISIT' }).catch(() => {})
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
        return new NextResponse(new Uint8Array(thumbnail), {
          headers: {
            'Content-Type': 'image/webp',
            'Content-Length': thumbnail.length.toString(),
            'Cache-Control': 'private, max-age=86400',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      } catch (error) {
        logError('Comment attachment thumbnail generation failed:', error)
        return new NextResponse(new Uint8Array(original), {
          headers: {
            'Content-Type': contentType,
            'Content-Length': original.length.toString(),
            'Cache-Control': 'private, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
          },
        })
      }
    }

    // ── S3 mode: redirect browser directly to MinIO ───────────────────────────
    if (isS3Mode()) {
      if (player && (!cdn || planned)) {
        const source = requestedQuality === 'source'
        const fingerprint = (v: VideoMetadata) => JSON.stringify(v, (_, value) =>
          typeof value === 'bigint' ? value.toString() : value)
        const response = await progressiveRange(request, {
          key: filePath, source, bind, cdn,
          hasProof: async () => !!await redis.get(strong) && !!await redis.get(pin),
          resolve: paged ? read => inlinePlayback(filePath, video, read) : undefined,
          type: !source || video.sourceQualityPath ? 'video/mp4' : getVideoContentType(video.originalFileName),
          authorized: async () => {
            const again = await verifyVideoAccessToken(token, request, sessionId, undefined, true)
            if (!again || JSON.stringify(again) !== JSON.stringify(verifiedToken)) return false
            const live = await getVideoMetadata(again.videoId, again.projectId)
            if (!live || fingerprint(live) !== fingerprint(video)) return false
            return !source || (again.sourceQualityAllowed === true && (isAdminRequest || live.approved) &&
              await isSourceQualityPlaybackEnabled())
          },
          record: ({ id, status, fault }, offset) => logMessage(fault === 'auth' ? '[PLAYBACK_RANGE_AUTH]' : '[PLAYBACK_RANGE_NETWORK]', {
            incidentId: id, videoId: video.id, projectId: video.projectId,
            requestedQuality, quality: 'unknown', protocol: 'progressive',
            stage: 'mp4-range', cause: fault === 'auth' ? 'auth' : 'network', rangeFault: fault,
            httpStatus: status || null, offset, recovered: false,
          }),
        })
        if (!isRangeRequest && !isAdminRequest && response.ok) {
          void trackVideoAccess({ videoId: video.id, projectId: video.projectId, sessionId, tokenId: token,
            request, quality: requestedQuality, bandwidth: 0, eventType: 'PAGE_VISIT' }).catch(() => {})
        }
        if (grant?.receipt && response.ok) response.headers.append('Server-Timing', grant.receipt)
        return response
      }
      // Old pages, direct inline links and timeline previews still use a
      // native redirect. Do not let an unmarked request become a COS proxy.
      const inlineVideo = !isDownload && isInline && assetId && !isThumb &&
        (contentType.startsWith('video/') || /\.(mp4|m4v|mov|webm|ogv|mkv)$/i.test(filename || filePath))
      if (cdn || (inlineVideo && mediaCdnEnabled())) {
        const response = await redirectVideo(request, filePath, requestedQuality === 'source' ? 900 :
          inlineVideo ? 3600 : 14400, undefined, canIssueLinks)
        if (!isRangeRequest && !isAdminRequest) {
          void trackVideoAccess({ videoId: video.id, projectId: video.projectId, sessionId, tokenId: token,
            request, quality: requestedQuality, bandwidth: 0, eventType: 'PAGE_VISIT', assetId: assetId || undefined }).catch(() => {})
        }
        return response
      }
      const fileExistsOnS3 = await s3FileExists(filePath)
      if (!fileExistsOnS3) {
        return contentRefusal(404, shareMessages.accessDenied || 'Access denied')
      }

      if (!await canIssueLinks()) return contentRefusal(403, shareMessages.accessDenied || 'Access denied')

      // Track non-range access fire-and-forget — must not delay the 302 redirect
      // back to the browser, otherwise the native download dialog stalls.
      if (!isRangeRequest && !isAdminRequest) {
        void trackVideoAccess({
          videoId: verifiedToken.videoId,
          projectId: verifiedToken.projectId,
          sessionId,
          tokenId: token,
          request,
          quality: verifiedToken.quality,
          bandwidth: 0,
          eventType: isDownload ? 'DOWNLOAD_COMPLETE' : 'PAGE_VISIT',
          assetId: assetId || undefined,
        }).catch(() => {})
      }

      if (isDownload) {
        const rawFilename = filename || (video.approved
          ? video.originalFileName
          : `${video.project.title}_${verifiedToken.quality}${(video.originalFileName || '.mp4').slice((video.originalFileName || '.mp4').lastIndexOf('.'))}`)
        const ct = assetId ? contentType : getVideoContentType(video.originalFileName || '')
        const presignedUrl = await s3GetPresignedDownloadUrl(filePath, 3600, rawFilename, ct)
        return NextResponse.redirect(presignedUrl, {
          status: 302,
          headers: { 'Cache-Control': 'no-store' },
        })
      } else if (isInline) {
        // Comment attachment preview: stream inline, no attachment disposition.
        const presignedUrl = await s3GetPresignedStreamUrl(filePath, 3600, contentType)
        return NextResponse.redirect(presignedUrl, {
          status: 302,
          headers: { 'Cache-Control': 'private, no-store' },
        })
      } else if (verifiedToken.quality === 'thumbnail') {
        const presignedUrl = await s3GetPresignedStreamUrl(filePath, 86400, 'image/jpeg')
        return NextResponse.redirect(presignedUrl, {
          status: 302,
          // Cache the image at the object endpoint, never its private redirect.
          headers: { 'Cache-Control': 'private, no-store' },
        })
      } else {
        // Streaming (video player): long-lived presigned URL so range requests hit S3 directly
        const ct = requestedQuality === 'source' && video.sourceQualityPath
          ? 'video/mp4'
          : getVideoContentType(video.originalFileName || '')
        const ttlSeconds = requestedQuality === 'source' ? 900 : 14400
        // A native element can keep the final CDN URL for subsequent Ranges.
        // Issue a full lease at each authorized redirect, even on first play.
        const cacheControl = 'private, no-store'
        const presignedUrl = await s3GetPresignedStreamUrl(filePath, ttlSeconds, ct, undefined, 'redirect')
        return NextResponse.redirect(presignedUrl, {
          status: 302,
          headers: { 'Cache-Control': cacheControl },
        })
      }
    }
    // ── End S3 mode ───────────────────────────────────────────────────────────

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
    const cacheControl = isThumbnail
      ? 'public, max-age=86400, immutable'
      : requestedQuality === 'source'
        ? 'private, max-age=60'
        : 'public, max-age=3600'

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
