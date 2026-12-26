import { isSystemSharedStorageKey } from '../lib/storage-keys'
import { prepareUploadPlayback } from './prepare-upload-playback'
import { Job } from 'bullmq'
import { VideoProcessingJob } from '../lib/queue'
import { logError, logMessage } from '../lib/logging'
import { emitVideoReadyInAppNotification, logInAppEmitResult } from '../lib/in-app-notifications/emit'
import { submitMpsHls, waitForMpsHls, submitMpsSourceQuality, waitForMpsSourceQuality, sourceQualityTemplateId } from '../lib/tencent-mps'
import { submitCiHls, waitForCiHls } from '../lib/tencent-ci'
import { getTranscoderProvider, type TranscoderProvider } from '../lib/transcoder'
import { isCdnPrefetchEnabled, prefetchHlsRendition } from '../lib/tencent-cdn'
import { s3GetObjectSize } from '../lib/s3-storage'
import { prisma } from '../lib/db'
import {
  dispatchLocal1080Rendition,
  readLocal1080Config,
  sanitizeLocal1080Error,
} from '../lib/local-1080'
import {
  TempFiles,
  downloadAndValidateVideo,
  fetchProcessingSettings,
  calculateOutputDimensions,
  processPreview,
  processThumbnail,
  finalizeVideo,
  updateVideoStatus,
  processSourceQuality,
  sourceQualityUnsupportedReason,
  cleanupTempFiles,
  handleProcessingError,
  debugLog
} from './video-processor-helpers'

