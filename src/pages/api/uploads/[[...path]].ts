import { validateUploadTarget, type UploadTarget } from '@/lib/team-upload-quota'
import { Server } from '@tus/server'
import { FileStore } from '@tus/file-store'
import { prisma } from '@/lib/db'
import { ALL_ALLOWED_EXTENSIONS } from '@/lib/asset-validation'
import { ALLOWED_PHOTO_TYPES } from '@/lib/file-validation'
import { getFilePath, initStorage, isS3Mode, moveFile, fileExists, getStoredFileSize, TUS_TMP_DIR } from '@/lib/storage'
import { isCommentAttachmentTooLarge, MAX_COMMENT_ATTACHMENT_LABEL } from '@/lib/comment-attachment-limits'
import path from 'path'
import fs from 'fs'
import { Readable } from 'stream'
import type { NextApiRequest, NextApiResponse } from 'next'
import { logError, logMessage } from '@/lib/logging'
import { parseBearerToken, verifyAdminAccessToken, verifyShareTokenResult } from '@/lib/auth'
import { handleReverseShareUploadNotification } from '@/lib/upload-notifications'
import { canUserAdministerUploadTarget } from '@/lib/s3-upload-auth'
import { dispatchDurableTask, recordDurableTask } from '@/lib/durable-tasks'
import { isShareLinkActive, resolveShareMetadata, shareAllowsUploads } from '@/lib/share-links'
import { SHARE_ERROR_CODES } from '@/lib/share-error-codes'
import { logShareDenial, requestEndpoint } from '@/lib/share-auth'

const ABSOLUTE_MAX_UPLOAD_SIZE_BYTES = 1000 * 1024 * 1024 * 1024 // 1000 GB hard safety cap
const VIDEO_FILE_EXTENSIONS = ['.mp4', '.mov', '.avi', '.webm', '.mkv']

if (!fs.existsSync(TUS_TMP_DIR)) {
  fs.mkdirSync(TUS_TMP_DIR, { recursive: true })
}

/**
 * Build a rejection @tus/server turns into this exact status code and bare body:
 * the server reads `status_code` and `body` off the thrown object.
 */
function tusError(status: number, body: string) {
  return { status_code: status, body }
}

function tusShareError(status: number, code: string, message: string) {
  return tusError(status, JSON.stringify({ error: message, code }))
}

const datastore = new FileStore({ directory: TUS_TMP_DIR })

async function checkTransfer(upload: { metadata?: Record<string, string | null>; size?: number }) {
  const { videoId, assetId, projectUploadId, photoId } = upload.metadata ?? {}
  const denied = await validateUploadTarget({
    videoId: videoId ?? undefined, assetId: assetId ?? undefined,
    projectUploadId: projectUploadId ?? undefined, photoId: photoId ?? undefined,
  }, Number(upload.size))
  if (denied) throw tusError(denied.status, 'Invalid upload target, file size or quota')
}

