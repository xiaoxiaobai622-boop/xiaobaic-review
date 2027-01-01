import { visibleVideoAssets } from '@/lib/comment-asset-policy'
import { requireProjectCapability } from '@/lib/team-entitlements'
import { NextRequest, NextResponse } from 'next/server'
import { resetStorageNotices } from '@/lib/team-upload-quota'
import { prisma } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { rateLimit } from '@/lib/rate-limit'
import { getFilePath, deleteFile, isS3Mode, createWebReadableStream } from '@/lib/storage'
import { contentDispositionAttachment } from '@/lib/download-names'
import { sanitizeContentType } from '@/lib/file-validation'
import { reviewObjectResponse } from '@/lib/review-object-response'
import { verifyProjectAccess } from '@/lib/project-access'
import { enforceShareVideoScope } from '@/lib/share-scope'
import { createReadStream } from 'fs'
import fs from 'fs'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError } from '@/lib/logging'
import { isSelectedCover, releaseVideoCover, systemCover } from '@/lib/video-cover'
import { STREAM_HIGH_WATER_MARK_BYTES, parseBoundedRangeHeader } from '@/lib/transfer-tuning'

export const runtime = 'nodejs'




// GET /api/videos/[id]/assets/[assetId] - Download asset
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; assetId: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const videoMessages = messages?.videos || {}

  const { id: videoId, assetId } = await params

  // Rate limiting
  const rateLimitResult = await rateLimit(
    request,
    {
      windowMs: 60 * 1000,
      maxRequests: 30,
  message: videoMessages.tooManyAssetDownloadRequests || 'Too many download requests. Please slow down.',
    },
    'video-asset-download'
  )
  if (rateLimitResult) return rateLimitResult

  try {
    // Get asset with video and project info
    const asset = await prisma.videoAsset.findUnique({
      where: { id: assetId },
      include: {
        video: {
          include: {
            project: true,
          },
        },
      },
    })

    if (!asset || asset.videoId !== videoId) {
  return NextResponse.json({ error: messages?.share?.assetNotFound || 'Asset not found' }, { status: 404 })
    }

    const project = asset.video.project

    // SECURITY: Verify user has access to this project (admin OR valid share session)
    const accessCheck = await verifyProjectAccess(request, project.id, project.sharePassword, project.authMode, {
      allowGuest: false,
      requiredPermission: 'download',
    })
    if (!accessCheck.authorized) {
  return NextResponse.json({ error: videoMessages.unauthorizedApi || 'Unauthorized' }, { status: 403 })
    }

    const scopeDenied = await enforceShareVideoScope(request, project.id, videoId, accessCheck.isAdmin)
    if (scopeDenied) return scopeDenied
    const visible = await prisma.videoAsset.findFirst({
      where: { id: assetId, videoId, uploadCompletedAt: { not: null }, ...visibleVideoAssets(accessCheck.isAdmin, accessCheck.permissions, videoId) },
      select: { id: true },
    })
    if (!visible) return NextResponse.json({ error: 'Asset not found' }, { status: 404 })

    const denied = await requireProjectCapability(project.id, 'asset_download', accessCheck)
    if (denied) return denied
    const displayName = asset.originalFileName || asset.fileName
    if (isS3Mode()) {
      return await reviewObjectResponse(request, asset.storagePath, asset.fileType, displayName)
    }

    // ── Local mode ───────────────────────────────────────────────────────────
    const fullPath = getFilePath(asset.storagePath)
    const stat = await fs.promises.stat(fullPath)
    if (!stat.isFile()) {
  return NextResponse.json({ error: videoMessages.fileNotFound || 'File not found' }, { status: 404 })
    }

    const range = request.headers.get('range')

    if (range) {
      const parsedRange = parseBoundedRangeHeader(range, stat.size, 16 * 1024 * 1024)
      if (!parsedRange) {
        return new NextResponse(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        })
      }

      const { start, end } = parsedRange
      const chunkSize = (end - start) + 1
      const fileStream = createReadStream(fullPath, { start, end, highWaterMark: STREAM_HIGH_WATER_MARK_BYTES })
      const readableStream = createWebReadableStream(fileStream)

      return new NextResponse(readableStream, {
        status: 206,
        headers: {
          'Content-Type': sanitizeContentType(asset.fileType),
          'Content-Disposition': contentDispositionAttachment(displayName),
          'Content-Length': chunkSize.toString(),
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-cache',
        },
      })
    }

    const fileStream = createReadStream(fullPath, { highWaterMark: STREAM_HIGH_WATER_MARK_BYTES })
    const readableStream = createWebReadableStream(fileStream)

    return new NextResponse(readableStream, {
      headers: {
        'Content-Type': sanitizeContentType(asset.fileType),
        'Content-Disposition': contentDispositionAttachment(displayName),
        'Content-Length': stat.size.toString(),
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-cache',
      },
    })
  } catch (error) {
    logError('Error downloading asset:', error)
    return NextResponse.json(
      { error: videoMessages.failedToDownloadAsset || 'Failed to download asset' },
      { status: 500 }
    )
  }
}

// DELETE /api/videos/[id]/assets/[assetId] - Delete asset
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; assetId: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const videoMessages = messages?.videos || {}

  const { id: videoId, assetId } = await params

  // Rate limiting
  const rateLimitResult = await rateLimit(
    request,
    {
      windowMs: 60 * 1000,
      maxRequests: 20,
  message: videoMessages.tooManyAssetDeleteRequests || 'Too many delete requests. Please slow down.',
    },
    'video-asset-delete'
  )
  if (rateLimitResult) return rateLimitResult

  try {
    // Get asset with video info
    const asset = await prisma.videoAsset.findUnique({
      where: { id: assetId },
      include: {
        video: { include: { project: { select: { teamId: true } } } },
      },
    })

    if (!asset || asset.videoId !== videoId) {
  return NextResponse.json({ error: messages?.share?.assetNotFound || 'Asset not found' }, { status: 404 })
    }

    const access = await requireProjectAction(request, asset.video.projectId, 'edit')
    if (access instanceof Response) return access

    if (asset.video.deletedAt) {
      return NextResponse.json(
        { error: 'This video is in the recycle bin. Restore it before deleting its attachments.' },
        { status: 409 },
      )
    }

    // Check if this asset is being used as the video's thumbnail
    const isCurrentThumbnail = isSelectedCover(asset.video, asset)

    // Only delete the physical file if no other assets reference the same storage path
    const sharedCount = await prisma.videoAsset.count({
      where: {
        storagePath: asset.storagePath,
        id: { not: assetId },
      },
    })

    if (sharedCount === 0) {
      await deleteFile(asset.storagePath)
    }

    // Do not revert a different editor's selection while deleting a file.
    await prisma.$transaction(async tx => {
      if (isCurrentThumbnail) await tx.video.updateMany({
        where: { id: videoId, thumbnailPath: asset.video.thumbnailPath },
        data: { thumbnailPath: systemCover(asset.video) },
      })
      await tx.videoAsset.delete({ where: { id: assetId } })
      await resetStorageNotices(tx, asset.video.project.teamId)
    })
    if (isCurrentThumbnail) await releaseVideoCover(asset.video)

    return NextResponse.json({ success: true })
  } catch (error) {
    logError('Error deleting asset:', error)
    return NextResponse.json(
      { error: videoMessages.failedToDeleteAssetApi || 'Failed to delete asset' },
      { status: 500 }
    )
  }
}
