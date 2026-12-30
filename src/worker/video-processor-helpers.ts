import { prisma } from '../lib/db'
import { downloadFile, uploadFile } from '../lib/storage'
import { transcodeVideo, transcodeSourceQuality, generateThumbnail, getVideoMetadata, VideoMetadata } from '../lib/ffmpeg'
import fs from 'fs'
import path from 'path'
import { pipeline } from 'stream/promises'
import { TEMP_DIR } from './cleanup'
import { logError, logMessage } from '../lib/logging'
import { emitVideoReadyInAppNotification, logInAppEmitResult } from '../lib/in-app-notifications/emit'
import { teamProjectStorageKey } from '../lib/storage-keys'

const DEBUG = process.env.DEBUG_WORKER === 'true'

export const RESOLUTION_PRESETS = {
  '720p': { horizontal: { width: 1280, height: 720 }, verticalWidth: 720 },
  '1080p': { horizontal: { width: 1920, height: 1080 }, verticalWidth: 1080 },
} as const

const THUMBNAIL_CONFIG = {
  percentage: 0.1,  // 10% into video
  min: 0.5,         // Minimum 0.5 seconds
  max: 10           // Maximum 10 seconds
} as const

const PROGRESS_WEIGHTS = {
  transcode: 0.8,   // Transcoding is 80% of total progress
  thumbnail: 0.2    // Thumbnail is remaining 20%
} as const

const VALID_VIDEO_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/x-msvideo',
  'video/webm',
  'video/x-matroska',
  'video/avi',
  'video/x-ms-wmv',
  'video/mpeg'
] as const

// Log-only number formatting: byte counts and elapsed milliseconds.
const toMB = (bytes: number) => bytes / 1024 / 1024
const formatMB = (bytes: number) => toMB(bytes).toFixed(2)
const formatSeconds = (ms: number) => (ms / 1000).toFixed(2)

// Types
export interface TempFiles {
  input?: string
  previews?: string[]
  sourceQuality?: string
  thumbnail?: string
}

export interface ProcessingSettings {
  resolution: string
  skipTranscoding: boolean
  applyLut: boolean
  watermarkEnabled: boolean
  sourceQualityEnabled: boolean
}

export interface VideoInfo {
  path: string
  metadata: VideoMetadata
  fileSize: number
}

export interface OutputDimensions {
  width: number
  height: number
}

export function debugLog(message: string, data?: any) {
  if (!DEBUG) return

  if (data !== undefined) {
    logMessage(`[WORKER DEBUG] ${message}`, data)
  } else {
    logMessage(`[WORKER DEBUG] ${message}`)
  }
}

/**
 * Download video from storage and validate content
 */
export async function downloadAndValidateVideo(
  videoId: string,
  storagePath: string,
  tempFiles: TempFiles
): Promise<VideoInfo> {
  debugLog('Starting download and validation...')

  const tempInputPath = path.join(TEMP_DIR, `${videoId}-original`)
  tempFiles.input = tempInputPath

  debugLog('Downloading from:', storagePath)
  debugLog('Temp path:', tempInputPath)

  const downloadStart = Date.now()
  const downloadStream = await downloadFile(storagePath)
  await pipeline(downloadStream, fs.createWriteStream(tempInputPath))
  const downloadTime = Date.now() - downloadStart

  logMessage(`[WORKER] Downloaded original file for video ${videoId} in ${formatSeconds(downloadTime)}s`)

  const stats = fs.statSync(tempInputPath)
  if (stats.size === 0) {
    throw new Error('Downloaded file is empty')
  }

  const fileSize = stats.size
  logMessage(`[WORKER] Downloaded file size: ${formatMB(fileSize)} MB`)

  debugLog('File verification passed')
  debugLog('Download speed:', (toMB(fileSize) / (downloadTime / 1000)).toFixed(2) + ' MB/s')

  // Validate file content (magic bytes)
  debugLog('Validating magic bytes...')

  const { fileTypeFromFile } = await import('file-type')
  const fileType = await fileTypeFromFile(tempInputPath)
  if (!fileType) {
    throw new Error('Could not determine file type from content')
  }

  if (!VALID_VIDEO_TYPES.includes(fileType.mime as any)) {
    throw new Error(`File content does not match a valid video format. Detected: ${fileType.mime}`)
  }

  logMessage(`[WORKER] Magic byte validation passed - detected type: ${fileType.mime}`)
  debugLog('File is a valid video format')

  debugLog('Extracting video metadata...')

  const metadataStart = Date.now()
  const metadata = await getVideoMetadata(tempInputPath)
  const metadataTime = Date.now() - metadataStart

  logMessage(`[WORKER] Video metadata:`, metadata)
  debugLog('Metadata extraction took:', formatSeconds(metadataTime) + ' s')

  return {
    path: tempInputPath,
    metadata,
    fileSize
  }
}