const tusServer: Server = new Server({
  path: '/api/uploads',
  datastore,

  maxSize: ABSOLUTE_MAX_UPLOAD_SIZE_BYTES,
  respectForwardedHeaders: true,
  relativeLocation: true,

  async onIncomingRequest(req, id) {
    // PATCH carries no trusted target metadata. Use the server-side TUS record.
    if (req.method === 'PATCH') await checkTransfer(await datastore.getUpload(id))
  },

  async onUploadCreate(req, upload) {
    try {
      const bearer = parseBearerToken(req as any)
      const accountBearer = parseBearerToken(req as any, 'x-account-token')
      const accountSession = accountBearer ? await verifyAdminAccessToken(accountBearer) : null

      if (!bearer) throw tusShareError(401, SHARE_ERROR_CODES.AUTH_REQUIRED, 'Authentication required')

      // Try admin auth first, then fall back to share token auth
      let isAdmin = false
      const adminPayload = await verifyAdminAccessToken(bearer)
      if (adminPayload) {
        isAdmin = await canUserAdministerUploadTarget(adminPayload.userId, {
          videoId: upload.metadata?.videoId as string | undefined,
          assetId: upload.metadata?.assetId as string | undefined,
          projectUploadId: upload.metadata?.projectUploadId as string | undefined,
          photoId: upload.metadata?.photoId as string | undefined,
        })
        if (!isAdmin) {
          // A plain team member may finish a client attachment they created from
          // the studio review page; match the session that owns the asset.
          const targetAssetId = upload.metadata?.assetId as string | undefined
          const ownedAsset = targetAssetId
            ? await prisma.videoAsset.findUnique({
                where: { id: targetAssetId },
                select: { uploadedBy: true, uploadedBySessionId: true },
              })
            : null
          const ownerSessions = [`admin:${adminPayload.sessionId}`, `member:${adminPayload.userId}`]
          const ownsAsset = ownedAsset?.uploadedBy === 'client'
            && Boolean(ownedAsset.uploadedBySessionId)
            && ownerSessions.includes(ownedAsset.uploadedBySessionId as string)
          if (!ownsAsset) throw tusError(403, 'Access denied for upload target')
        }
      } else {
        // Try share token auth for client uploads
        const shareResult = await verifyShareTokenResult(bearer)
        if (!shareResult.payload) {
          throw tusShareError(401, shareResult.failure.code, shareResult.failure.message)
        }
        const sharePayload = shareResult.payload
        const endpoint = requestEndpoint(req as any)
        const shareToken = sharePayload.shareId
        const denied = (code: string, message: string) => {
          logShareDenial({ shareToken, endpoint, reason: code })
          return tusShareError(403, code, message)
        }

        const resolved = await resolveShareMetadata(shareToken)
        if (!resolved.policy || !resolved.project) {
          throw tusShareError(401, SHARE_ERROR_CODES.LINK_MISSING, 'Share link no longer exists')
        }
        if (!isShareLinkActive(resolved.policy)) {
          throw tusShareError(410, SHARE_ERROR_CODES.LINK_INACTIVE, 'Share link is no longer active')
        }

        // Share tokens can only upload assets or project uploads (not videos)
        if (!upload.metadata?.assetId && !upload.metadata?.projectUploadId) {
          throw denied(SHARE_ERROR_CODES.PERMISSION_DENIED, 'Share tokens can only upload assets')
        }

        if (upload.metadata?.projectUploadId) {
          // Reverse share upload — verify the ProjectUpload record
          // Uploads require an authenticated account (share recipient or a
          // signed-in visitor). The record itself was created only after that
          // account check, so its session id is the second half of the proof.
          if (!sharePayload.recipientId && !sharePayload.adminOverride && !accountSession) {
            throw tusShareError(401, SHARE_ERROR_CODES.LOGIN_REQUIRED, '请登录后上传素材')
          }

          const projectUpload = await prisma.projectUpload.findUnique({
            where: { id: upload.metadata.projectUploadId as string },
            select: { projectId: true, uploadedBySessionId: true },
          })

          if (!projectUpload) throw tusError(404, 'Upload record not found')
          if (projectUpload.projectId !== sharePayload.projectId) {
            throw denied(SHARE_ERROR_CODES.SCOPE_DENIED, 'Upload does not belong to your project')
          }
          if (projectUpload.uploadedBySessionId !== sharePayload.sessionId) {
            throw denied(SHARE_ERROR_CODES.SCOPE_DENIED, 'Upload does not belong to your session')
          }

          if (!shareAllowsUploads(resolved.policy, resolved.project)) {
            throw denied(SHARE_ERROR_CODES.UPLOAD_NOT_ALLOWED, 'File submissions are not enabled for this link')
          }
        } else {
          // Comment attachments require the link's attach permission and cannot be guests.
          if (!sharePayload.permissions?.includes('attach')) {
            throw denied(SHARE_ERROR_CODES.PERMISSION_DENIED, 'Attach permission required')
          }
          if (sharePayload.guest) throw denied(SHARE_ERROR_CODES.GUEST_RESTRICTED, 'Guest access cannot upload files')

          // Comment attachment upload — verify VideoAsset record
          const asset = await prisma.videoAsset.findUnique({
            where: { id: upload.metadata.assetId as string },
            select: {
              uploadedBy: true,
              uploadedBySessionId: true,
              video: { select: { projectId: true } },
            },
          })

          if (!asset) throw tusError(404, 'Asset record not found')
          if (asset.uploadedBy !== 'client') throw denied(SHARE_ERROR_CODES.PERMISSION_DENIED, 'Access denied')
          if (asset.video.projectId !== sharePayload.projectId) {
            throw denied(SHARE_ERROR_CODES.SCOPE_DENIED, 'Asset does not belong to your project')
          }
          if (asset.uploadedBySessionId !== sharePayload.sessionId) {
            throw denied(SHARE_ERROR_CODES.SCOPE_DENIED, 'Asset does not belong to your session')
          }
        }
      }

      const videoId = upload.metadata?.videoId as string
      const assetId = upload.metadata?.assetId as string
      const projectUploadId = upload.metadata?.projectUploadId as string
      const photoId = upload.metadata?.photoId as string

      if (!videoId && !assetId && !projectUploadId && !photoId) {
        throw tusError(400, 'Missing required metadata: videoId, assetId, projectUploadId, or photoId')
      }

      const requestedSize = Number(upload.size || 0)

      if (!Number.isFinite(requestedSize) || requestedSize <= 0) {
        throw tusError(400, 'Invalid upload size metadata')
      }
      const denied = await validateUploadTarget({ videoId, assetId, projectUploadId, photoId }, requestedSize)
      if (denied) throw tusError(denied.status, 'Invalid upload target, file size or quota')
      if (assetId && isCommentAttachmentTooLarge(requestedSize)) {
        throw tusError(413, `Comment attachments can be at most ${MAX_COMMENT_ATTACHMENT_LABEL} each`)
      }
      if (requestedSize > ABSOLUTE_MAX_UPLOAD_SIZE_BYTES) {
        throw tusError(413, 'Upload exceeds maximum allowed size')
      }

      if (videoId) {
        // In S3 mode, video uploads must go through /api/uploads/s3/presign — not TUS.
        // TUS is only used for local filesystem storage.
        if (isS3Mode()) {
          throw tusError(400, 'Video uploads must use the S3 multipart upload path in S3 mode')
        }
        if (!isAdmin) throw tusError(403, 'Admin access required for video uploads')

        const video = await prisma.video.findUnique({
          where: { id: videoId },
          select: { status: true },
        })

        if (!video) throw tusError(404, 'Video record not found')
        if (video.status !== 'UPLOADING') throw tusError(400, 'Video is not in UPLOADING state')
      }

      // Admin asset upload: the share-token path already verified ownership above.
      if (assetId && isAdmin) {
        const asset = await prisma.videoAsset.findUnique({
          where: { id: assetId },
          select: { id: true },
        })

        if (!asset) throw tusError(404, 'Asset record not found')
      }

      if (projectUploadId && isAdmin) {
        const projectUpload = await prisma.projectUpload.findUnique({
          where: { id: projectUploadId },
          select: { id: true },
        })

        if (!projectUpload) throw tusError(404, 'Upload record not found')
      }

      if (photoId) {
        if (!isAdmin) throw tusError(403, 'Admin access required for photo uploads')

        const photo = await prisma.photo.findUnique({
          where: { id: photoId },
          select: { id: true, status: true, fileSize: true, project: { select: { status: true, teamId: true } } },
        })

        if (!photo) throw tusError(404, 'Photo record not found')
        if (photo.status !== 'UPLOADING' || BigInt(upload.size ?? 0) !== photo.fileSize) throw tusError(400, 'Invalid photo upload')
        if (photo.project.status === 'APPROVED') throw tusError(409, 'Project is approved')
      }

      return { metadata: upload.metadata }
    } catch (error) {
      logError('[UPLOAD] Error in onUploadCreate:', error)
      throw error
    }
  },

  async onUploadFinish(_req, upload) {
    // The plan can change during the last chunk. Keep the resumable staging
    // file and sidecar on denial, before moving anything into final storage.
    await checkTransfer(upload)
    const tusFilePath = path.join(TUS_TMP_DIR, upload.id)
    const videoId = upload.metadata?.videoId as string
    const assetId = upload.metadata?.assetId as string
    const projectUploadId = upload.metadata?.projectUploadId as string
    const photoId = upload.metadata?.photoId as string

    try {
      if (videoId) {
        return await handleVideoUploadFinish(tusFilePath, upload, videoId)
      } else if (assetId) {
        return await handleAssetUploadFinish(tusFilePath, upload, assetId)
      } else if (projectUploadId) {
        return await handleProjectUploadFinish(tusFilePath, upload, projectUploadId)
      } else if (photoId) {
        return await handlePhotoUploadFinish(tusFilePath, upload, photoId)
      } else {
        logMessage('[UPLOAD] No videoId, assetId, projectUploadId, or photoId in upload metadata')
        return {}
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'status_code' in error) throw error
      logError('[UPLOAD] Error in onUploadFinish:', error)
      await cleanupTUSFile(tusFilePath)

      if (videoId) {
        await markVideoAsError(videoId, error)
      }

      throw error
    }
  }
})

