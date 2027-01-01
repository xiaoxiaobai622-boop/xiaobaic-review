import { isProtectedStorageDeletion } from './storage-keys'
import { rangeIdentity } from './playback-identity'
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  ListMultipartUploadsCommand,
  HeadObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  NotFound,
  type CompletedPart,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { createHash, randomBytes } from 'crypto'
import { Readable } from 'stream'
import { contentDispositionAttachment } from './download-names'

let _s3Client: S3Client | null = null
let _rangeHeadClient: S3Client | null = null

// Metadata reads sit on the user-facing request path, so they get a hard bound. Bulk
// uploads and downloads stay uncapped: a slow but healthy transfer must not be cut off.
// The bound is per send, not on the client — S3Client never forwards connectionTimeout
// to its HTTP handler, only a requestHandler of our own would carry it.
const S3_METADATA_TIMEOUT_MS = 10_000

function getS3Client(singleAttempt = false): S3Client {
  const existing = singleAttempt ? _rangeHeadClient : _s3Client
  if (existing) return existing

  const endpoint = process.env.S3_ENDPOINT?.trim()
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim()
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim()

  if (!endpoint) throw new Error('S3_ENDPOINT is not configured')
  if (!accessKeyId) throw new Error('S3_ACCESS_KEY_ID is not configured')
  if (!secretAccessKey) throw new Error('S3_SECRET_ACCESS_KEY is not configured')

  // Validate S3 endpoint is a proper HTTP(S) URL to prevent SSRF via misconfiguration
  try {
    const parsed = new URL(endpoint)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`S3_ENDPOINT must use http or https (got ${parsed.protocol})`)
    }
  } catch (e) {
    if (e instanceof TypeError) {
      throw new Error(`S3_ENDPOINT is not a valid URL: ${endpoint}`)
    }
    throw e
  }

  // forcePathStyle: true for MinIO/Ceph. Set S3_FORCE_PATH_STYLE=false for AWS virtual-hosted buckets.
  const forcePathStyle = process.env.S3_FORCE_PATH_STYLE !== 'false'

  const client = new S3Client({
    // The controlled MP4 path owns its retry budget. Isolate its metadata
    // reads without changing SDK behavior for uploads or downloads.
    ...(singleAttempt ? { maxAttempts: 1 } : {}),
    endpoint,
    region: process.env.S3_REGION?.trim() || 'us-east-1',
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle,
    // SDK >= 3.729.0 defaults to sending x-amz-checksum-* headers on all requests.
    // MinIO (and Cloudflare R2, DigitalOcean Spaces, Backblaze B2) return 400/501
    // for these headers. WHEN_REQUIRED disables that default for all request types.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  })

  if (singleAttempt) _rangeHeadClient = client
  else _s3Client = client
  return client
}

function getS3Bucket(): string {
  const bucket = process.env.S3_BUCKET
  if (!bucket) throw new Error('S3_BUCKET is not configured')
  return bucket
}

const cdnUrlCache = new Map<string, { url: string; expiresAt: number }>()
const CDN_URL_CACHE_MAX_ENTRIES = 2_048

// Content requests can check the same preview several times while a player is
// starting or seeking. A short process-local cache avoids a HEAD round trip on
// every request without making object availability a long-lived assumption.
const S3_FILE_EXISTS_CACHE_TTL_MS = 15_000
const S3_FILE_MISSING_CACHE_TTL_MS = 2_000
const S3_FILE_EXISTS_CACHE_MAX_ENTRIES = 2_048
type S3FileExistsCacheEntry = { value: boolean; expiresAt: number }
const s3FileExistsCache = new Map<string, S3FileExistsCacheEntry>()
const s3FileExistsInflight = new Map<string, Promise<boolean>>()
const s3FileExistsGenerations = new Map<string, number>()

function setS3FileExistsCache(key: string, value: boolean, ttlMs: number): void {
  // Map iteration order is insertion order, so remove the oldest entry when
  // the bounded cache is full. This keeps a long-lived server process from
  // retaining one entry for every historical object key.
  if (!s3FileExistsCache.has(key) && s3FileExistsCache.size >= S3_FILE_EXISTS_CACHE_MAX_ENTRIES) {
    const oldestKey = s3FileExistsCache.keys().next().value
    if (oldestKey !== undefined) s3FileExistsCache.delete(oldestKey)
  }
  s3FileExistsCache.set(key, { value, expiresAt: Date.now() + ttlMs })
}

function invalidateS3FileExistsCache(key: string): void {
  s3FileExistsCache.delete(key)
  if (s3FileExistsInflight.has(key)) {
    s3FileExistsGenerations.set(key, (s3FileExistsGenerations.get(key) ?? 0) + 1)
  } else {
    // No request can observe a generation change once there is no in-flight
    // check, so avoid retaining a generation entry for every written key.
    s3FileExistsGenerations.delete(key)
  }
}

function markS3FileExistsCache(key: string, value: boolean, ttlMs: number): void {
  invalidateS3FileExistsCache(key)
  setS3FileExistsCache(key, value, ttlMs)
}

function isS3NotFoundError(err: unknown): boolean {
  if (err instanceof NotFound) return true
  const e = err as { $metadata?: { httpStatusCode?: number } }
  return e?.$metadata?.httpStatusCode === 404
}

export function getCdnObjectUrl(key: string): string {
  const baseUrl = process.env.MEDIA_CDN_BASE_URL?.trim().replace(/\/$/, '')
  if (!baseUrl) {
    throw new Error('MEDIA_CDN_BASE_URL and MEDIA_CDN_AUTH_KEY are required when MEDIA_CDN_ENABLED=true')
  }
  return `${baseUrl}/${key.split('/').map(encodeURIComponent).join('/')}`
}

function getCdnStreamUrl(
  key: string, expirySeconds: number, refresh: boolean | 'redirect' = false,
  signedUntil?: (unixSeconds: number) => void,
): string | null {
  if (process.env.MEDIA_CDN_ENABLED !== 'true') return null

  const authKey = process.env.MEDIA_CDN_AUTH_KEY?.trim()
  const encodedPath = `/${key.split('/').map(encodeURIComponent).join('/')}`
  if (!authKey) {
    throw new Error('MEDIA_CDN_BASE_URL and MEDIA_CDN_AUTH_KEY are required when MEDIA_CDN_ENABLED=true')
  }

  const now = Math.floor(Date.now() / 1000)
  const cacheKey = `${encodedPath}:${expirySeconds}`
  const cached = cdnUrlCache.get(cacheKey)
  if (!refresh && cached && cached.expiresAt > now + 60) {
    signedUntil?.(cached.expiresAt)
    return cached.url
  }

  const timestamp = now + expirySeconds
  signedUntil?.(timestamp)
  const rand = refresh ? randomBytes(12).toString('hex') : '0'
  const uid = '0'
  const digest = createHash('md5')
    .update(`${encodedPath}-${timestamp}-${rand}-${uid}-${authKey}`)
    .digest('hex')

  const url = `${getCdnObjectUrl(key)}?auth_key=${timestamp}-${rand}-${uid}-${digest}`
  // Never share an inline video redirect with the segment/thumbnail cache.
  if (refresh === 'redirect') return url
  // Insertion order is eviction order, so a long-lived process stays capped instead of
  // retaining one signed URL for every object it has ever served.
  if (!cdnUrlCache.has(cacheKey) && cdnUrlCache.size >= CDN_URL_CACHE_MAX_ENTRIES) {
    const oldestKey = cdnUrlCache.keys().next().value
    if (oldestKey !== undefined) cdnUrlCache.delete(oldestKey)
  }
  cdnUrlCache.set(cacheKey, { url, expiresAt: timestamp })
  return url
}

function formatS3Error(operation: string, key: string, err: unknown): Error {
  const e = err as { $metadata?: { httpStatusCode?: number }; message?: string; name?: string }
  const status = e?.$metadata?.httpStatusCode
  const msg = e?.message ?? String(err)
  const name = e?.name ? `${e.name}: ` : ''
  return new Error(`[S3 ${operation}] key="${key}"${status ? ` HTTP ${status}` : ''} ${name}${msg}`)
}

/** Upload a buffer or stream — used by the worker for processed outputs.
 * For files >= 100MB (or unknown-size streams), uses parallel multipart
 * upload. Smaller buffers go via a single PUT. Streams of unknown size are
 * always multipart so we never have to buffer the whole file in RAM.
 */
const MULTIPART_THRESHOLD = 100 * 1024 * 1024
const PART_SIZE = 25 * 1024 * 1024
const THUMBNAIL_CACHE_CONTROL = 'public, max-age=86400, immutable'
const PUBLIC_IMAGE_CACHE_CONTROL = 'public, max-age=31536000, immutable'
const AVATAR_CACHE_CONTROL = 'public, max-age=300'
const VIDEO_CACHE_CONTROL = 'public, max-age=3600'
// COS rejects batch DeleteObjects (it demands a Content-MD5 the SDK never sends), so a purge deletes one object at a time.
const DELETE_DIRECTORY_CONCURRENCY = 8

function getMediaCacheControl(key: string): string | undefined {
  if (key.startsWith('announcements/') || key.startsWith('project-covers/')) {
    return PUBLIC_IMAGE_CACHE_CONTROL
  }
  if (key.startsWith('avatars/')) {
    return AVATAR_CACHE_CONTROL
  }
  if (key.includes('/thumbnail.') || key.includes('/thumbs/') || key.includes('/previews/')) {
    return THUMBNAIL_CACHE_CONTROL
  }
  if (key.includes('/preview-') && key.endsWith('.mp4')) {
    return VIDEO_CACHE_CONTROL
  }
  return undefined
}

async function putSingleObject(
  key: string,
  input: { Body: Readable | Buffer; ContentType: string; ContentLength?: number; CacheControl?: string }
): Promise<void> {
  try {
    await getS3Client().send(new PutObjectCommand({ Bucket: getS3Bucket(), Key: key, ...input }))
    markS3FileExistsCache(key, true, S3_FILE_EXISTS_CACHE_TTL_MS)
  } catch (err) {
    throw formatS3Error('PUT', key, err)
  }
}

export async function s3UploadFile(
  key: string,
  body: Readable | Buffer,
  contentType: string = 'application/octet-stream',
  size?: number
): Promise<void> {
  // A write supersedes both positive and negative HEAD results. Invalidate
  // before starting so an in-flight check cannot repopulate stale state.
  invalidateS3FileExistsCache(key)

  const cacheControl = getMediaCacheControl(key)

  if (Buffer.isBuffer(body)) {
    if (body.length >= MULTIPART_THRESHOLD) {
      return s3UploadFileMultipart(key, body, contentType)
    }
    await putSingleObject(key, {
      Body: body,
      ContentType: contentType,
      ...(cacheControl && { CacheControl: cacheControl }),
    })
    return
  }

  // Known size and below threshold → single PUT (SDK handles streaming the body)
  if (size !== undefined && size < MULTIPART_THRESHOLD) {
    await putSingleObject(key, {
      Body: body,
      ContentType: contentType,
      ContentLength: size,
      ...(cacheControl && { CacheControl: cacheControl }),
    })
    return
  }

  // Known-large or unknown-size stream → multipart, streaming chunk-by-chunk.
  // No upfront buffering; memory use stays bounded to ~PART_SIZE × concurrency.
  return s3UploadFileMultipart(key, body, contentType)
}

const SERVER_MULTIPART_CONCURRENCY = (() => {
  const v = Number(process.env.S3_SERVER_MULTIPART_CONCURRENCY)
  return Number.isFinite(v) && v >= 1 && v <= 16 ? Math.floor(v) : 4
})()

/** Upload a file using multipart upload. Internal helper for large files. */
async function s3UploadFileMultipart(
  key: string,
  body: Readable | Buffer,
  contentType: string,
  partSize: number = PART_SIZE // matches the part size the presign endpoint hands out
): Promise<void> {
  let uploadId: string | undefined
  const completedParts: CompletedPart[] = []

  async function uploadPart(partNumber: number, chunk: Buffer): Promise<void> {
    const res = await getS3Client().send(
      new UploadPartCommand({
        Bucket: getS3Bucket(),
        Key: key,
        UploadId: uploadId!,
        PartNumber: partNumber,
        Body: chunk,
      })
    )
    if (!res.ETag) throw new Error(`Missing ETag for part ${partNumber}`)
    completedParts.push({ ETag: res.ETag, PartNumber: partNumber })
  }

  try {
    uploadId = await s3InitiateMultipartUpload(key, contentType)

    if (Buffer.isBuffer(body)) {
      // Pre-known size — slice into part chunks and parallelise.
      const partCount = Math.ceil(body.length / partSize)
      const queue = Array.from({ length: partCount }, (_, i) => i + 1)

      const workers = Array.from(
        { length: Math.min(SERVER_MULTIPART_CONCURRENCY, partCount) },
        async () => {
          while (queue.length > 0) {
            const partNumber = queue.shift()!
            const offset = (partNumber - 1) * partSize
            const end = Math.min(offset + partSize, body.length)
            await uploadPart(partNumber, body.subarray(offset, end))
          }
        }
      )
      await Promise.all(workers)
    } else {
      // Stream input — read part-sized chunks sequentially, then dispatch
      // each to one of N concurrent upload slots so we don't hold more than
      // SERVER_MULTIPART_CONCURRENCY parts in RAM at a time.
      let partNumber = 1
      const inFlight = new Set<Promise<void>>()
      let pending: Buffer[] = []
      let pendingSize = 0

      const flushPart = async () => {
        const partBody = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingSize)
        pending = []
        pendingSize = 0
        const myPart = partNumber++
        // Throttle: if we already have N parts in flight, wait for one.
        while (inFlight.size >= SERVER_MULTIPART_CONCURRENCY) {
          await Promise.race(inFlight)
        }
        const promise = uploadPart(myPart, partBody).finally(() => inFlight.delete(promise))
        inFlight.add(promise)
      }

      for await (const chunk of body) {
        const buf: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        pending.push(buf)
        pendingSize += buf.length
        if (pendingSize >= partSize) {
          await flushPart()
        }
      }
      if (pendingSize > 0) {
        await flushPart()
      }
      await Promise.all(inFlight)
    }

    // CompleteMultipartUpload requires PartNumber-ordered parts.
    completedParts.sort((a, b) => (a.PartNumber ?? 0) - (b.PartNumber ?? 0))
    await s3CompleteMultipartUpload(key, uploadId, completedParts)
  } catch (err) {
    if (uploadId) {
      try { await s3AbortMultipartUpload(key, uploadId) } catch { /* swallow abort errors */ }
    }
    throw formatS3Error('PUT', key, err)
  }
}

