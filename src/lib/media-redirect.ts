import { admitPlayback } from './playback-identity'
import { s3PlaybackSnapshot, s3ProgressiveHead } from './s3-storage'
import { checkCdnRevision, cdnMediaUrl, MediaDeliveryError, mediaRedirect } from './media-cdn'

type ApprovedCopy = { path: string; revision: string; size: number }
const verified = new Set<string>()
const active = new Map<string, Promise<void>>()

// Legacy clients cannot consume block proofs. Only an approved digest key
// may be redirected, after its actual bytes and immutable revision match.
// New controlled media use the browser's bounded block reader instead.
async function proveCopy(copy: ApprovedCopy, object: NonNullable<Awaited<ReturnType<typeof s3ProgressiveHead>>>) {
  if (copy.size !== object.size || !copy.path.endsWith('/' + copy.revision + '.mp4') ||
      !object.versionId) throw new MediaDeliveryError(409, 'MEDIA_CDN_REVISION_REQUIRED')
  const id = object.identity + ':' + copy.revision
  if (verified.has(id)) return
  const pending = active.get(id)
  if (pending) return pending
  if (active.size >= 4) throw new MediaDeliveryError()
  const read = (async () => {
    const snapshot = await s3PlaybackSnapshot(copy.path, undefined, 'either')
    if (!snapshot || snapshot.versionId !== object.versionId || snapshot.etag !== object.etag ||
        !await admitPlayback({ size: snapshot.size, open: signal => snapshot.open(signal, true) },
          { bytes: copy.size, sha256: copy.revision })) {
      throw new MediaDeliveryError(409, 'MEDIA_CDN_COPY_MISMATCH')
    }
    if (verified.size >= 256) verified.delete(verified.values().next().value!)
    verified.add(id)
  })()
  active.set(id, read)
  try { await read } finally { active.delete(id) }
}

export async function redirectVideo(request: Request, key: string, ttl: number, copy?: ApprovedCopy,
  authorized?: () => Promise<boolean>) {
  const object = await s3ProgressiveHead(key, request.signal)
  if (!object) throw new MediaDeliveryError(404, 'MEDIA_CDN_MISSING')
  if (copy) await proveCopy(copy, object)
  request.signal.throwIfAborted()
  const url = cdnMediaUrl(key, ttl)
  await checkCdnRevision(url, object, request.signal)
  if (authorized && !await authorized()) throw new MediaDeliveryError(403, 'MEDIA_CDN_DENIED')
  const response = mediaRedirect(url)
  response.headers.set('X-Playback-ETag', object.etag)
  return response
}