async function finalizeUpload(
  target: UploadTarget, size: number, storedPath: string, temporaryPath: string,
  commit: (tx: import('@prisma/client').Prisma.TransactionClient) => Promise<{ id: string }>,
) {
  const result = await prisma.$transaction(async tx => {
    const denied = await validateUploadTarget(target, size, tx)
    return denied ?? commit(tx)
  })
  if (!(result instanceof Response)) return result
  // A downgrade during storage transfer must leave the same session retryable.
  if (!isS3Mode() && !fs.existsSync(temporaryPath)) await fs.promises.rename(getFilePath(storedPath), temporaryPath)
  throw tusError(result.status, 'Upload quota changed during transfer')
}

async function handleVideoUploadFinish(tusFilePath: string, upload: any, videoId: string) {
  const video = await prisma.video.findUnique({
    where: { id: videoId }
  })

  if (!video) {
    logMessage(`[UPLOAD] Video not found: ${videoId}`)
    await cleanupTUSFile(tusFilePath)
    return {}
  }

  await initStorage()
  await ensureTusFileStored(
    tusFilePath,
    video.originalStoragePath,
    upload,
    validateVideoFile,
    upload.metadata?.filetype as string || 'video/mp4',
  )

  const task = await finalizeUpload({ videoId }, Number(upload.size), video.originalStoragePath, tusFilePath, async tx => {
    await tx.video.update({
      where: { id: videoId },
      data: { status: 'PROCESSING', processingProgress: 0 },
    })
    return recordDurableTask(tx, 'PROCESS_VIDEO', `process-video:${video.id}`, {
      videoId: video.id,
      originalStoragePath: video.originalStoragePath,
      projectId: video.projectId,
    })
  })

  logMessage(`[UPLOAD] Video ${videoId} queued for default 720p processing`)

  await dispatchDurableTask(task.id)

  logMessage(`[UPLOAD] Video ${videoId} queued for worker processing`)

  // moveFile already removed the temp data file; clean the .json sidecar
  await cleanupTUSMetadata(tusFilePath)

  return {}
}