/** Download an object as a readable stream — used by the worker. */
export async function s3DownloadFile(key: string, range?: { start: number; end: number }): Promise<Readable> {
  let res
  try {
    res = await getS3Client().send(new GetObjectCommand({ Bucket: getS3Bucket(), Key: key, Range: range ? `bytes=${range.start}-${range.end}` : undefined }))
  } catch (err) {
    throw formatS3Error('GET', key, err)
  }
  if (!res.Body) throw new Error(`S3 object body missing for key: ${key}`)
  return res.Body as Readable
}

/** Move an object within the bucket by copying then deleting the source. */
export async function s3MoveFile(sourceKey: string, destKey: string): Promise<void> {
  if (isProtectedStorageDeletion(sourceKey)) throw new Error('Protected storage objects cannot be moved.')
  const client = getS3Client()
  const bucket = getS3Bucket()
  const encodedSource = sourceKey.split('/').map(encodeURIComponent).join('/')

  invalidateS3FileExistsCache(sourceKey)
  invalidateS3FileExistsCache(destKey)

  try {
    await client.send(
      new CopyObjectCommand({
        Bucket: bucket,
        Key: destKey,
        CopySource: `${bucket}/${encodedSource}`,
      })
    )
    markS3FileExistsCache(destKey, true, S3_FILE_EXISTS_CACHE_TTL_MS)
  } catch (err) {
    throw formatS3Error('COPY', destKey, err)
  }

  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: sourceKey }))
    markS3FileExistsCache(sourceKey, false, S3_FILE_MISSING_CACHE_TTL_MS)
  } catch (err) {
    throw formatS3Error('DELETE', sourceKey, err)
  }
}