/**
 * Fetch project settings for processing
 */
export async function fetchProcessingSettings(projectId: string): Promise<ProcessingSettings> {
  debugLog('Fetching processing settings...')

  const [project, globalSettings] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: {
        previewResolution: true,
        skipTranscoding: true,
        applyPreviewLut: true,
        watermarkEnabled: true,
      },
    }),
    prisma.settings.findUnique({
      where: { id: 'default' },
      select: { enableSourceQualityPlayback: true },
    }),
  ])

  debugLog('Project settings:', {
    resolution: project?.previewResolution
  })

  const rawResolution = project?.previewResolution || '720p'
  const resolution = rawResolution === '2160p' || rawResolution === '1080p' ? '1080p' : '720p'
  return {
    resolution,
    skipTranscoding: project?.skipTranscoding ?? false,
    applyLut: project?.applyPreviewLut ?? true,
    watermarkEnabled: project?.watermarkEnabled ?? true,
    sourceQualityEnabled: globalSettings?.enableSourceQualityPlayback ?? false,
  }
}

/**
 * Calculate output dimensions based on input metadata and target resolution
 * Pure function - easy to test!
 */
export function calculateOutputDimensions(
  metadata: VideoMetadata,
  resolution: string
): OutputDimensions {
  const isVertical = metadata.height > metadata.width
  const isSquareOrNearSquare = Math.abs(metadata.width - metadata.height) / Math.max(metadata.width, metadata.height) < 0.2
  const aspectRatio = metadata.width / metadata.height

  let orientation = 'horizontal'
  if (isVertical) {
    orientation = 'vertical'
  } else if (isSquareOrNearSquare) {
    orientation = 'square'
  }

  logMessage(`[WORKER] Video orientation: ${orientation} (${metadata.width}x${metadata.height}, ratio: ${aspectRatio.toFixed(2)})`)

  const preset = RESOLUTION_PRESETS[resolution as keyof typeof RESOLUTION_PRESETS] || RESOLUTION_PRESETS['720p']

  let dimensions: OutputDimensions

  if (isVertical) {
    // Apply the same long-edge bound to portrait sources, including tall screen recordings.
    const height = Math.min(preset.horizontal.width, Math.round(preset.verticalWidth / aspectRatio / 2) * 2)
    dimensions = {
      width: Math.max(2, Math.min(preset.verticalWidth, Math.round(height * aspectRatio / 2) * 2)),
      height,
    }
  } else {
    // Horizontal or square: constrain by height, calculate width from aspect ratio
    // This preserves aspect ratio for 4:3, 1:1, and other non-16:9 formats
    const targetHeight = preset.horizontal.height
    const calculatedWidth = Math.round(targetHeight * aspectRatio / 2) * 2  // Ensure even number

    // Cap width to preset max to avoid oversized outputs for ultra-wide videos
    const maxWidth = preset.horizontal.width
    if (calculatedWidth <= maxWidth) {
      dimensions = {
        width: calculatedWidth,
        height: targetHeight
      }
    } else {
      // Ultra-wide: constrain by width instead
      dimensions = {
        width: maxWidth,
        height: Math.round(maxWidth / aspectRatio / 2) * 2
      }
    }
  }

  logMessage(`[WORKER] Output resolution: ${dimensions.width}x${dimensions.height}`)

  debugLog('Resolution calculation:', {
    setting: resolution,
    isVertical,
    inputDimensions: `${metadata.width}x${metadata.height}`,
    outputDimensions: `${dimensions.width}x${dimensions.height}`,
    aspectRatio: aspectRatio.toFixed(2)
  })

  // Never upscale a source just to satisfy a configured preview label.
  const downscale = Math.min(1, metadata.width / dimensions.width, metadata.height / dimensions.height)
  if (downscale < 1) {
    dimensions = {
      width: Math.max(2, Math.floor((dimensions.width * downscale) / 2) * 2),
      height: Math.max(2, Math.floor((dimensions.height * downscale) / 2) * 2),
    }
  }

  return dimensions
}