async function handleAssetUploadFinish(tusFilePath: string, upload: any, assetId: string) {
  const asset = await prisma.videoAsset.findUnique({
    where: { id: assetId }
  })

  if (!asset) {
    logMessage(`[UPLOAD] Asset not found: ${assetId}`)
    await cleanupTUSFile(tusFilePath)
    throw new Error(`Asset record not found for upload completion: ${assetId}`)
  }

  await initStorage()

  const actualFileType = upload.metadata?.filetype as string || 'application/octet-stream'
  const fileSize = await ensureTusFileStored(tusFilePath, asset.storagePath, upload, validateUploadedAssetFile, actualFileType)

  const task = await finalizeUpload({ assetId }, Number(upload.size), asset.storagePath, tusFilePath, async tx => {
    await tx.videoAsset.update({
      where: { id: assetId },
      data: { fileType: actualFileType, fileSize: BigInt(fileSize), uploadCompletedAt: new Date() },
    })
    return recordDurableTask(tx, 'PROCESS_ASSET', `process-asset:${asset.id}`, {
      assetId: asset.id,
      storagePath: asset.storagePath,
      ...(asset.category ? { expectedCategory: asset.category } : {}),
    })
  })
  await dispatchDurableTask(task.id)

  logMessage(`[UPLOAD] Asset uploaded and queued for processing: ${assetId}`)

  await cleanupTUSMetadata(tusFilePath)

  return {}
}