/** Delete a single object. */
export async function s3DeleteFile(key: string): Promise<void> {
  if (isProtectedStorageDeletion(key)) return
  invalidateS3FileExistsCache(key)
  try {
    await getS3Client().send(new DeleteObjectCommand({ Bucket: getS3Bucket(), Key: key }))
    markS3FileExistsCache(key, false, S3_FILE_MISSING_CACHE_TTL_MS)
  } catch (err) {
    throw formatS3Error('DELETE', key, err)
  }
}

/**
 * Copy within the bucket, leaving the source in place. A staged rename needs both
 * copies to exist at once: the database flips to the new key set in one transaction
 * while the old prefix is still being served.
 */
export async function s3CopyFile(sourceKey: string, destKey: string): Promise<void> {
  const client = getS3Client()
  const bucket = getS3Bucket()
  const encodedSource = sourceKey.split('/').map(encodeURIComponent).join('/')

  invalidateS3FileExistsCache(destKey)
  try {
    await client.send(
      new CopyObjectCommand({
        Bucket: bucket,
        Key: destKey,
        CopySource: `${bucket}/${encodedSource}`,
      }),
      { abortSignal: AbortSignal.timeout(S3_METADATA_TIMEOUT_MS) },
    )
    markS3FileExistsCache(destKey, true, S3_FILE_EXISTS_CACHE_TTL_MS)
  } catch (err) {
    throw formatS3Error('COPY', destKey, err)
  }
}

