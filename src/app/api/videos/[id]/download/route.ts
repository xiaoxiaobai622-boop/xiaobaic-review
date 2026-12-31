import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getFilePath, getVideoContentType, isS3Mode, createWebReadableStream } from '@/lib/storage'
import { contentDispositionAttachment } from '@/lib/download-names'
import { reviewObjectResponse } from '@/lib/review-object-response'
import { verifyProjectAccess } from '@/lib/project-access'
import { enforceShareVideoScope } from '@/lib/share-scope'
import { rateLimit } from '@/lib/rate-limit'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import fs, { createReadStream } from 'fs'
import { logError } from '@/lib/logging'
import { STREAM_HIGH_WATER_MARK_BYTES, parseDownloadRangeHeader } from '@/lib/transfer-tuning'
import { requireProjectCapability } from '@/lib/team-entitlements'

export const runtime = 'nodejs'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const videoMessages = messages?.videos || {}

  // Rate limiting: 30 downloads per minute
  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 30,
    message: videoMessages.tooManyDirectDownloadRequests || 'Too many download requests. Please slow down.'
  }, 'video-download')

  if (rateLimitResult) {
    return rateLimitResult
  }

  try {
    const { id } = await params

    // Get video metadata
    const video = await prisma.video.findUnique({
      where: { id },
      include: { project: true },
    })

    if (!video) {
      return NextResponse.json({ error: videoMessages.videoNotFoundApi || 'Video not found' }, { status: 404 })
    }

    // SECURITY: Verify user has access to this project (admin OR valid share session)
    const accessCheck = await verifyProjectAccess(request, video.project.id, video.project.sharePassword, video.project.authMode, {
      allowGuest: false,
      requiredPermission: 'download',
    })
    if (!accessCheck.authorized) {
      return NextResponse.json({ error: videoMessages.unauthorizedApi || 'Unauthorized' }, { status: 403 })
    }

    const scopeDenied = await enforceShareVideoScope(request, video.project.id, id, accessCheck.isAdmin)
    if (scopeDenied) return scopeDenied

    const planDenied = await requireProjectCapability(video.project.id, 'asset_download', accessCheck)
    if (planDenied) return planDenied

    // Choose safest available file based on role
    let filePath: string | null = null
    if (accessCheck.isAdmin) {
      filePath = video.originalStoragePath || video.preview1080Path || video.preview720Path || null
    } else {
      filePath = video.originalStoragePath || null
    }

    if (!filePath) {
      return NextResponse.json({ error: videoMessages.fileNotFound || 'File not found' }, { status: 404 })
    }

    // Use the original filename from the database, guard against missing values
    const originalFilename = video.originalFileName || 'video.mp4'
    const contentType = getVideoContentType(originalFilename)

    if (isS3Mode()) {
      return await reviewObjectResponse(request, filePath, contentType, originalFilename)
    }

    // Get the full file path
    const fullPath = getFilePath(filePath)

    // Check if file exists and get stats
    const stat = await fs.promises.stat(fullPath)
    if (!stat.isFile()) {
      return NextResponse.json({ error: videoMessages.fileNotFound || 'File not found' }, { status: 404 })
    }

    const range = request.headers.get('range')

    if (range) {
      // Honor the requested range as-is. Open-ended (bytes=0-) → full file —
      // capping it forced download managers into many round-trips.
      const parsedRange = parseDownloadRangeHeader(range, stat.size)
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
          'Content-Type': contentType,
          'Content-Disposition': contentDispositionAttachment(originalFilename),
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
        'Content-Type': contentType,
        'Content-Disposition': contentDispositionAttachment(originalFilename),
        'Content-Length': stat.size.toString(),
        'Accept-Ranges': 'bytes',
        // Security headers
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-cache',
      },
    })
  } catch (error) {
    logError('Download error:', error)
    return NextResponse.json(
      { error: videoMessages.failedToDownloadVideoFile || 'Failed to download file' },
      { status: 500 }
    )
  }
}