async function handleProjectUploadFinish(tusFilePath: string, upload: any, projectUploadId: string) {
  const projectUpload = await prisma.projectUpload.findUnique({
    where: { id: projectUploadId }
  })

  if (!projectUpload) {
    logMessage(`[UPLOAD] ProjectUpload not found: ${projectUploadId}`)
    await cleanupTUSFile(tusFilePath)
    throw new Error(`Upload record not found: ${projectUploadId}`)
  }

  await initStorage()

  const actualFileType = upload.metadata?.filetype as string || 'application/octet-stream'
  const fileSize = await ensureTusFileStored(tusFilePath, projectUpload.storagePath, upload, validateUploadedAssetFile, actualFileType)

  const task = await finalizeUpload({ projectUploadId }, Number(upload.size), projectUpload.storagePath, tusFilePath, async tx => {
    await tx.projectUpload.update({
      where: { id: projectUploadId },
      data: { fileType: actualFileType, fileSize: BigInt(fileSize), uploadCompletedAt: new Date() },
    })
    return recordDurableTask(tx, 'PROCESS_PROJECT_UPLOAD', `process-project-upload:${projectUpload.id}`, {
      uploadId: projectUpload.id,
      storagePath: projectUpload.storagePath,
      projectId: projectUpload.projectId,
    })
  })
  await dispatchDurableTask(task.id)

  logMessage(`[UPLOAD] ProjectUpload complete: ${projectUploadId}`)

  // Fire-and-forget notification to admins
  void handleReverseShareUploadNotification({
    projectId: projectUpload.projectId,
    fileName: projectUpload.originalFileName || projectUpload.fileName,
    uploaderName: projectUpload.uploadedByName,
    uploaderEmail: projectUpload.uploadedByEmail,
    uploadId: projectUpload.id,
  })

  await cleanupTUSMetadata(tusFilePath)

  return {}
}

async function handlePhotoUploadFinish(tusFilePath: string, upload: any, photoId: string) {
  const photo = await prisma.photo.findUnique({
    where: { id: photoId }
  })

  if (!photo) {
    logMessage(`[UPLOAD] Photo not found: ${photoId}`)
    await cleanupTUSFile(tusFilePath)
    throw new Error(`Photo record not found for upload completion: ${photoId}`)
  }

  await initStorage()

  const actualFileType = upload.metadata?.filetype as string || 'application/octet-stream'
  const fileSize = await ensureTusFileStored(tusFilePath, photo.storagePath, upload, validateUploadedPhotoFile, actualFileType)

  const task = await finalizeUpload({ photoId }, Number(upload.size), photo.storagePath, tusFilePath, async tx => {
    await tx.photo.update({
      where: { id: photoId },
      data: { fileType: actualFileType, fileSize: BigInt(fileSize), uploadCompletedAt: new Date(), status: 'PROCESSING', uploadProgress: 100 },
    })
    return recordDurableTask(tx, 'PROCESS_PHOTO', `process-photo:${photo.id}`, {
      photoId: photo.id,
      storagePath: photo.storagePath,
    })
  })
  await dispatchDurableTask(task.id)

  logMessage(`[UPLOAD] Photo uploaded and queued for processing: ${photoId}`)

  await cleanupTUSMetadata(tusFilePath)

  return {}
}

async function ensureTusFileStored(
  tusFilePath: string,
  finalStoragePath: string,
  upload: any,
  validate: (filePath: string, filename?: string) => Promise<void>,
  contentType: string,
): Promise<number> {
  // Ask the storage abstraction whether the final object is already there. This
  // used to be `fs.existsSync(getFilePath(...))`, which is never true in S3 mode
  // — so a retried finish re-ran the transfer, found the temp file already
  // consumed by the first `moveFile`, and failed forever with
  // "Uploaded file not found on disk".
  const storedSize = await getStoredFileSize(finalStoragePath)
  if (storedSize !== null) {
    if (upload.size && storedSize !== upload.size) throw new Error('Stored upload size does not match TUS metadata')
    return storedSize
  }

  const fileSize = await verifyUploadedFile(tusFilePath, upload.size)
  await validate(tusFilePath, upload.metadata?.filename as string)
  await moveFile(tusFilePath, finalStoragePath, fileSize, contentType)
  return fileSize
}

async function verifyUploadedFile(tusFilePath: string, expectedSize?: number): Promise<number> {
  if (!fs.existsSync(tusFilePath)) {
    throw new Error('Uploaded file not found on disk')
  }

  const fileSize = fs.statSync(tusFilePath).size

  if (expectedSize && fileSize !== expectedSize) {
    await cleanupTUSFile(tusFilePath)
    throw new Error(`File size mismatch: expected ${expectedSize} bytes, got ${fileSize} bytes. Upload may have been interrupted.`)
  }

  return fileSize
}

/**
 * Magic-byte validation is performed in the processor worker: this keeps file-type's
 * ESM module out of the Next.js build while still rejecting the wrong file kinds here.
 */