/** Every key under a prefix. Used by the staged rename, which must know the whole set before deleting any of it. */
export async function s3ListKeys(prefix: string): Promise<string[]> {
  const client = getS3Client()
  const bucket = getS3Bucket()
  const normalizedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`
  const keys: string[] = []
  let continuationToken: string | undefined

  do {
    const res = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: normalizedPrefix, ContinuationToken: continuationToken }),
      { abortSignal: AbortSignal.timeout(S3_METADATA_TIMEOUT_MS) },
    )
    for (const object of res.Contents ?? []) {
      if (typeof object.Key === 'string') keys.push(object.Key)
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined
  } while (continuationToken)

  return keys
}

/** Delete all objects under a key prefix (paginated). */
export async function s3DeleteDirectory(prefix: string): Promise<void> {
  if (isProtectedStorageDeletion(prefix)) return
  const client = getS3Client()
  const bucket = getS3Bucket()
  const normalizedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`
  let continuationToken: string | undefined

  do {
    const res = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: normalizedPrefix, ContinuationToken: continuationToken }),
      { abortSignal: AbortSignal.timeout(S3_METADATA_TIMEOUT_MS) },
    )
    const keys = (res.Contents ?? [])
      .map((object) => object.Key)
      .filter((key): key is string => typeof key === 'string')
    for (let index = 0; index < keys.length; index += DELETE_DIRECTORY_CONCURRENCY) {
      const batch = keys.slice(index, index + DELETE_DIRECTORY_CONCURRENCY)
      await Promise.all(batch.map((key) => s3DeleteFile(key)))
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined
  } while (continuationToken)
}

/**
 * Remove an object together with every stored version and delete marker.
 *
 * Versioning turns DeleteObject into a marker: the bytes stay reachable by version id,
 * which is what an undo window needs and exactly what a data-deletion request must not
 * leave behind. Anything that claims to delete permanently goes through here.
 */
export async function s3PurgeObject(key: string): Promise<void> {
  if (isProtectedStorageDeletion(key)) return
  invalidateS3FileExistsCache(key)
  await purgeObjectVersions((version) => version.Key === key, key)
  markS3FileExistsCache(key, false, S3_FILE_MISSING_CACHE_TTL_MS)
}

/** Purge every object (and every version of it) under a key prefix. */
export async function s3PurgeDirectory(prefix: string): Promise<void> {
  if (isProtectedStorageDeletion(prefix)) return
  const normalizedPrefix = prefix.endsWith('/') ? prefix : `${prefix}/`
  await purgeObjectVersions(() => true, normalizedPrefix)
}

