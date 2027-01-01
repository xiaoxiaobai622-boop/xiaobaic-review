import * as fs from 'fs'
import { isProtectedStorageDeletion } from './storage-keys'
import { logMessage } from './logging'
import * as path from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import { mkdir } from 'fs/promises'
import { s3UploadFile, s3DownloadFile, s3DeleteFile, s3DeleteDirectory, s3PurgeObject, s3PurgeDirectory, s3MoveFile, s3CopyFile, s3ListKeys, s3GetPresignedOriginStreamUrl, s3FileExists, s3GetObjectSize, measureFailedS3Upload } from './s3-storage'

const STORAGE_ROOT = process.env.STORAGE_ROOT || '/app/uploads'

/**
 * Scratch directory for in-flight TUS uploads. It deliberately lives *inside*
 * STORAGE_ROOT: that path is the one volume both the app and the worker
 * container mount, so the worker's stale-chunk sweep can actually see the files
 * the app wrote. A `/tmp` path made that cleanup a silent no-op.
 */
export const TUS_TMP_DIR = path.join(STORAGE_ROOT, '.tus-tmp')

/** True when STORAGE_PROVIDER=s3 is set. */
export function isS3Mode(): boolean {
  return process.env.STORAGE_PROVIDER === 's3'
}

/**
 * Rename into `destPath`, falling back to copy + unlink when the source lives on
 * a different filesystem (`EXDEV`, e.g. a separate temp mount).
 */
async function renameAcrossDevices(sourcePath: string, destPath: string): Promise<void> {
  try {
    await fs.promises.rename(sourcePath, destPath)
  } catch (err: any) {
    if (err?.code !== 'EXDEV') throw err
    // Cross-device — copy then unlink
    await fs.promises.copyFile(sourcePath, destPath)
    await fs.promises.unlink(sourcePath).catch(() => {})
  }
}

/**
 * Guard against truncated uploads: a size mismatch deletes the half-written
 * file and reports the same corruption error from both write paths.
 */
async function verifyWrittenSize(fullPath: string, size: number): Promise<void> {
  const stats = await fs.promises.stat(fullPath)
  if (stats.size === size) return
  await fs.promises.unlink(fullPath).catch(() => {})
  throw new Error(
    `File size mismatch: expected ${size} bytes, got ${stats.size} bytes. ` +
    `Upload may have been corrupted.`
  )
}

/**
 * Resolve symlinks on the deepest existing ancestor of a path, then re-append
 * the not-yet-created segments. Paths for new uploads do not exist yet, so
 * realpathSync cannot be called on them directly.
 */
function resolveRealPath(target: string): string {
  let current = path.resolve(target)
  const pending: string[] = []

  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...pending.reverse())
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return path.resolve(target)
      pending.push(path.basename(current))
      current = parent
    }
  }
}

/**
 * Validate a relative storage path against STORAGE_ROOT.
 * Guards against null bytes, URL-encoded traversal, backslashes, .. sequences,
 * and symlinks that point outside the storage root.
 */
function validatePath(filePath: string): string {
  if (filePath.includes('\0')) throw new Error('Invalid file path - null byte detected')

  let decoded = filePath
  try {
    decoded = decodeURIComponent(decoded)
    decoded = decodeURIComponent(decoded) // double-decode catches %252e%252e etc.
  } catch {
    decoded = filePath
  }

  decoded = decoded.replace(/\\/g, '/')
  while (decoded.includes('..')) decoded = decoded.replace(/\.\./g, '')

  const fullPath = path.join(STORAGE_ROOT, path.normalize(decoded))
  const realPath = resolveRealPath(fullPath)
  const realRoot = resolveRealPath(STORAGE_ROOT)

  if (!realPath.startsWith(realRoot + path.sep) && realPath !== realRoot) {
    throw new Error('Invalid file path - path traversal detected')
  }

  return fullPath
}

export async function initStorage() {
  // S3 mode: bucket must exist; no local directory needed.
  if (isS3Mode()) return
  await mkdir(STORAGE_ROOT, { recursive: true })
}

export async function uploadFile(
  filePath: string,
  stream: Readable | Buffer,
  size: number,
  contentType: string = 'application/octet-stream'
): Promise<void> {
  if (isS3Mode()) {
    await s3UploadFile(filePath, stream, contentType, size)
    return
  }

  const fullPath = validatePath(filePath)
  const dir = path.dirname(fullPath)

  await mkdir(dir, { recursive: true })

  const inputStream = Buffer.isBuffer(stream) ? Readable.from(stream) : stream
  const writeStream = fs.createWriteStream(fullPath)
  await pipeline(inputStream, writeStream)

  await verifyWrittenSize(fullPath, size)
}