export async function processVideo(job: Job<VideoProcessingJob>) {
  const { videoId, originalStoragePath, projectId } = job.data
  if (isSystemSharedStorageKey(originalStoragePath)) return

  logMessage(`[WORKER] Processing video ${videoId}`)

  debugLog('Job data:', job.data)
  debugLog('Job ID:', job.id)
  debugLog('Job timestamp:', new Date(job.timestamp).toISOString())

  const tempFiles: TempFiles = {}
  const processingStart = Date.now()

  try {
    // May already be PROCESSING from TUS handler
    logMessage(`[WORKER] Setting video ${videoId} to PROCESSING status (if not already)`)
    await updateVideoStatus(videoId, 'PROCESSING', 0)

    const videoInfo = await downloadAndValidateVideo(videoId, originalStoragePath, tempFiles)

    const settings = await fetchProcessingSettings(projectId)
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { teamId: true } })
    if (!project) throw new Error(`Project ${projectId} not found`)

    const sourceQualityUnsupported = settings.sourceQualityEnabled
      ? sourceQualityUnsupportedReason(videoInfo.metadata)
      : null
    if (sourceQualityUnsupported) {
      await prisma.video.update({
        where: { id: videoId },
        data: {
          sourceQualityPath: null,
          sourceQualityBytes: null,
          sourceQualityError: sourceQualityUnsupported,
        },
      })
      logMessage(`[WORKER] Source-quality skipped for ${videoId}: ${sourceQualityUnsupported}`)
    }

    // CI normally plays an approved source inline. For the affected class,
    // verify and persist a separate playback object before marking READY.
    // Keep the original untouched for downloads, signing and reprocessing.
    const compatibility = !sourceQualityUnsupported
      ? await prepareUploadPlayback({
          videoId, projectId, teamId: project.teamId, originalStoragePath,
          input: videoInfo.path, metadata: videoInfo.metadata,
        })
      : null
    if (compatibility) {
      await prisma.video.update({ where: { id: videoId }, data: compatibility })
    }

    // New uploads default to Tencent CI. MPS remains the manual rollback path
    // (TRANSCODER_PROVIDER=mps); any remote failure falls through to the local
    // MP4/FFmpeg path below so a transcode outage never blocks an upload.
    let provider: TranscoderProvider = 'local'
    try {
      provider = getTranscoderProvider()
    } catch (error) {
      logMessage(`[WORKER] Transcoder provider misconfigured for ${videoId}; using local FFmpeg: ${error instanceof Error ? error.message : String(error)}`)
    }

    if (provider !== 'local') {
      try {
        if (provider === 'ci') {
          logMessage(`[WORKER] Submitting video ${videoId} to Tencent CI`)
          await prisma.video.update({ where: { id: videoId }, data: { ciStatus: 'SUBMITTING', ciError: null } })
          const jobId = await submitCiHls(originalStoragePath, videoId, project.teamId, projectId)
          await prisma.video.update({ where: { id: videoId }, data: { ciTaskId: jobId, ciStatus: 'PROCESSING' } })
          const result = await waitForCiHls(jobId)
          await prisma.video.update({
            where: { id: videoId },
            data: { ciStatus: 'READY', hlsPath: result.hlsPath, ciError: null, status: 'READY', processingProgress: 100 },
          })
          logMessage(`[WORKER] Tencent CI HLS ready for video ${videoId}: ${result.hlsPath}`)
          await completeRemoteHls({
            videoId,
            projectId,
            teamId: project.teamId,
            originalStoragePath,
            videoInfo,
            settings,
            hlsPath: result.hlsPath,
            tempFiles,
            sourceQualityUnsupported,
            hasCompatibility: Boolean(compatibility),
            generateMpsSourceQuality: false,
          })
          return
        }

        logMessage(`[WORKER] Submitting video ${videoId} to Tencent MPS`)
        await prisma.video.update({ where: { id: videoId }, data: { mpsStatus: 'SUBMITTING', mpsError: null } })
        const taskId = await submitMpsHls(originalStoragePath, videoId, project.teamId, projectId)
        await prisma.video.update({ where: { id: videoId }, data: { mpsTaskId: taskId, mpsStatus: 'PROCESSING' } })
        const result = await waitForMpsHls(taskId)
        await prisma.video.update({
          where: { id: videoId },
          data: { mpsStatus: 'READY', hlsPath: result.hlsPath, mpsError: null, status: 'READY', processingProgress: 100 },
        })
        logMessage(`[WORKER] Tencent MPS HLS ready for video ${videoId}: ${result.hlsPath}`)
        await completeRemoteHls({
          videoId,
          projectId,
          teamId: project.teamId,
          originalStoragePath,
          videoInfo,
          settings,
          hlsPath: result.hlsPath,
          tempFiles,
          sourceQualityUnsupported,
          hasCompatibility: Boolean(compatibility),
          generateMpsSourceQuality: true,
        })
        return
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (provider === 'ci') {
          await prisma.video.update({ where: { id: videoId }, data: { ciStatus: 'ERROR', ciError: message } })
        } else {
          await prisma.video.update({ where: { id: videoId }, data: { mpsStatus: 'ERROR', mpsError: message } })
        }
        logMessage(`[WORKER] Tencent ${provider === 'ci' ? 'CI' : 'MPS'} failed for ${videoId}; falling back to local MP4 processing: ${message}`)
      }
    }

    if (settings.skipTranscoding) {
      logMessage(`[WORKER] Ignoring skipTranscoding for video ${videoId}; originals are download-only`)
    }

    const previewPaths: Partial<Record<'720p' | '1080p', string>> = {}
    const targetResolutions: Array<'720p' | '1080p'> = ['720p']
    const wants1080 = settings.resolution === '1080p' || settings.resolution === '2160p'
    const sourceSupports1080 = videoInfo.metadata.height > videoInfo.metadata.width
      ? videoInfo.metadata.width >= 1080
      : videoInfo.metadata.height >= 1080
    if (wants1080 && sourceSupports1080) targetResolutions.push('1080p')

    for (const resolution of targetResolutions) {
      const dimensions = calculateOutputDimensions(videoInfo.metadata, resolution)
      previewPaths[resolution] = await processPreview(
        videoId,
        projectId,
        project.teamId,
        videoInfo.path,
        dimensions,
        settings,
        tempFiles,
        videoInfo.metadata.duration,
        resolution
      )
    }

    const thumbnailPath = await processThumbnail(
      videoId,
      projectId,
      project.teamId,
      videoInfo.path,
      videoInfo.metadata.duration,
      tempFiles
    )

    await finalizeVideo(
      videoId,
      previewPaths,
      thumbnailPath,
      videoInfo.metadata
    )

    if (settings.sourceQualityEnabled && !sourceQualityUnsupported && !compatibility) {
      try {
        const sourceQuality = await processSourceQuality(
          videoId,
          projectId,
          project.teamId,
          videoInfo.path,
          videoInfo.metadata,
          tempFiles,
        )
        await prisma.video.update({
          where: { id: videoId },
          data: {
            sourceQualityPath: sourceQuality.path,
            sourceQualityBytes: sourceQuality.bytes,
            sourceQualityError: null,
          },
        })
        logMessage(`[WORKER] Source-quality proxy ready for ${videoId}: ${sourceQuality.path}`)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await prisma.video.update({
          where: { id: videoId },
          data: { sourceQualityError: message.slice(0, 500) },
        })
        logMessage(`[WORKER] Source-quality failed for ${videoId} (non-fatal): ${message}`)
      }
    }

    const totalTime = Date.now() - processingStart
    logMessage(`[WORKER] Successfully processed video ${videoId} in ${(totalTime / 1000).toFixed(2)}s`)

  } catch (error) {
    await handleProcessingError(videoId, error)
    throw error

  } finally {
    // Always cleanup temp files (success or failure)
    await cleanupTempFiles(tempFiles)
  }
}

interface RemoteHlsCompletion {
  videoId: string
  projectId: string
  teamId: string
  originalStoragePath: string
  videoInfo: Awaited<ReturnType<typeof downloadAndValidateVideo>>
  settings: Awaited<ReturnType<typeof fetchProcessingSettings>>
  hlsPath: string
  tempFiles: TempFiles
  sourceQualityUnsupported: string | null
  hasCompatibility: boolean
  generateMpsSourceQuality: boolean
}

