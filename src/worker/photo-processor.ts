import { Job } from 'bullmq'
import sharp from 'sharp'
import { INCLUDE_DELETED, prisma } from '../lib/db'
import { lockPhotoProject } from '../lib/photo-mutations'
import { downloadFile, getStoredFileSize, uploadFile } from '../lib/storage'
import { ALLOWED_PHOTO_TYPES, markInvalidFileType } from '../lib/file-validation'
import { PhotoProcessingJob } from '../lib/queue'
import fs from 'fs'
import path from 'path'
import { pipeline } from 'stream/promises'
import { TEMP_DIR } from './cleanup'
import { logError, logMessage } from '../lib/logging'
import { teamProjectStorageKey } from '../lib/storage-keys'

const THUMBNAIL_SIZE = 512 // longest edge in pixels
const THUMBNAIL_QUALITY = 75
const PREVIEW_SIZE = 2048 // longest edge — lightbox rendition, originals are download-only
const PREVIEW_QUALITY = 82

interface PhotoRenditions {
  thumbnail: Buffer
  preview: Buffer
}

/**
 * Decode both web renditions from the stored file.
 *
 * This is the only step that can tell a real image from a file that merely has
 * image magic bytes and parseable headers — `fileType` and `sharp.metadata()`
 * both pass a permanently undecodable PNG. A failure here is deterministic, so
 * the caller records it on the row instead of leaving it as "still processing".
 */
async function decodeRenditions(sourcePath: string): Promise<PhotoRenditions> {
  const image = sharp(sourcePath)

  // Animated GIFs keep their first frame; .rotate() applies EXIF orientation
  const thumbnail = await image
    .rotate()
    .resize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: THUMBNAIL_QUALITY })
    .toBuffer()

  const preview = await image
    .rotate()
    .resize(PREVIEW_SIZE, PREVIEW_SIZE, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: PREVIEW_QUALITY })
    .toBuffer()

  return { thumbnail, preview }
}

/**
 * Process uploaded photo - validate magic bytes, extract dimensions,
 * generate webp thumbnail. Called after upload completes.
 */
export async function processPhoto(job: Job<PhotoProcessingJob>) {
  const { photoId, storagePath } = job.data

  logMessage(`[WORKER] Processing photo ${photoId}`)

  let tempFilePath: string | undefined

  try {
    const photo = await prisma.photo.findUnique({
      where: { id: photoId, deletedAt: INCLUDE_DELETED },
      select: { id: true, projectId: true, albumId: true, storagePath: true, thumbnailPath: true, previewPath: true, status: true },
    })

    if (!photo || photo.status === 'ROLLED_BACK') return
    if (job.data.measureOnly && photo.thumbnailPath && photo.previewPath) {
      const [thumbnailSize, previewSize] = await Promise.all([
        getStoredFileSize(photo.thumbnailPath),
        getStoredFileSize(photo.previewPath),
      ])
      if (thumbnailSize && previewSize) {
        await prisma.photo.update({ where: { id: photo.id }, data: { thumbnailSize: BigInt(thumbnailSize), previewSize: BigInt(previewSize) } })
        return
      }
    }

    tempFilePath = path.join(TEMP_DIR, `${photoId}-photo`)
    const downloadStream = await downloadFile(storagePath)
    await pipeline(downloadStream, fs.createWriteStream(tempFilePath))

    const stats = fs.statSync(tempFilePath)
    if (stats.size === 0) {
      throw new Error('Downloaded file is empty')
    }

    // Validate magic bytes - photos must be a real image of an allowed type
    const { fileTypeFromFile } = await import('file-type')
    const fileType = await fileTypeFromFile(tempFilePath)

    if (!fileType || !ALLOWED_PHOTO_TYPES.mimeTypes.includes(fileType.mime)) {
      const detected = fileType?.mime || 'unknown'
      await prisma.photo.update({
        where: { id: photoId },
        data: { fileType: markInvalidFileType(detected), status: 'ERROR', processingError: detected },
      })
      throw new Error(`File content is not an allowed photo type. Detected: ${detected}`)
    }

    // Dimensions come from headers; renditions come from a real decode. Decoding
    // up front keeps an undecodable file from leaving half-written objects.
    const metadata = await sharp(tempFilePath).metadata()

    let renditions: PhotoRenditions
    try {
      renditions = await decodeRenditions(tempFilePath)
    } catch (error) {
      await prisma.photo.update({
        where: { id: photoId },
        data: { fileType: markInvalidFileType(fileType.mime), status: 'ERROR', processingError: 'Cannot decode image' },
      })
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`Photo content cannot be decoded. Detected: ${fileType.mime}. ${detail}`, { cause: error })
    }

    await prisma.$transaction(async tx => {
      await lockPhotoProject(tx, photo.projectId)
      const latest = await tx.photo.findUnique({ where: { id: photoId, deletedAt: INCLUDE_DELETED }, select: { status: true } })
      if (!latest || latest.status === 'ROLLED_BACK') return
      const project = await tx.project.findUniqueOrThrow({ where: { id: photo.projectId }, select: { teamId: true } })
      const albumStorageSegment = photo.storagePath.split('/').at(-2) ?? photo.albumId ?? '_root'
      const thumbnailPath = photo.thumbnailPath ?? teamProjectStorageKey(project.teamId, photo.projectId, 'photos', albumStorageSegment, 'thumbs', `${photoId}.webp`)
      const previewPath = photo.previewPath ?? teamProjectStorageKey(project.teamId, photo.projectId, 'photos', albumStorageSegment, 'previews', `${photoId}.webp`)
      await uploadFile(thumbnailPath, renditions.thumbnail, renditions.thumbnail.length, 'image/webp')
      await uploadFile(previewPath, renditions.preview, renditions.preview.length, 'image/webp')

      const orientationSwaps = (metadata.orientation || 1) >= 5
      await tx.photo.update({
        where: { id: photoId },
        data: {
          fileType: fileType.mime,
          status: 'READY',
          processingError: null,
          uploadProgress: 100,
          thumbnailSize: BigInt(renditions.thumbnail.length),
          previewSize: BigInt(renditions.preview.length),
          thumbnailPath,
          previewPath,
          width: (orientationSwaps ? metadata.height : metadata.width) ?? null,
          height: (orientationSwaps ? metadata.width : metadata.height) ?? null,
        },
      })
    }, { timeout: 60_000 })

    logMessage(`[WORKER] Photo ${photoId} processed successfully (${fileType.mime}, ${metadata.width}x${metadata.height})`)
  } catch (error) {
    logError(`[WORKER ERROR] Photo processing failed for ${photoId}`, error)
    if (!job.data.measureOnly && job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
      await prisma.photo.updateMany({ where: { id: photoId, status: 'PROCESSING' }, data: {
        status: 'ERROR', processingError: 'Photo processing did not finish',
      } }).catch(() => {})
    }
    throw error
  } finally {
    if (tempFilePath && fs.existsSync(tempFilePath)) {
      try {
        fs.unlinkSync(tempFilePath)
      } catch (cleanupError) {
        logError('[WORKER ERROR] Failed to cleanup temp file', cleanupError)
      }
    }
  }
}