/**
 * Move a file from a temporary path into final storage.
 *
 * - In FS mode: tries `fs.rename` first (O(1) when on the same filesystem,
 *   typical Docker setup). On `EXDEV` (cross-filesystem mount, e.g. when
 *   STORAGE_ROOT is on a separate volume) falls back to streaming copy +
 *   unlink.
 * - In S3 mode: streams the temp file into the bucket, then deletes the temp.
 *
 * Used by the TUS upload finish handlers — replaces the previous pattern of
 * re-streaming the temp file through `uploadFile()` (which always pipelined
 * a full copy even when a rename would do).
 */
export async function moveFile(
  tempPath: string,
  finalPath: string,
  size: number,
  contentType: string = 'application/octet-stream'
): Promise<void> {
  if (isS3Mode()) {
    const stream = fs.createReadStream(tempPath)
    try {
      await s3UploadFile(finalPath, stream, contentType, size)
    } finally {
      await fs.promises.unlink(tempPath).catch(() => {})
    }
    return
  }

  const fullPath = validatePath(finalPath)
  await mkdir(path.dirname(fullPath), { recursive: true })

  await renameAcrossDevices(tempPath, fullPath)
  await verifyWrittenSize(fullPath, size)
}

/**
 * Move an already-stored file to a new final storage path.
 *
 * - FS mode: rename when possible, otherwise copy then unlink.
 * - S3 mode: copy the object to the destination, then delete the source.
 */
export async function moveStorageFile(
  sourcePath: string,
  finalPath: string
): Promise<void> {
  if (isProtectedStorageDeletion(sourcePath)) throw new Error('Protected storage objects cannot be moved.')
  if (isS3Mode()) {
    await s3MoveFile(sourcePath, finalPath)
    return
  }

  const sourceFull = validatePath(sourcePath)
  const destFull = validatePath(finalPath)
  await mkdir(path.dirname(destFull), { recursive: true })

  await renameAcrossDevices(sourceFull, destFull)
}

export async function downloadFile(filePath: string, range?: { start: number; end: number }): Promise<Readable> {
  if (isS3Mode()) {
    return s3DownloadFile(filePath, range)
  }
  const fullPath = validatePath(filePath)
  return fs.createReadStream(fullPath, range)
}

/**
 * Existence check that works in both storage modes. A path that fails local
 * validation reports "missing" instead of throwing; real storage errors from
 * S3 still propagate so callers can tell "gone" apart from "cannot tell".
 */
export async function fileExists(filePath: string): Promise<boolean> {
  if (isS3Mode()) {
    return s3FileExists(filePath)
  }
  try {
    return fs.existsSync(validatePath(filePath))
  } catch {
    return false
  }
}

/**
 * Byte size of a stored file through the same abstraction that wrote it, or
 * null when it isn't there. Callers that only checked `fs.stat(...).size`
 * could not see objects living in the bucket.
 */
export async function getStoredFileSize(filePath: string): Promise<number | null> {
  if (isS3Mode()) {
    return s3GetObjectSize(filePath)
  }
  try {
    const stat = fs.statSync(validatePath(filePath))
    return stat.isFile() ? stat.size : null
  } catch {
    return null
  }
}

// Keep the declaration if the storage provider cannot establish the size.
export async function measureFailedUpload(key: string, videoId: string): Promise<number | undefined> {
  if (isProtectedStorageDeletion(key)) return undefined
  if (isS3Mode()) return measureFailedS3Upload(key)
  const full = validatePath(key)
  const size = async () => {
    try {
      const stat = await fs.promises.stat(full)
      return stat.isFile() ? stat.size : undefined
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }
  const first = await size()
  if (first !== null) return first
  // A resumable transfer can exist before its final path has been created.
  const sessions = await fs.promises.readdir(TUS_TMP_DIR).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const name of sessions) {
    if (!name.endsWith('.info')) continue
    const info = JSON.parse(await fs.promises.readFile(path.join(TUS_TMP_DIR, name), 'utf8'))
    if (info.metadata?.videoId === videoId) return undefined
  }
  const second = await size()
  return second === null ? 0 : second
}

function skipProtectedDeletion(key: string): boolean {
  if (!isProtectedStorageDeletion(key)) return false
  logMessage('[STORAGE] Skipped deletion of protected storage')
  return true
}

