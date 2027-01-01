import { NextRequest, NextResponse } from 'next/server'
import { prisma, INCLUDE_DELETED } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { rateLimit } from '@/lib/rate-limit'
import { logError } from '@/lib/logging'
import { derivedPreviewPaths, parentDirectory } from '@/lib/video-storage-paths'
import { retainSharedPreviews } from '@/lib/project-deletion'
import { lockTeamStorage } from '@/lib/team-upload-quota'
import { createRecycleBinItem } from '@/lib/recycle-bin'

export const runtime = 'nodejs'

// GET /api/projects/[id]/project-uploads — admin lists all client uploads for a project
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 60,
    message: 'Too many requests. Please slow down.',
  }, 'project-uploads-list')
  if (rateLimitResult) return rateLimitResult

  try {
    const { id: projectId } = await params
    const access = await requireProjectAction(request, projectId, 'share')
    if (access instanceof Response) return access

    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true },
    })

    if (!project) {
      return NextResponse.json({ error: 'Project not found' }, { status: 404 })
    }

    const uploads = await prisma.projectUpload.findMany({
      where: { projectId, uploadCompletedAt: { not: null } },
      orderBy: { createdAt: 'desc' },
    })

    const serialized = uploads.map((u) => ({
      id: u.id,
      fileName: u.originalFileName || u.fileName,
      fileSize: u.fileSize.toString(),
      fileType: u.fileType,
      category: u.category,
      hasThumbnail: !!u.thumbnailPath,
      uploadedByName: u.uploadedByName,
      uploadedByEmail: u.uploadedByEmail,
      transcodeStatus: u.transcodeStatus,
      transcodeProgress: u.transcodeProgress,
      transcodeError: u.transcodeError,
      sourceVideoId: u.sourceVideoId,
      createdAt: u.createdAt,
    }))

    return NextResponse.json({ uploads: serialized })
  } catch (error) {
    logError('Error fetching project uploads:', error)
    return NextResponse.json({ error: 'Failed to fetch uploads' }, { status: 500 })
  }
}

// DELETE /api/projects/[id]/project-uploads?uploadId=xxx — admin deletes a project upload
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 30,
    message: 'Too many requests. Please slow down.',
  }, 'project-uploads-delete')
  if (rateLimitResult) return rateLimitResult

  try {
    const { id: projectId } = await params
    const access = await requireProjectAction(request, projectId, 'share')
    if (access instanceof Response) return access
    const { searchParams } = new URL(request.url)
    const uploadId = searchParams.get('uploadId') ?? ''

    const upload = await prisma.projectUpload.findFirst({
      where: { id: uploadId, projectId },
      select: {
        id: true,
        fileName: true,
        originalFileName: true,
        storagePath: true,
        fileSize: true,
        thumbnailPath: true,
        sourceVideo: {
          include: { assets: true },
        },
      },
    })

    if (!upload) {
      return NextResponse.json({ error: 'Upload not found' }, { status: 404 })
    }

    // Deleting a rolled-back collection item is the explicit hard-delete
    // action. Until this point, both the original and previews are retained so
    // the version can be restored without transcoding.
    const storageObjects = [{ path: upload.storagePath, bytes: upload.fileSize.toString() }]
    if (upload.sourceVideo) {
      if (upload.sourceVideo.status !== 'ROLLED_BACK') {
        return NextResponse.json({ error: 'This retained video version is still active.' }, { status: 409 })
      }

      const video = upload.sourceVideo
      const cleanupPaths = [
        video.originalStoragePath,
        video.preview2160Path,
        video.preview1080Path,
        video.preview720Path,
        video.hlsPath,
        video.cleanPreview2160Path,
        video.cleanPreview1080Path,
        video.cleanPreview720Path,
        video.sourceQualityPath,
      ].filter((value): value is string => Boolean(value))

      for (const asset of video.assets) {
        const sharedCount = await prisma.videoAsset.count({
          where: { storagePath: asset.storagePath, id: { not: asset.id } },
        })
        if (sharedCount === 0) {
          cleanupPaths.push(asset.storagePath)
          if (asset.uploadCompletedAt) storageObjects.push({ path: asset.storagePath, bytes: asset.fileSize.toString() })
        }
      }

      if (video.thumbnailPath) {
        const [sharedAssetCount, sharedVideoCount, sharedUploadCount] = await Promise.all([
          prisma.videoAsset.count({ where: { storagePath: video.thumbnailPath, videoId: { not: video.id } } }),
          prisma.video.count({ where: { thumbnailPath: video.thumbnailPath, id: { not: video.id }, deletedAt: INCLUDE_DELETED } }),
          prisma.projectUpload.count({ where: { thumbnailPath: video.thumbnailPath, id: { not: upload.id } } }),
        ])
        if (sharedAssetCount === 0 && sharedVideoCount === 0 && sharedUploadCount === 0) {
          cleanupPaths.push(video.thumbnailPath)
        }
      }

      await prisma.$transaction(async (tx) => {
        const owner = await tx.project.findUniqueOrThrow({
          where: { id: projectId }, select: { teamId: true, applyPreviewLut: true, watermarkEnabled: true },
        })
        await lockTeamStorage(tx, owner.teamId)
        await retainSharedPreviews(tx, owner, [video])
        const hls = parentDirectory(video.hlsPath)
        await createRecycleBinItem(tx, projectId, {
          itemType: 'PROJECT_UPLOAD',
          itemName: video.originalFileName || upload.id,
          metadata: { storageObjects, uploadId: upload.id, videoId: video.id },
          paths: [...new Set([...cleanupPaths, ...derivedPreviewPaths(video)])],
          directories: hls ? [hls] : [],
        })
        await tx.projectUpload.delete({ where: { id: upload.id } })
        await tx.video.delete({ where: { id: video.id } })
      })
      return NextResponse.json({ success: true, deletedRetainedVersion: true })
    }

    const referencedVideoCount = await prisma.video.count({
      // A binned version counts: it can be restored, and its original is this file.
      where: { originalStoragePath: upload.storagePath, deletedAt: INCLUDE_DELETED },
    })
    if (referencedVideoCount > 0) {
      return NextResponse.json(
        { error: 'This collected file is still used as a video original. Delete the video version first.' },
        { status: 409 }
      )
    }

    await prisma.$transaction(async (tx) => {
      await createRecycleBinItem(tx, projectId, {
        itemType: 'PROJECT_UPLOAD',
        itemName: upload.originalFileName || upload.fileName,
        metadata: { storageObjects, uploadId: upload.id },
        paths: [upload.storagePath, upload.thumbnailPath].filter((value): value is string => Boolean(value)),
      })
      await tx.projectUpload.delete({ where: { id: upload.id } })
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    logError('Error deleting project upload:', error)
    return NextResponse.json({ error: 'Failed to delete upload' }, { status: 500 })
  }
}