async function purgeObjectVersions(accept: (entry: { Key?: string }) => boolean, prefix: string): Promise<void> {
  const client = getS3Client()
  const bucket = getS3Bucket()
  let keyMarker: string | undefined
  let versionIdMarker: string | undefined

  do {
    const res = await client.send(
      new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix, KeyMarker: keyMarker, VersionIdMarker: versionIdMarker }),
      { abortSignal: AbortSignal.timeout(S3_METADATA_TIMEOUT_MS) },
    )
    const targets = [...(res.Versions ?? []), ...(res.DeleteMarkers ?? [])]
      .filter((entry) => typeof entry.Key === 'string' && typeof entry.VersionId === 'string' && accept(entry))
      // VersionId goes back exactly as listed, including the literal string "null".
      // Objects written before the bucket's versioning was enabled carry that literal
      // id; omitting it turns the call into a plain DeleteObject, which under enabled
      // versioning only adds a marker — the bytes stay, keep billing, and disappear
      // from ListObjectsV2, so the delete looks like it worked. Measured on our media
      // bucket 2026-10-15: sending VersionId='null' removes that version, and the
      // earlier "plain key delete" left 6,683 objects (46.26GB) behind.
      .map((entry) => ({ Key: entry.Key as string, VersionId: entry.VersionId as string }))
    for (let index = 0; index < targets.length; index += DELETE_DIRECTORY_CONCURRENCY) {
      const batch = targets.slice(index, index + DELETE_DIRECTORY_CONCURRENCY)
      await Promise.all(
        batch.map((target) => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: target.Key, VersionId: target.VersionId }))),
      )
    }
    keyMarker = res.NextKeyMarker ?? undefined
    versionIdMarker = res.NextVersionIdMarker ?? undefined
    if (res.IsTruncated !== true) break
  } while (true)
}

// Only audited COS originals opt in. Read the native revision from the
// transport, never from user metadata. Reject conflicting provider IDs.
function withCosVersion<T extends HeadObjectCommand | GetObjectCommand>(command: T, enabled: boolean | 'either'): T {
  if (!enabled) return command
  // The SDK overloads add separately for each command. This middleware
  // uses only their common transport and version fields.
  const stack = command.middlewareStack as HeadObjectCommand['middlewareStack']
  stack.add(next => async args => {
    const result = await next(args)
    const { headers } = result.response as { headers: Record<string, string> }
    const native = headers['x-cos-version-id']
    if (enabled === 'either' && !native) return result
    const output = result.output as { VersionId?: string; Body?: Readable }
    if ((native && /[,\s]/.test(native)) || (output.VersionId && output.VersionId !== native)) {
      output.Body?.destroy()
      throw new Error('Conflicting COS revision headers')
    }
    output.VersionId = native
    return result
  }, { name: 'playbackCosRevision', step: 'deserialize', priority: 'high' })
  return command
}

/**
 * Metadata of a stored object, or null when it is not there. Deliberately
 * uncached: callers use it to verify a transfer they just finished.
 */
async function readObjectHead(key: string, checksum = false, cos: boolean | 'either' = false, signal?: AbortSignal) {
  const bucket = getS3Bucket()
  try {
    const res = await getS3Client(cos === 'either').send(
      withCosVersion(new HeadObjectCommand({
        Bucket: bucket, Key: key, ...(checksum ? { ChecksumMode: 'ENABLED' as const } : {}),
      }), cos),
      { abortSignal: signal ? AbortSignal.any([signal, AbortSignal.timeout(S3_METADATA_TIMEOUT_MS)])
        : AbortSignal.timeout(S3_METADATA_TIMEOUT_MS) },
    )
    return res
  } catch (err: unknown) {
    if (isS3NotFoundError(err)) return null
    const e = err as { $metadata?: { httpStatusCode?: number }; message?: string }
    const status = e?.$metadata?.httpStatusCode
    throw new Error(`S3 HeadObject failed for key "${key}"${status ? ` (HTTP ${status})` : ''}: ${e?.message ?? String(err)}`, { cause: err })
  }
}

export async function s3GetObjectSize(key: string): Promise<number | null> {
  return (await readObjectHead(key))?.ContentLength ?? null
}

// A failed upload may still have an object or an unfinished multipart session.
// Require independent, complete listings between two explicit missing responses.
export async function measureFailedS3Upload(key: string): Promise<number | undefined> {
  const client = getS3Client(true)
  const Bucket = getS3Bucket()
  const options = { abortSignal: AbortSignal.timeout(2500) }
  const head = async () => {
    try {
      const object = await client.send(new HeadObjectCommand({ Bucket, Key: key }), options)
      if (!Number.isSafeInteger(object.ContentLength) || object.ContentLength! < 0) throw new Error('Unknown size')
      return object.ContentLength
    } catch (error) {
      if (isS3NotFoundError(error)) return null
      throw error
    }
  }
  const first = await head()
  if (first !== null) return first
  const [objects, uploads] = await Promise.all([
    client.send(new ListObjectsV2Command({ Bucket, Prefix: key }), options),
    client.send(new ListMultipartUploadsCommand({ Bucket, Prefix: key }), options),
  ])
  if (objects.IsTruncated !== false || uploads.IsTruncated !== false || objects.Contents?.some(row => row.Key === key) ||
      uploads.Uploads?.some(row => row.Key === key)) return undefined
  return (await head()) ?? 0
}

