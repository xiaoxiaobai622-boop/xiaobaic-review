import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { after, NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { requireProjectWritable } from '@/lib/team-writeable'
import { rateLimit } from '@/lib/rate-limit'
import { sanitizeFilename, validateUploadedFile } from '@/lib/file-validation'
import { copyStoredFile, deleteFile, getVideoContentType } from '@/lib/storage'
import { dispatchDurableTask, recordDurableTask } from '@/lib/durable-tasks'
import { logError } from '@/lib/logging'
import { teamProjectStorageKey } from '@/lib/storage-keys'
import { latestAllocatedVideoVersion } from '@/lib/video-versions'
import { fileNameWithoutExtension, type OverwriteTarget } from '@/lib/overwrite-plan'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const videoName = z.string().trim().min(1).max(255)
const promotionSchema = z.union([
  z.strictObject({
    target: z.strictObject({
      videoId: z.string().min(1),
      name: z.string().min(1).max(255),
      folderId: z.string().nullable(),
      folderName: z.string().nullable(),
    }),
    matchFileName: z.boolean().optional(),
    expectedVersion: z.number().int().positive().optional(),
  }),
  z.strictObject({ newVideoName: videoName }),
  // Existing transcode retries and older clients can still submit a name.
  z.strictObject({ videoName }),
])
type Promotion = z.infer<typeof promotionSchema>

class TargetConflict extends Error {
  constructor(
    readonly code: 'TARGET_DELETED' | 'TARGET_MOVED' | 'TARGET_NOT_UNIQUE' | 'NAME_IN_USE' | 'VERSION_CHANGED',
    message: string,
    readonly target?: OverwriteTarget,
    readonly version?: number,
  ) {
    super(message)
  }
}

function checkExpectedVersion(promotion: Promotion, version: number) {
  if ('target' in promotion && promotion.expectedVersion !== undefined && promotion.expectedVersion !== version) {
    throw new TargetConflict('VERSION_CHANGED', 'The next version changed. Confirm again.', undefined, version)
  }
}

const targetSelect = { id: true, name: true, folderId: true, folder: { select: { name: true } } } as const
const targetable = {
  deletedAt: null,
  status: { not: 'ROLLED_BACK' },
  NOT: { status: 'PROCESSING', sourceUpload: { isNot: null } },
} satisfies Prisma.VideoWhereInput

async function resolveTarget(
  db: Pick<Prisma.TransactionClient, 'video'>,
  projectId: string,
  promotion: Promotion,
  fileName: string,
): Promise<{ name: string; folderId: string | null }> {
  if ('newVideoName' in promotion) return { name: promotion.newVideoName, folderId: null }

  if ('videoName' in promotion) {
    const existing = await db.video.findFirst({
      where: { projectId, name: promotion.videoName, ...targetable },
      orderBy: { version: 'desc' },
      select: targetSelect,
    })
    return { name: promotion.videoName, folderId: existing?.folderId ?? null }
  }

  const video = await db.video.findFirst({
    where: { projectId, id: promotion.target.videoId, ...targetable },
    select: targetSelect,
  })
  if (!video) throw new TargetConflict('TARGET_DELETED', 'The target video is no longer available. Choose another video.')

  const target: OverwriteTarget = {
    videoId: video.id,
    name: video.name,
    folderId: video.folderId,
    folderName: video.folder?.name ?? null,
  }
  if (target.folderId !== promotion.target.folderId || target.folderName !== promotion.target.folderName || target.name !== promotion.target.name) {
    throw new TargetConflict('TARGET_MOVED', 'The target has changed. Confirm its current location.', target)
  }
  if (promotion.matchFileName) {
    const name = fileNameWithoutExtension(fileName)
    const groups = await db.video.findMany({
      where: { projectId, ...targetable, name: { equals: name, mode: 'insensitive' } },
      distinct: ['name'],
      select: { name: true },
    })
    if (groups.length !== 1 || groups[0].name !== target.name) {
      throw new TargetConflict('TARGET_NOT_UNIQUE', 'The filename no longer matches exactly one video.')
    }
  }
  return target
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; uploadId: string }> },
) {
  const { id: projectId, uploadId } = await params
  const access = await requireProjectAction(request, projectId, 'edit')
  if (access instanceof Response) return access

  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 60 * 1000,
    maxRequests: 50,
    message: 'Too many video promotions. Please try again later.',
  }, 'promote-project-upload', access.user.id)
  if (rateLimitResult) return rateLimitResult

  let stagedStoragePath: string | undefined
  try {
    const blocked = await requireProjectWritable(projectId)
    if (blocked) return blocked
    const parsed = promotionSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Choose a target video or provide a valid new video name.' }, { status: 400 })
    }
    const promotion = parsed.data
    const uploadWhere = { id: uploadId, projectId, uploadCompletedAt: { not: null }, transcodeStatus: { not: 'PROCESSING' } }
    const upload = await prisma.projectUpload.findFirst({ where: uploadWhere })
    if (!upload) {
      return NextResponse.json({ error: 'Collected file not found.', code: 'COLLECTED_FILE_UNAVAILABLE' }, { status: 404 })
    }

    const normalizedMimeType = upload.fileType === 'application/octet-stream'
      ? getVideoContentType(upload.fileName)
      : upload.fileType
    const validation = validateUploadedFile(upload.fileName, normalizedMimeType, Number(upload.fileSize))
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error || 'Only video files can become a video version.' }, { status: 400 })
    }

    const originalFileName = upload.originalFileName || upload.fileName
    const planned = await resolveTarget(prisma, projectId, promotion, originalFileName)
    // Stage a separate object. The collection keeps serving its original until
    // the version, removal of the collection row and processing task commit.
    let originalStoragePath = upload.storagePath
    if (!upload.sourceVideoId) {
      const project = await prisma.project.findUnique({ where: { id: projectId }, select: { teamId: true } })
      if (!project) throw new Error('PROJECT_NOT_FOUND')
      originalStoragePath = teamProjectStorageKey(project.teamId, projectId, 'videos', `original-${randomUUID()}-${sanitizeFilename(originalFileName)}`)
      stagedStoragePath = originalStoragePath
      await copyStoredFile(upload.storagePath, originalStoragePath)
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${projectId}:${planned.name}`}))`
      await tx.$queryRaw`SELECT id FROM "ProjectUpload" WHERE id = ${uploadId} AND "projectId" = ${projectId} FOR UPDATE`
      const currentUpload = await tx.projectUpload.findFirst({ where: uploadWhere })
      if (!currentUpload || currentUpload.sourceVideoId !== upload.sourceVideoId || currentUpload.storagePath !== upload.storagePath) {
        throw new Error('UPLOAD_CHANGED')
      }
      if ('target' in promotion) {
        if (promotion.target.folderId) {
          await tx.$queryRaw`SELECT id FROM "ProjectFolder" WHERE id = ${promotion.target.folderId} AND "projectId" = ${projectId} FOR SHARE`
        }
        await tx.$queryRaw`SELECT id FROM "Video" WHERE id = ${promotion.target.videoId} AND "projectId" = ${projectId} FOR UPDATE`
      }
      const { name, folderId } = await resolveTarget(tx, projectId, promotion, originalFileName)
      const [project, activeCount, latestVersion] = await Promise.all([
        tx.project.findUnique({ where: { id: projectId }, select: { status: true, enableRevisions: true, maxRevisions: true } }),
        tx.video.count({ where: { projectId, name, deletedAt: null, status: { not: 'ROLLED_BACK' } } }),
        latestAllocatedVideoVersion(tx, projectId, name),
      ])
      if (!project) throw new Error('PROJECT_NOT_FOUND')
      if (project.status === 'APPROVED') throw new Error('PROJECT_APPROVED')
      if ('newVideoName' in promotion && latestVersion > 0) {
        throw new TargetConflict('NAME_IN_USE', 'A video already uses this name. Choose it as the target or enter a different name.')
      }
      if (project.enableRevisions && project.maxRevisions > 0 && activeCount >= project.maxRevisions) {
        throw new Error('MAX_REVISIONS')
      }

      if (upload.sourceVideoId) {
        const source = await tx.video.findFirst({
          where: { id: upload.sourceVideoId, projectId, status: 'ROLLED_BACK', deletedAt: null },
        })
        if (!source) throw new Error('ROLLED_BACK_VERSION_NOT_FOUND')

        const version = source.name === name && source.version === latestVersion ? source.version : latestVersion + 1
        checkExpectedVersion(promotion, version)
        const video = await tx.video.update({
          where: { id: source.id },
          data: {
            name,
            folderId,
            version,
            versionLabel: `v${version}`,
            status: 'READY',
            approved: false,
            approvedAt: null,
            reviewStatus: null,
            processingProgress: 100,
            processingError: null,
          },
        })
        await tx.projectUpload.delete({ where: { id: upload.id } })
        return { video, taskIds: [], reusedTranscode: true }
      }

      const version = latestVersion + 1
      checkExpectedVersion(promotion, version)
      const isClientUpload = Boolean(upload.uploadedBySessionId)
      const video = await tx.video.create({
        data: {
          projectId,
          name,
          folderId,
          version,
          versionLabel: `v${version}`,
          originalFileName,
          originalFileSize: upload.fileSize,
          originalStoragePath,
          fileType: normalizedMimeType,
          uploadedBy: isClientUpload ? 'client' : access.user.id,
          uploadedByName: upload.uploadedByName || upload.uploadedByEmail || (isClientUpload ? null : access.user.name || access.user.email),
          status: 'PROCESSING',
          processingProgress: 0,
          duration: 0,
          width: 0,
          height: 0,
        },
      })
      const processTask = await recordDurableTask(tx, 'PROCESS_VIDEO', `process-video:${video.id}`, {
        videoId: video.id, originalStoragePath, projectId,
      })
      const cleanupTask = await recordDurableTask(tx, 'DELETE_STORAGE', `promote-collection:${upload.id}`, {
        paths: [upload.storagePath, ...(upload.thumbnailPath ? [upload.thumbnailPath] : [])],
        directories: [],
      })
      await tx.projectUpload.delete({ where: { id: upload.id } })
      return { video, taskIds: [processTask.id, cleanupTask.id], reusedTranscode: false }
    })

    stagedStoragePath = undefined
    after(async () => {
      await Promise.all(result.taskIds.map(taskId => dispatchDurableTask(taskId)))
    })
    return NextResponse.json({
      videoId: result.video.id,
      videoName: result.video.name,
      folderId: result.video.folderId,
      version: result.video.version,
      versionLabel: result.video.versionLabel,
      uploadId: upload.id,
      transcodeStatus: result.video.status,
      ...(result.reusedTranscode && { reusedTranscode: true }),
    })
  } catch (error) {
    if (stagedStoragePath) {
      await deleteFile(stagedStoragePath).catch(cleanupError => logError('Failed to discard staged promotion file:', cleanupError))
    }
    if (error instanceof TargetConflict) {
      return NextResponse.json({ error: error.message, code: error.code, target: error.target, version: error.version }, { status: 409 })
    }
    if (error instanceof Error) {
      if (error.message === 'PROJECT_NOT_FOUND') {
        return NextResponse.json({ error: 'Project not found.', code: 'PROJECT_NOT_FOUND' }, { status: 404 })
      }
      if (error.message === 'PROJECT_APPROVED') {
        return NextResponse.json({ error: 'Approved projects cannot receive new versions.', code: 'PROJECT_APPROVED' }, { status: 400 })
      }
      if (error.message === 'MAX_REVISIONS') {
        return NextResponse.json({ error: 'The maximum number of revisions has been reached.', code: 'MAX_REVISIONS' }, { status: 400 })
      }
      if (error.message === 'ROLLED_BACK_VERSION_NOT_FOUND' || error.message === 'UPLOAD_CHANGED') {
        return NextResponse.json({ error: 'The collected file is no longer available. Refresh the list and try again.', code: 'COLLECTED_FILE_UNAVAILABLE' }, { status: 409 })
      }
    }
    logError('Failed to promote collected file to video:', error)
    return NextResponse.json({ error: 'Failed to create a video version from this file.' }, { status: 500 })
  }
}