export async function deleteFile(filePath: string): Promise<void> {
  if (skipProtectedDeletion(filePath)) return
  if (isS3Mode()) {
    await s3DeleteFile(filePath)
    return
  }
  const fullPath = validatePath(filePath)
  if (fs.existsSync(fullPath)) {
    await fs.promises.unlink(fullPath)
  }
}

export async function deleteDirectory(dirPath: string): Promise<void> {
  if (skipProtectedDeletion(dirPath)) return
  if (isS3Mode()) {
    await s3DeleteDirectory(dirPath)
    return
  }
  const fullPath = validatePath(dirPath)
  if (fs.existsSync(fullPath)) {
    await fs.promises.rm(fullPath, { recursive: true, force: true })
  }
}

/**
 * Copy without touching the source, in both storage modes. The staged team-id rename
 * needs old and new keys alive at the same moment: the database switches in one
 * transaction while the old prefix still serves reads.
 */
export async function copyStoredFile(sourcePath: string, destPath: string): Promise<void> {
  if (isS3Mode()) {
    await s3CopyFile(sourcePath, destPath)
    return
  }
  const from = validatePath(sourcePath)
  const to = validatePath(destPath)
  await mkdir(path.dirname(to), { recursive: true })
  await fs.promises.copyFile(from, to)
}

/** Every stored key under a prefix, in both storage modes. */
export async function listStoredKeys(prefix: string): Promise<string[]> {
  if (isS3Mode()) {
    return s3ListKeys(prefix)
  }
  const root = validatePath(prefix)
  if (!fs.existsSync(root)) return []
  const keys: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) keys.push(path.relative(STORAGE_ROOT, full).split(path.sep).join('/'))
    }
  }
  if (fs.statSync(root).isFile()) return [prefix]
  walk(root)
  return keys
}

/**
 * Delete that also removes stored versions. Use this only where the product already
 * promised permanence (recycle-bin purge); elsewhere the versioning window on the
 * media bucket is the undo path.
 */
export async function purgeFile(filePath: string): Promise<void> {
  if (skipProtectedDeletion(filePath)) return
  if (isS3Mode()) {
    await s3PurgeObject(filePath)
    return
  }
  await deleteFile(filePath)
}

export async function purgeDirectory(dirPath: string): Promise<void> {
  if (skipProtectedDeletion(dirPath)) return
  if (isS3Mode()) {
    await s3PurgeDirectory(dirPath)
    return
  }
  await deleteDirectory(dirPath)
}

export function getFilePath(filePath: string): string {
  return validatePath(filePath)
}

export async function getVideoProbeSource(filePath: string): Promise<string> {
  return isS3Mode()
    ? s3GetPresignedOriginStreamUrl(filePath)
    : getFilePath(filePath)
}

const VIDEO_MIME_MAP: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
}

export function getVideoContentType(filename: string): string {
  if (!filename) return 'video/mp4'
  const ext = filename.toLowerCase().slice(filename.lastIndexOf('.'))
  return VIDEO_MIME_MAP[ext] || 'video/mp4'
}

/** Convert a Node.js ReadStream to a Web ReadableStream for NextResponse.
 *
 * Manual implementation with proper backpressure:
 *   - Each Node `data` event is enqueued straight to the controller.
 *   - If the controller's queue is saturated (`desiredSize <= 0`), pause
 *     the underlying ReadStream so we don't buffer the whole file in RAM.
 *   - When the consumer pulls, resume Node so it emits the next chunk.
 *
 * Prefer this over `Readable.toWeb()` here: that adapter returns a byte
 * (BYOB) stream which adds per-chunk overhead in the Next.js response
 * pipeline and was measurably slower behind a Cloudflare tunnel.
 */
export function createWebReadableStream(fileStream: Readable): ReadableStream {
  let closed = false
  return new ReadableStream({
    start(controller) {
      fileStream.on('data', (chunk) => {
        if (closed) return
        controller.enqueue(chunk)
        // Backpressure: pause Node when the Web stream's queue is full.
        if (controller.desiredSize !== null && controller.desiredSize <= 0) {
          fileStream.pause()
        }
      })
      fileStream.on('end', () => {
        if (closed) return
        closed = true
        try { controller.close() } catch { /* already closed */ }
      })
      fileStream.on('error', (err) => {
        if (closed) return
        closed = true
        try { controller.error(err) } catch { /* already errored */ }
      })
    },
    pull() {
      // Consumer is ready for more — resume Node's reader.
      fileStream.resume()
    },
    cancel() {
      closed = true
      fileStream.destroy()
    },
  })
}