// Explicit build-time enrollment only. Never trust x-amz-meta-*, an ETag,
// a multipart composite or a client-supplied digest as a full file hash.
export function playbackChecksumScope(key: string) {
  const endpoint = process.env.S3_ENDPOINT?.trim()
  if (!endpoint) throw new Error('Missing playback checksum endpoint')
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
    throw new Error('Trusted checksums require authenticated storage transport')
  }
  return createHash('sha256').update(JSON.stringify([
    'playback-sha256-v1', endpoint, process.env.S3_REGION?.trim() || 'us-east-1',
    process.env.S3_FORCE_PATH_STYLE !== 'false', getS3Bucket(), key,
  ])).digest('hex')
}

// The token checks pick the key. Never accept a version, validator, URL or
// bucket from the player. COS uses a different response header from S3.
export async function s3ProgressiveHead(key: string, signal?: AbortSignal) {
  const head = await readObjectHead(key, false, 'either', signal)
  if (!head) return null
  const size = head.ContentLength ?? 0
  const etag = head.ETag
  const versionId = head.VersionId && head.VersionId !== 'null' ? head.VersionId : undefined
  if (head.$metadata.httpStatusCode !== 200 || head.ContentRange || !Number.isSafeInteger(size) || size <= 0 ||
      !etag || !/^"[^"\s]+"$/.test(etag) || (versionId && /[,\s]/.test(versionId))) {
    throw new Error('Missing playback validator')
  }
  const identity = rangeIdentity(process.env.S3_ENDPOINT, getS3Bucket(), key, versionId, etag, size)
  return { size, etag, versionId, identity }
}

// Reuse the existence HEAD for playback admission. Read the same revision
// that supplied ContentLength. An ETag is a validator, never a file hash.
export async function s3PlaybackSnapshot(key: string, checksumScope?: string, cos: boolean | 'either' = false) {
  const checksum = Boolean(checksumScope && checksumScope === playbackChecksumScope(key))
  if (cos === true) playbackChecksumScope(key) // same secure transport requirement
  const head = await readObjectHead(key, checksum, cos)
  if (!head) return null
  const bucket = getS3Bucket()
  const version = head.VersionId && head.VersionId !== 'null' ? head.VersionId : undefined
  const tag = head.ETag && !head.ETag.startsWith('W/') ? head.ETag : undefined
  // A build-approved proof is scoped to the physical store, key and exact
  // immutable revision. An ETag by itself never establishes byte identity.
  let fullSha256: string | undefined
  if (checksum) {
    const value = head.ChecksumSHA256
    if (head.$metadata.httpStatusCode !== 200 || head.ContentRange || head.ChecksumType !== 'FULL_OBJECT' ||
        !value || !/^[A-Za-z0-9+/]{43}=$/.test(value) || Buffer.from(value, 'base64').toString('base64') !== value) {
      throw new Error('Missing trusted full playback SHA-256')
    }
    fullSha256 = Buffer.from(value, 'base64').toString('hex')
  }
  const scope = [process.env.S3_ENDPOINT?.trim(), process.env.S3_REGION?.trim() || 'us-east-1',
    process.env.S3_FORCE_PATH_STYLE !== 'false', bucket, key, version, tag, head.ContentLength]
  const identity = JSON.stringify(cos ? ['cos-version-v1', ...scope] : scope)
  const immutable = version && version.trim() && version.trim() !== 'null' && tag &&
    /^"[^"\s]+"$/.test(tag) ? createHash('sha256').update(identity).digest('hex') : undefined
  return {
    immutable,
    etag: tag,
    fullSha256,
    size: head.ContentLength ?? -1,
    versionId: version,
    openRange: async (signal: AbortSignal, range: { start: number; end: number }, strict = false) => {
      const response = await getS3Client().send(withCosVersion(new GetObjectCommand({
        Bucket: bucket, Key: key, VersionId: version, IfMatch: tag,
        Range: 'bytes=' + range.start + '-' + range.end,
      }), cos), { abortSignal: signal })
      if (!response.Body) throw new Error('Missing playback range body')
      if ((strict && (!immutable || response.VersionId !== version || response.ETag !== tag ||
          response.$metadata.httpStatusCode !== 206 || !response.ContentRange || response.ContentLength === undefined)) ||
          (response.ContentRange && response.ContentRange !==
            'bytes ' + range.start + '-' + range.end + '/' + head.ContentLength) ||
          (response.ContentLength !== undefined && response.ContentLength !== range.end - range.start + 1)) {
        const body = response.Body as Readable
        body.destroy()
        throw new Error('Invalid playback object range')
      }
      return response.Body as Readable
    },
    version: version || tag ? identity : undefined,
    open: async (signal: AbortSignal, strict = false) => {
      const response = await getS3Client().send(withCosVersion(new GetObjectCommand({
        Bucket: bucket, Key: key, VersionId: version, IfMatch: tag,
      }), cos), { abortSignal: signal })
      if (!response.Body) throw new Error('Missing playback object body')
      if (strict && (!immutable || response.VersionId !== version || response.ETag !== tag ||
          response.$metadata.httpStatusCode !== 200 || response.ContentLength !== head.ContentLength)) {
        const body = response.Body as Readable
        body.destroy()
        throw new Error('Playback revision mismatch')
      }
      return response.Body as Readable
    },
  }
}