/**
 * Transcode video and upload preview
 */
export async function processPreview(
  videoId: string,
  projectId: string,
  teamId: string,
  inputPath: string,
  dimensions: OutputDimensions,
  settings: ProcessingSettings,
  tempFiles: TempFiles,
  duration: number,
  resolution = settings.resolution
): Promise<string> {
  const tempPreviewPath = path.join(TEMP_DIR, `${videoId}-preview-${resolution}.mp4`)
  tempFiles.previews = [...(tempFiles.previews || []), tempPreviewPath]

  debugLog('Starting video transcoding...')
  debugLog('Temp preview path:', tempPreviewPath)

  const transcodeStart = Date.now()

  await transcodeVideo({
    inputPath,
    outputPath: tempPreviewPath,
    width: dimensions.width,
    height: dimensions.height,
    quality: resolution === '1080p' ? '1080p' : '720p',
    applyLut: settings.applyLut,
    onProgress: (() => {
      let lastWrite = 0
      let writing = false
      return async (progress: number) => {
        debugLog(`Transcode progress: ${(progress * 100).toFixed(1)}%`)
        const now = Date.now()
        if (writing || now - lastWrite < 3000) return
        writing = true
        lastWrite = now
        try {
          await prisma.video.update({
            where: { id: videoId },
            data: { processingProgress: progress * PROGRESS_WEIGHTS.transcode },
          })
        } catch (err) {
          logError(`[WORKER] Progress update failed for video ${videoId}:`, err)
        } finally {
          writing = false
        }
      }
    })(),
  })

  const transcodeTime = Date.now() - transcodeStart
  logMessage(`[WORKER] Generated ${resolution} preview for video ${videoId} in ${formatSeconds(transcodeTime)}s`)

  const transcodeStats = fs.statSync(tempPreviewPath)
  debugLog('Transcoded file size:', formatMB(transcodeStats.size) + ' MB')

  const previewPath = teamProjectStorageKey(teamId, projectId, 'videos', videoId, `preview-${resolution}.mp4`)

  debugLog('Uploading preview to:', previewPath)

  const uploadStart = Date.now()
  await uploadFile(
    previewPath,
    fs.createReadStream(tempPreviewPath),
    transcodeStats.size,
    'video/mp4'
  )
  const uploadTime = Date.now() - uploadStart

  debugLog('Preview uploaded in:', formatSeconds(uploadTime) + ' s')
  debugLog('Upload speed:', (toMB(transcodeStats.size) / (uploadTime / 1000)).toFixed(2) + ' MB/s')

  return previewPath
}

/**
 * Generate thumbnail and upload.
 *
 * Returns null when the frame cannot be extracted: sources like screen recordings
 * report `fps=0`/VFR and FFmpeg refuses to seek them. That is cosmetic, so it must
 * not cost an already-transcoded video its READY status, and in the MPS path a throw
 * here would even be read as "the transcode failed".
 */
