// Only the application chooses an object key. A COS signature cannot be
// transplanted to the CDN, and a CDN URL cannot pin an S3 VersionId.
import { signCdnPlayback, s3ProgressiveHead } from './s3-storage'
import { isS3Mode } from './storage'

export const mediaOrigin = 'https://media.vidx.cn'
export class MediaDeliveryError extends Error {
  constructor(readonly status = 503, readonly code = 'MEDIA_CDN_UNAVAILABLE') { super(code) }
}

export function mediaCdnEnabled() {
  const flag = process.env.MEDIA_CDN_ENABLED
  if (flag !== 'true') {
    if ((flag && flag !== 'false') || (process.env.NODE_ENV === 'production' && isS3Mode())) {
      throw new MediaDeliveryError(503, 'MEDIA_CDN_REQUIRED')
    }
    return false
  }
  if (!isS3Mode() || process.env.MEDIA_CDN_BASE_URL?.trim().replace(/\/$/, '') !== mediaOrigin ||
      !process.env.MEDIA_CDN_AUTH_KEY?.trim()) throw new MediaDeliveryError(503, 'MEDIA_CDN_CONFIGURATION')
  return true
}

export function cdnMediaUrl(
  key: string, ttl: number, fresh = true, signedUntil?: (unixSeconds: number) => void,
) {
  if (!mediaCdnEnabled() || !key || /[\\\u0000-\u001f\u007f]/.test(key) ||
      key.split('/').some(p => !p || p === '.' || p === '..') || /%(?:2e|2f|5c|25)/i.test(key)) {
    throw new MediaDeliveryError(409, 'MEDIA_CDN_INVALID_KEY')
  }
  const signed = signCdnPlayback(key, ttl, fresh, signedUntil)
  const url = new URL(signed)
  if (url.origin !== mediaOrigin || url.username || url.password || url.hash ||
      decodeURIComponent(url.pathname.slice(1)) !== key || !url.searchParams.has('auth_key')) {
    throw new MediaDeliveryError()
  }
  return signed
}

type Snapshot = NonNullable<Awaited<ReturnType<typeof s3ProgressiveHead>>>
const checked = new Map<string, number>()

// COS exposes the native revision to a server HEAD but not necessarily to
// browser CORS. Pair this with the browser's independent strong ETag, size,
// MIME and Content-Range checks. This never downloads a video response body.
export async function checkCdnRevision(url: string, object: Snapshot, signal: AbortSignal, fresh = false) {
  const target = new URL(url)
  if (target.origin !== mediaOrigin || target.username || target.password) throw new MediaDeliveryError()
  if (!fresh && object.versionId && (checked.get(object.identity) ?? 0) > Date.now()) return
  let response: Response
  try {
    response = await fetch(url, {
      method: 'HEAD', cache: 'no-store', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    })
  } catch { throw new MediaDeliveryError() }
  const headers = response.headers
  const cos = headers.get('x-cos-version-id')
  const aws = headers.get('x-amz-version-id')
  const version = cos || aws
  if (response.status !== 200) throw new MediaDeliveryError(response.status === 404 ? 404 : 503)
  if (headers.get('etag') !== object.etag || headers.get('content-length') !== String(object.size) ||
      (cos && aws && cos !== aws) || (version && version !== 'null' ? version : undefined) !== object.versionId ||
      headers.has('content-range') || !/^(?:video\/[\w.+-]+|(?:application|binary)\/octet-stream|application\/mp4)(?:;|$)/i.test(headers.get('content-type') || '')) {
    throw new MediaDeliveryError(409, 'MEDIA_CDN_OBJECT_CONFLICT')
  }
  if (object.versionId) {
    if (checked.size >= 512) checked.delete(checked.keys().next().value!)
    checked.set(object.identity, Date.now() + 30_000)
  }
}

export function mediaRedirect(url: string) {
  return new Response(null, { status: 302, headers: {
    Location: url, 'Cache-Control': 'private, no-store, no-transform',
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
  } })
}