/**
 * Work shared by the CI and MPS paths after a remote HLS rendition is READY.
 * The CI path skips the MPS-only source-quality proxy and records why, so the
 * row never presents a deliberately absent proxy as a failure.
 */
async function completeRemoteHls(args: RemoteHlsCompletion): Promise<void> {
  const {
    videoId,
    projectId,
    teamId,
    originalStoragePath,
    videoInfo,
    settings,
    hlsPath,
    tempFiles,
    sourceQualityUnsupported,
    generateMpsSourceQuality,
  } = args

  void emitVideoReadyInAppNotification(videoId)
    .then((emitResult) => logInAppEmitResult('video ready', emitResult))
    .catch((emitError) => {
      logError('[WORKER] Failed to emit in-app video-ready notification', emitError)
    })

  // Background 1080p MP4 for the docs transcode server. READY is already
  // committed above, so this is strictly after the video became playable and
  // stays fire-and-forget: a failed dispatch only touches local1080*, never the
  // video status or the HLS path.
  if (readLocal1080Config()) {
    void (async () => {
      const row = await prisma.video.findUnique({
        where: { id: videoId },
        select: { preview1080Path: true },
      })
      await dispatchLocal1080Rendition({
        videoId,
        projectId,
        teamId,
        originalStoragePath,
        width: videoInfo.metadata.width,
        height: videoInfo.metadata.height,
        preview1080Path: row?.preview1080Path ?? null,
      })
    })().catch((error) => {
      logMessage(`[WORKER] local-1080 dispatch skipped for ${videoId}: ${sanitizeLocal1080Error(error)}`)
    })
  }

  // A prefetch rejection says nothing about the transcode, so it is contained
  // here rather than allowed to reach the caller's catch — that would mark the
  // video ERROR and re-run it through the local FFmpeg path.
  if (isCdnPrefetchEnabled()) {
    try {
      const prefetched = await prefetchHlsRendition(hlsPath)
      logMessage(`[WORKER] CDN prefetch for ${videoId}: ${prefetched.submitted} urls submitted`
        + `${prefetched.skipped ? `, ${prefetched.skipped} left for the next day` : ''}`)
    } catch (error) {
      logMessage(`[WORKER] CDN prefetch skipped for ${videoId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // Keep thumbnails and metadata local; only the video rendition moves to the
  // remote transcoder. processThumbnail never throws, so a cover the extractor
  // cannot produce degrades to "no new thumbnail" instead of being mistaken for
  // a transcode failure.
  const thumbnailPath = await processThumbnail(videoId, projectId, teamId, videoInfo.path, videoInfo.metadata.duration, tempFiles)
  await prisma.video.update({
    where: { id: videoId },
    data: {
      ...(thumbnailPath ? { thumbnailPath } : {}),
      duration: videoInfo.metadata.duration,
      width: videoInfo.metadata.width,
      height: videoInfo.metadata.height,
      fps: videoInfo.metadata.fps,
      codec: videoInfo.metadata.codec,
    },
  })

  if (settings.sourceQualityEnabled && !sourceQualityUnsupported && !args.hasCompatibility) {
    if (!generateMpsSourceQuality) {
      logMessage(`[WORKER] Source-quality proxy skipped for ${videoId}: CI transcoder uses inline original playback`)
      return
    }

    const templateId = sourceQualityTemplateId(videoInfo.metadata.width, videoInfo.metadata.height)
    if (!templateId) {
      await prisma.video.update({
        where: { id: videoId },
        data: { sourceQualityError: 'source-quality template not configured' },
      })
      logMessage(`[WORKER] Source-quality skipped for ${videoId}: no MPS template configured`)
    } else {
      try {
        const sourceTask = await submitMpsSourceQuality(
          originalStoragePath,
          videoId,
          videoInfo.metadata.width,
          videoInfo.metadata.height,
          teamId,
          projectId,
        )
        if (sourceTask) {
          const sourceQualityPath = await waitForMpsSourceQuality(sourceTask.taskId)
          if (sourceQualityPath) {
            const sourceQualityBytes = await s3GetObjectSize(sourceQualityPath).catch(() => null)
            await prisma.video.update({
              where: { id: videoId },
              data: {
                sourceQualityPath,
                sourceQualityBytes: sourceQualityBytes ? BigInt(sourceQualityBytes) : null,
                sourceQualityError: null,
              },
            })
            logMessage(`[WORKER] Tencent MPS source-quality ready for ${videoId}: ${sourceQualityPath}`)
          } else {
            await prisma.video.update({
              where: { id: videoId },
              data: { sourceQualityError: 'source-quality output missing' },
            })
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await prisma.video.update({
          where: { id: videoId },
          data: { sourceQualityError: message.slice(0, 500) },
        })
        logMessage(`[WORKER] Source-quality failed for ${videoId} (non-fatal): ${message}`)
      }
    }
  }
}