export async function processThumbnail(
  videoId: string,
  projectId: string,
  teamId: string,
  inputPath: string,
  duration: number,
  tempFiles: TempFiles
): Promise<string | null> {
  const timestamp = Math.min(
    Math.max(duration * THUMBNAIL_CONFIG.percentage, THUMBNAIL_CONFIG.min),
    THUMBNAIL_CONFIG.max
  )

  const tempThumbnailPath = path.join(TEMP_DIR, `${videoId}-thumb.jpg`)
  tempFiles.thumbnail = tempThumbnailPath

  debugLog('Generating thumbnail...')
  debugLog('Thumbnail timestamp:', timestamp + ' s')

  try {
    const thumbStart = Date.now()
    await generateThumbnail(inputPath, tempThumbnailPath, timestamp)
    const thumbTime = Date.now() - thumbStart

    logMessage(`[WORKER] Generated thumbnail for video ${videoId} in ${formatSeconds(thumbTime)}s`)

    const thumbnailPath = teamProjectStorageKey(teamId, projectId, 'videos', videoId, 'thumbnail.jpg')
    const statsThumbnail = fs.statSync(tempThumbnailPath)

    debugLog('Uploading thumbnail to:', thumbnailPath)
    debugLog('Thumbnail file size:', (statsThumbnail.size / 1024).toFixed(2) + ' KB')

    const uploadStart = Date.now()
    await uploadFile(
      thumbnailPath,
      fs.createReadStream(tempThumbnailPath),
      statsThumbnail.size,
      'image/jpeg'
    )
    const uploadTime = Date.now() - uploadStart

    debugLog('Thumbnail uploaded in:', formatSeconds(uploadTime) + ' s')

    return thumbnailPath
  } catch (error) {
    logError(`[WORKER] Thumbnail generation failed for video ${videoId} (non-fatal)`, error)
    return null
  }
}

export function sourceQualityUnsupportedReason(metadata: VideoMetadata): string | null {
  if (metadata.hdr) return 'HDR source requires the original download; the SDR proxy is disabled'
  if (metadata.hasAlpha) return 'Alpha-channel source is not supported by the source-quality proxy'
  return null
}

/**
 * Generate the high-bitrate H.264/AAC proxy used by the optional source-quality
 * playback mode. This never modifies the original and is never a download source.
 */
export async function processSourceQuality(
  videoId: string,
  projectId: string,
  teamId: string,
  inputPath: string,
  metadata: VideoMetadata,
  tempFiles: TempFiles,
): Promise<{ path: string; bytes: bigint }> {
  const tempPath = path.join(TEMP_DIR, `${videoId}-source-quality.mp4`)
  tempFiles.sourceQuality = tempPath

  const targetKbps = await transcodeSourceQuality(inputPath, tempPath, metadata.width, metadata.height, metadata.fps)
  const stats = fs.statSync(tempPath)
  const storagePath = teamProjectStorageKey(teamId, projectId, 'videos', videoId, 'source-quality.mp4')

  logMessage(
    `[WORKER] Source-quality proxy for ${videoId}: ${metadata.width}x${metadata.height}, ` +
    `${targetKbps} kbps target, ${formatMB(stats.size)} MB`
  )

  await uploadFile(storagePath, fs.createReadStream(tempPath), stats.size, 'video/mp4')
  return { path: storagePath, bytes: BigInt(stats.size) }
}

/**
 * Update video record with final processing results
 */