/** Return true if the object exists; false on 404; rethrows on any other error. */
export async function s3FileExists(key: string): Promise<boolean> {
  // Validate the configured bucket even when a cached result is available,
  // preserving the original configuration-error behavior.
  const bucket = getS3Bucket()
  const now = Date.now()
  const cached = s3FileExistsCache.get(key)
  if (cached) {
    if (cached.expiresAt > now) return cached.value
    s3FileExistsCache.delete(key)
  }

  const existing = s3FileExistsInflight.get(key)
  if (existing) return existing

  const requestGeneration = s3FileExistsGenerations.get(key) ?? 0
  const checkPromise = (async () => {
    try {
      await getS3Client().send(
        new HeadObjectCommand({ Bucket: bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(S3_METADATA_TIMEOUT_MS) },
      )
      if ((s3FileExistsGenerations.get(key) ?? 0) === requestGeneration) {
        setS3FileExistsCache(key, true, S3_FILE_EXISTS_CACHE_TTL_MS)
      }
      return true
    } catch (err: unknown) {
      // HeadObject throws NotFound (not NoSuchKey) per AWS SDK v3 spec. Some
      // S3-compatible providers surface 404 through the response metadata.
      if (isS3NotFoundError(err)) {
        if ((s3FileExistsGenerations.get(key) ?? 0) === requestGeneration) {
          setS3FileExistsCache(key, false, S3_FILE_MISSING_CACHE_TTL_MS)
        }
        return false
      }
      const e = err as { $metadata?: { httpStatusCode?: number }; message?: string }
      const status = e?.$metadata?.httpStatusCode
      // Do not cache provider/network failures: the next request should be
      // able to recover immediately when the backend becomes available.
      throw new Error(`S3 HeadObject failed for key "${key}"${status ? ` (HTTP ${status})` : ''}: ${e?.message ?? String(err)}`, { cause: err })
    }
  })()

  s3FileExistsInflight.set(key, checkPromise)
  try {
    return await checkPromise
  } finally {
    if (s3FileExistsInflight.get(key) === checkPromise) {
      s3FileExistsInflight.delete(key)
      s3FileExistsGenerations.delete(key)
    }
  }
}

// ─── Multipart upload ────────────────────────────────────────────────────────

/** Start a multipart upload and return the UploadId. */
export async function s3InitiateMultipartUpload(
  key: string,
  contentType: string = 'application/octet-stream'
): Promise<string> {
  const cacheControl = getMediaCacheControl(key)
  const res = await getS3Client().send(
    new CreateMultipartUploadCommand({
      Bucket: getS3Bucket(),
      Key: key,
      ContentType: contentType,
      ...(cacheControl && { CacheControl: cacheControl }),
    })
  )
  if (!res.UploadId) throw new Error('Failed to initiate multipart upload')
  return res.UploadId
}

/** Return a presigned PUT URL for one part of a multipart upload. */
export async function s3GetPresignedPartUrl(
  key: string,
  uploadId: string,
  partNumber: number,
  expirySeconds: number = 3600
): Promise<string> {
  return getSignedUrl(
    getS3Client(),
    new UploadPartCommand({ Bucket: getS3Bucket(), Key: key, UploadId: uploadId, PartNumber: partNumber }),
    { expiresIn: expirySeconds }
  )
}

/** Assemble a completed multipart upload from its parts. */
export async function s3CompleteMultipartUpload(
  key: string,
  uploadId: string,
  parts: CompletedPart[]
): Promise<void> {
  invalidateS3FileExistsCache(key)
  await getS3Client().send(
    new CompleteMultipartUploadCommand({
      Bucket: getS3Bucket(),
      Key: key,
      UploadId: uploadId,
      MultipartUpload: { Parts: parts },
    })
  )
  markS3FileExistsCache(key, true, S3_FILE_EXISTS_CACHE_TTL_MS)
}

/** Abort an incomplete multipart upload to free storage. */
export async function s3AbortMultipartUpload(key: string, uploadId: string): Promise<void> {
  await getS3Client().send(
    new AbortMultipartUploadCommand({ Bucket: getS3Bucket(), Key: key, UploadId: uploadId })
  )
}

/** Abort all multipart uploads in the bucket that were initiated before cutoffDate. */
export async function s3AbortIncompleteMultipartUploadsOlderThan(cutoffDate: Date): Promise<number> {
  const client = getS3Client()
  const bucket = getS3Bucket()

  let abortedCount = 0
  let keyMarker: string | undefined
  let uploadIdMarker: string | undefined

  do {
    const listRes = await client.send(
      new ListMultipartUploadsCommand({
        Bucket: bucket,
        KeyMarker: keyMarker,
        UploadIdMarker: uploadIdMarker,
      })
    )

    const uploads = listRes.Uploads ?? []
    for (const upload of uploads) {
      if (!upload.Key || !upload.UploadId || !upload.Initiated) {
        continue
      }

      if (upload.Initiated.getTime() >= cutoffDate.getTime()) {
        continue
      }

      await client.send(
        new AbortMultipartUploadCommand({
          Bucket: bucket,
          Key: upload.Key,
          UploadId: upload.UploadId,
        })
      )
      abortedCount++
    }

    keyMarker = listRes.IsTruncated ? listRes.NextKeyMarker : undefined
    uploadIdMarker = listRes.IsTruncated ? listRes.NextUploadIdMarker : undefined
  } while (keyMarker)

  return abortedCount
}

// ─── Presigned GET URLs ───────────────────────────────────────────────────────

/**
 * Presigned download URL. Adds Content-Disposition when filename is provided —
 * pass the raw name, the helper writes both the ASCII fallback and the UTF-8 form.
 */
export async function s3GetPresignedDownloadUrl(
  key: string,
  expirySeconds: number = 3600,
  filename?: string,
  _contentType?: string
): Promise<string> {
  return getSignedUrl(
    getS3Client(),
    new GetObjectCommand({
      Bucket: getS3Bucket(),
      Key: key,
      ...(filename && {
        ResponseContentDisposition: contentDispositionAttachment(filename),
      }),
    }),
    { expiresIn: expirySeconds }
  )
}

// Playback-only entry. Unlike generic presigning this is never allowed to
// fall through to a bucket URL, even when called during a configuration error.
export function signCdnPlayback(
  key: string, ttl: number, fresh: boolean, signedUntil?: (unixSeconds: number) => void,
): string {
  const result = getCdnStreamUrl(key, ttl, fresh ? 'redirect' : false, signedUntil)
  if (!result) throw new Error('Missing CDN authorization')
  return result
}

/** Presigned streaming URL (no Content-Disposition — browser plays inline). */
export async function s3GetPresignedStreamUrl(
  key: string,
  expirySeconds: number = 14400,
  _contentType?: string,
  versionId?: string,
  refresh: boolean | 'redirect' = false,
): Promise<string> {
  // Key-only CDN URLs cannot pin a verified object version.
  const cdnUrl = versionId ? null : getCdnStreamUrl(key, expirySeconds, refresh)
  if (cdnUrl) return cdnUrl

  return getSignedUrl(
    getS3Client(),
    new GetObjectCommand({
      Bucket: getS3Bucket(),
      Key: key,
      ...(versionId ? { VersionId: versionId } : {}),
    }),
    { expiresIn: refresh === true ? Math.max(1, expirySeconds - 1) : expirySeconds }
  )
}

// For native MP4 only. Bind the origin signature to this exact interval
// and validator. Never put these URLs in redirects or telemetry.
export async function signProgressiveRange(
  key: string, ttl: number, versionId: string | undefined, etag: string,
  span: { start: number; end: number }, renewal: boolean,
): Promise<string> {
  if (!versionId) {
    const cdn = getCdnStreamUrl(key, ttl, 'redirect')
    if (cdn) return cdn
  }
  return getSignedUrl(getS3Client(), new GetObjectCommand({
    Bucket: getS3Bucket(), Key: key, VersionId: versionId, IfMatch: etag,
    Range: 'bytes=' + span.start + '-' + span.end,
  }), { expiresIn: renewal ? ttl - 1 : ttl, signableHeaders: new Set(['range', 'if-match']) })
}

/** Presigned origin URL for server-side probing. This deliberately bypasses CDN routing. */
export async function s3GetPresignedOriginStreamUrl(
  key: string,
  expirySeconds: number = 600
): Promise<string> {
  return getSignedUrl(
    getS3Client(),
    new GetObjectCommand({
      Bucket: getS3Bucket(),
      Key: key,
    }),
    { expiresIn: expirySeconds }
  )
}

// ─── Presigned PUT URLs ───────────────────────────────────────────────────────

/**
 * Presigned single-object PUT. Used by the outbound docs transcode worker, which
 * uploads one finished file directly instead of driving a multipart session.
 * ContentType is part of the signature, so the uploader must send exactly this
 * value. Large-file callers keep using the multipart helpers above.
 */
export async function s3GetPresignedPutUrl(
  key: string,
  contentType: string = 'application/octet-stream',
  expirySeconds: number = 3600
): Promise<string> {
  return getSignedUrl(
    getS3Client(),
    new PutObjectCommand({ Bucket: getS3Bucket(), Key: key, ContentType: contentType }),
    { expiresIn: expirySeconds }
  )
}

// Release tooling only. The storage policy must enforce atomic create-only
// writes. Never replace this with a HEAD followed by an unconditional PUT.
export async function createPlaybackObject(key: string, body: Readable, size: number) {
  if (!/\/playback\/[a-f0-9]{64}\.mp4$/.test(key)) throw new Error('Unexpected output key')
  playbackChecksumScope(key)
  await getS3Client().send(new PutObjectCommand({
    Bucket: getS3Bucket(), Key: key, Body: body, ContentLength: size,
    ContentType: 'video/mp4', IfNoneMatch: '*',
  }))
}
