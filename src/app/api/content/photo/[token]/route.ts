import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { downloadFile } from '@/lib/storage'
import { contentDispositionAttachment } from '@/lib/download-names'
import { canDownloadMedia } from '@/lib/download-permission'
import { isInvalidFileType, sanitizeContentType } from '@/lib/file-validation'
import { rateLimit } from '@/lib/rate-limit'
import { verifyPhotoAccessToken, photoTokenWhere, trackPhotoDownload } from '@/lib/photo-access'
import { getSecuritySettings } from '@/lib/video-access'
import { Readable } from 'stream'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError } from '@/lib/logging'
import { requireProjectCapability } from '@/lib/team-entitlements'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Photo content delivery - streams thumbnails and originals with
 * album-token authentication (mirrors /api/content/[token] for videos).
 *
 * Query params:
 * - photoId: photo to serve (must belong to the token's album)
 * - variant: 'thumb' (default) or 'full'
 * - download: 'true' to force attachment (requires download permission)
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const locale = await getConfiguredLocale().catch(() => 'en')
    const messages = await loadLocaleMessages(locale).catch(() => null)
    const photoMessages = messages?.photos || {}

    const { token } = await params
    const { searchParams } = new URL(request.url)
    const photoId = searchParams.get('photoId')
    const variant = searchParams.get('variant') ?? 'thumb'
    const isDownload = searchParams.get('download') === 'true'

    const securitySettings = await getSecuritySettings()

    const rateLimitResult = await rateLimit(request, {
      windowMs: 60 * 1000,
      maxRequests: securitySettings.ipRateLimit,
      message: photoMessages.tooManyRequests || 'Too many requests. Please slow down.',
    }, 'photo-content-ip')
    if (rateLimitResult) return rateLimitResult

    if (!photoId) {
      return NextResponse.json({ error: photoMessages.photoNotFound || 'Photo not found' }, { status: 400 })
    }

    const verifiedToken = await verifyPhotoAccessToken(token, request)
    if (!verifiedToken) {
      return NextResponse.json({ error: photoMessages.accessDenied || 'Access denied' }, { status: 403 })
    }

    const where = await photoTokenWhere(verifiedToken, isDownload ? 'download' : 'view')
    const photo = where ? await prisma.photo.findFirst({
      where: { AND: [where, { id: photoId }] },
      include: { project: { select: { allowPhotoDownload: true, hideFeedback: true } } },
    }) : null

    if (!photo) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    if (isDownload && (!photo.project.allowPhotoDownload || verifiedToken.isGuest || !canDownloadMedia(verifiedToken))) {
      return NextResponse.json({ error: photoMessages.downloadsNotAllowed || 'Photo downloads are not allowed' }, { status: 403 })
    }
    if (isDownload) {
      const planDenied = await requireProjectCapability(verifiedToken.projectId, 'asset_download', verifiedToken)
      if (planDenied) return planDenied
    }

    const assetId = searchParams.get('assetId')
    if (assetId) {
      if (!isDownload) return NextResponse.json({ error: 'Access denied' }, { status: 403 })
      const asset = await prisma.photoAsset.findFirst({
        where: {
          id: assetId, photoId: photo.id, uploadCompletedAt: { not: null },
          OR: [
            { commentId: null, uploadedBySessionId: null },
            { comment: verifiedToken.isAdmin ? { photoId: photo.id } : {
              photoId: photo.id, visibility: 'PUBLIC', OR: [{ parentId: null }, { parent: { visibility: 'PUBLIC' } }],
            } },
          ],
        },
      })
      if (!asset || (asset.commentId && !verifiedToken.isAdmin && (!verifiedToken.permissions.includes('comment') || photo.project.hideFeedback))) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 })
      }
      return new NextResponse(Readable.toWeb(await downloadFile(asset.storagePath)) as ReadableStream, { headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': asset.fileSize.toString(),
        'Content-Disposition': contentDispositionAttachment(asset.originalFileName || asset.fileName),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      } })
    }

    // A photo the worker proved undecodable has no rendition and its original
    // bytes will not render either — serving them only produces a broken image.
    // Downloads still work: the file is there, it just isn't a picture.
    if (!isDownload && isInvalidFileType(photo.fileType)) {
      return NextResponse.json(
        { error: photoMessages.photoUnpreviewable || 'Photo cannot be previewed' },
        { status: 404 }
      )
    }

    // Viewing serves worker-generated webp renditions (thumb or preview) —
    // originals can be 25-90 MB and are only streamed for explicit downloads.
    // A legacy photo without a preview uses its existing WebP thumbnail.
    const useThumb = variant === 'thumb' && !isDownload
    const filePath = isDownload
      ? photo.storagePath
      : useThumb
        ? photo.thumbnailPath
        : photo.previewPath || photo.thumbnailPath

    if (!filePath) {
      return NextResponse.json({ error: photoMessages.photoNotFound || 'Photo not found' }, { status: 404 })
    }

    // Track single-photo downloads fire-and-forget (viewing is not tracked)
    if (isDownload) {
      void trackPhotoDownload({
        projectId: verifiedToken.projectId,
        albumId: photo.albumId ?? undefined,
        photoIds: [photo.id],
        isAdmin: verifiedToken.isAdmin,
      }).catch(() => {})
    }

    const fileStream = await downloadFile(filePath)
    const webStream = Readable.toWeb(fileStream as Readable) as ReadableStream

    const servingWebp = !isDownload
    const headers: Record<string, string> = {
      // photo.fileType carries the 'INVALID - …' marker for rejected uploads,
      // which is not a legal Content-Type — sanitizeContentType degrades it.
      'Content-Type': servingWebp ? 'image/webp' : sanitizeContentType(photo.fileType),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    }

    // Content-Length is only known for the original file
    if (filePath === photo.storagePath) {
      headers['Content-Length'] = photo.fileSize.toString()
    }

    if (isDownload) {
      headers['Content-Disposition'] = contentDispositionAttachment(photo.originalFileName || photo.fileName)
    } else {
      headers['Content-Disposition'] = 'inline'
    }

    return new NextResponse(webStream, { headers })
  } catch (error) {
    logError('[PHOTO CONTENT] Error streaming photo:', error)
    return NextResponse.json({ error: 'Failed to load photo' }, { status: 500 })
  }
}