export async function finalizeVideo(
  videoId: string,
  previewPaths: Partial<Record<'720p' | '1080p', string>>,
  thumbnailPath: string | null,
  metadata: VideoMetadata
): Promise<void> {
  // Preserve user-supplied thumbnails (assets) when reprocessing so we don't overwrite them
  const existingThumbnail = await prisma.video.findUnique({
    where: { id: videoId },
    select: { thumbnailPath: true },
  })

  const hasCustomThumbnail = existingThumbnail?.thumbnailPath
    ? !!(await prisma.videoAsset.findFirst({
        where: {
          videoId,
          storagePath: existingThumbnail.thumbnailPath,
        },
        select: { id: true },
      })) || existingThumbnail.thumbnailPath.includes('/videos/assets/')
    : false

  const updateData: any = {
    status: 'READY',
    processingProgress: 100,
    duration: metadata.duration,
    width: metadata.width,
    height: metadata.height,
    fps: metadata.fps,
    codec: metadata.codec,
  }

  // Keep custom thumbnails; only overwrite system-generated ones. A failed
  // extraction keeps whatever cover the video already had.
  if (thumbnailPath && !hasCustomThumbnail) updateData.thumbnailPath = thumbnailPath

  if (previewPaths['720p']) updateData.preview720Path = previewPaths['720p']
  if (previewPaths['1080p']) updateData.preview1080Path = previewPaths['1080p']

  debugLog('Updating database with final video data...')
  debugLog('Update data:', updateData)

  await prisma.video.update({
    where: { id: videoId },
    data: updateData,
  })

  // Local-FFmpeg fallback (and any caller that finalizes without the MPS
  // branch) must reach the in-app feed too. The emitter's video+recipient
  // dedupeKey makes a second path a no-op.
  void emitVideoReadyInAppNotification(videoId)
    .then((emitResult) => logInAppEmitResult('video ready (fallback)', emitResult))
    .catch((emitError) => {
      logError('[WORKER] Failed to emit in-app video-ready notification (fallback)', emitError)
    })

  // Keep the original collection upload in place. Mark it ready so the inbox
  // can show completion without moving or deleting the source file.
  const sourceUpload = await prisma.projectUpload.findUnique({
    where: { sourceVideoId: videoId },
    select: { id: true },
  })
  if (sourceUpload) {
    await prisma.projectUpload.update({
      where: { id: sourceUpload.id },
      data: {
        transcodeStatus: 'READY',
        transcodeProgress: 100,
        transcodeError: null,
      },
    })
  }

  debugLog('Database updated to READY status')
}

/**
 * Update video status in database
 */
export async function updateVideoStatus(
  videoId: string,
  status: 'UPLOADING' | 'PROCESSING' | 'READY' | 'ERROR',
  progress: number
): Promise<void> {
  debugLog(`Updating video status to ${status}...`)

  await prisma.video.update({
    where: { id: videoId },
    data: { status, processingProgress: progress },
  })

  debugLog(`Database updated to ${status} status`)
}

/**
 * Cleanup temporary files
 * Used in both success and error paths (DRY principle)
 */
export async function cleanupTempFiles(tempFiles: TempFiles): Promise<void> {
  debugLog('Starting temp file cleanup...')

  const files = Object.values(tempFiles)
    .flatMap((value) => Array.isArray(value) ? value : [value])
    .filter((f): f is string => !!f)

  for (const file of files) {
    try {
      if (fs.existsSync(file)) {
        const fileStats = fs.statSync(file)
        await fs.promises.unlink(file)
        logMessage(`[WORKER] Cleaned up temp file: ${path.basename(file)}`)
        debugLog('Freed disk space:', formatMB(fileStats.size) + ' MB')
      }
    } catch (cleanupError) {
      logError(`[WORKER ERROR] Failed to cleanup temp file ${path.basename(file)}:`, cleanupError)
    }
  }
}

/**
 * Handle processing errors - update database and log
 */
export async function handleProcessingError(
  videoId: string,
  error: unknown
): Promise<void> {
  logError(`[WORKER ERROR] Error processing video ${videoId}:`, error)

  if (error instanceof Error) {
    debugLog('Full error stack:', error.stack)
  }

  const errorMessage = error instanceof Error ? error.message : 'Unknown error'

  debugLog('Updating database with error status...')
  debugLog('Error message:', errorMessage)

  await prisma.video.update({
    where: { id: videoId },
    data: {
      status: 'ERROR',
      processingError: errorMessage,
    },
  })

  await prisma.projectUpload.updateMany({
    where: { sourceVideoId: videoId },
    data: {
      transcodeStatus: 'ERROR',
      transcodeError: errorMessage,
      transcodeProgress: 0,
    },
  })
}