async function assertExtensionAllowed(
  tusFilePath: string,
  filename: string | undefined,
  allowed: readonly string[],
  allowedDescription: string,
) {
  if (!filename) return

  const ext = filename.toLowerCase().slice(filename.lastIndexOf('.'))
  if (allowed.includes(ext)) return

  await cleanupTUSFile(tusFilePath)
  throw new Error(`Invalid file extension: ${ext}. ${allowedDescription}`)
}

async function validateVideoFile(tusFilePath: string, filename?: string) {
  await assertExtensionAllowed(
    tusFilePath,
    filename,
    VIDEO_FILE_EXTENSIONS,
    `Allowed video formats: ${VIDEO_FILE_EXTENSIONS.join(', ')}`,
  )
  logMessage('[UPLOAD] File extension validation passed, magic byte check will run in worker')
}

async function validateUploadedAssetFile(tusFilePath: string, filename?: string) {
  await assertExtensionAllowed(
    tusFilePath,
    filename,
    ALL_ALLOWED_EXTENSIONS,
    `Allowed: ${ALL_ALLOWED_EXTENSIONS.join(', ')}`,
  )
  logMessage('[UPLOAD] Asset extension validation passed, magic byte check will run in worker')
}

async function validateUploadedPhotoFile(tusFilePath: string, filename?: string) {
  await assertExtensionAllowed(
    tusFilePath,
    filename,
    ALLOWED_PHOTO_TYPES.extensions,
    `Allowed: ${ALLOWED_PHOTO_TYPES.extensions.join(', ')}`,
  )
  logMessage('[UPLOAD] Photo extension validation passed, magic byte check will run in worker')
}

async function cleanupTUSFile(tusFilePath: string) {
  // Used on error paths where the temp file may still exist.
  try {
    if (fs.existsSync(tusFilePath)) {
      fs.unlinkSync(tusFilePath)
    }
    const metadataPath = `${tusFilePath}.json`
    if (fs.existsSync(metadataPath)) {
      fs.unlinkSync(metadataPath)
    }
  } catch (cleanupErr) {
    logError('[UPLOAD] Failed to cleanup TUS files:', cleanupErr)
  }
}

async function cleanupTUSMetadata(tusFilePath: string) {
  // Used on success paths after moveFile() has already moved/uploaded the
  // data file. Only the .json sidecar (TUS bookkeeping) remains.
  try {
    const metadataPath = `${tusFilePath}.json`
    if (fs.existsSync(metadataPath)) {
      fs.unlinkSync(metadataPath)
    }
  } catch (cleanupErr) {
    logError('[UPLOAD] Failed to cleanup TUS metadata:', cleanupErr)
  }
}

async function markVideoAsError(videoId: string, error: any) {
  try {
    await prisma.video.update({
      where: { id: videoId },
      data: {
        status: 'ERROR',
        processingError: error instanceof Error ? error.message : 'Unknown upload error'
      }
    })
  } catch (dbError) {
    logError('[UPLOAD] Failed to mark video as ERROR:', dbError)
  }
}

export const config = {
  api: {
    bodyParser: false,
    sizeLimit: '1000mb',
    responseLimit: false,
  },
  maxDuration: 3600,
}

function toWebRequest(req: NextApiRequest): Request {
  const protocol = req.headers['x-forwarded-proto'] || 'http'
  const host = req.headers['x-forwarded-host'] || req.headers.host
  const url = `${protocol}://${host}${req.url}`

  const headers = new Headers()
  Object.entries(req.headers).forEach(([key, value]) => {
    if (value) {
      headers.set(key, Array.isArray(value) ? value[0] : value)
    }
  })

  let body: ReadableStream | undefined
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    // @ts-ignore
    body = Readable.toWeb(req)
  }

  return new Request(url, {
    method: req.method || 'GET',
    headers,
    body,
    // @ts-ignore
    duplex: 'half',
  })
}

async function fromWebResponse(webRes: Response, res: NextApiResponse): Promise<void> {
  res.status(webRes.status)

  webRes.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })

  if (webRes.body) {
    const reader = webRes.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        res.write(value)
      }
    } finally {
      reader.releaseLock()
    }
  }

  res.end()
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    const webRequest = toWebRequest(req)
    const webResponse = await tusServer.handleWeb(webRequest)
    await fromWebResponse(webResponse, res)
  } catch (error) {
    logError('[UPLOAD] Pages Router Error:', error)
    res.status(500).json({
      error: 'Internal server error',
    })
  }
}
