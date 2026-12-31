import { currentStudioMediaGrant, type StudioMediaGrant } from '@/lib/studio-media-grant'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { rateLimit } from '@/lib/rate-limit'
import { getFilePath, getVideoProbeSource, isS3Mode, createWebReadableStream, downloadFile } from '@/lib/storage'
import { extractVideoPreviewFrame } from '@/lib/ffmpeg'
import { isVideoUpload } from '@/lib/overwrite-plan'
import { contentDispositionAttachment } from '@/lib/download-names'
import { sanitizeContentType } from '@/lib/file-validation'
import { reviewObjectResponse } from '@/lib/review-object-response'
import { getRedis, consumeTokenAtomically } from '@/lib/redis'
import { getClientIpAddress } from '@/lib/utils'
import { createReadStream, promises as fs } from 'fs'
import { parseDownloadRangeHeader } from '@/lib/transfer-tuning'
import { posix } from 'path'
import { logError } from '@/lib/logging'
import { requireProjectCapability } from '@/lib/team-entitlements'
import crypto from 'crypto'

export const runtime = 'nodejs'

const pendingFrames = new Map<string, Promise<Buffer>>()
const MAX_CONCURRENT_FRAMES = 4
const inlineHeaders = {
  'Content-Disposition': 'inline',
  'Cache-Control': 'private, no-store',
  'Vary': 'Authorization, X-Team-Id',
  'X-Content-Type-Options': 'nosniff',
}

// GET /api/projects/[id]/project-uploads/[uploadId]/download
//
// Two auth paths:
//  1. ?dlt=<token>  — single-use token from /download-token, allows the
//     admin browser to navigate directly via <a href download> so the
//     native save dialog appears immediately (no fetch-into-blob detour).
//  2. Authorization: Bearer <admin>  — for direct API consumers.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; uploadId: string }> }
) {
  const url = new URL(request.url)
  const dlt = url.searchParams.get('dlt')
  // inline=1: serve through the server with inline disposition (admin previews
  // via fetch+blob — a presigned-URL redirect would fail on CORS)
  // thumb=1: serve the saved thumbnail or a frame from the original video
  const inline = url.searchParams.get('inline') === '1'
  const thumb = url.searchParams.get('thumb') === '1'

  const { id: projectId, uploadId } = await params

  if (dlt) {
    // Token path — verify token then stream. Same rate limit applies.
    const rl = await rateLimit(request, {
      windowMs: 60 * 1000,
      maxRequests: 30,
      message: 'Too many requests. Please slow down.',
    }, 'project-uploads-download-tok')
    if (rl) return rl

    const redis = getRedis()
    const tokenKey = `project_upload_dl:${dlt}`
    const raw = await redis.get(tokenKey)
    if (!raw) {
      return NextResponse.json({ error: 'Invalid or expired download link' }, { status: 403 })
    }
    let payload: StudioMediaGrant & { projectId?: string; uploadId?: string; ipAddress?: string; userAgentHash?: string }
    try { payload = JSON.parse(raw) } catch { payload = {} }

    if (payload.projectId !== projectId || payload.uploadId !== uploadId) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    const requestIp = getClientIpAddress(request)
    const requestUaHash = crypto
      .createHash('sha256')
      .update(request.headers.get('user-agent') || 'unknown')
      .digest('hex')
    if (payload.ipAddress !== requestIp || payload.userAgentHash !== requestUaHash) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    if (!await currentStudioMediaGrant(payload, projectId, 'share')) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    const consumed = await consumeTokenAtomically(redis, tokenKey, raw)
    if (!consumed) {
      return NextResponse.json({ error: 'Invalid or expired download link' }, { status: 403 })
    }
  } else {
    // Bearer path
    const access = await requireProjectAction(request, projectId, 'share')
    if (access instanceof Response) return access

    const rl = await rateLimit(request, {
      windowMs: 60 * 1000,
      maxRequests: 30,
      message: 'Too many requests. Please slow down.',
    }, 'project-uploads-download')
    if (rl) return rl
  }

  try {
    const upload = await prisma.projectUpload.findFirst({
      where: { id: uploadId, projectId },
      select: {
        id: true,
        fileName: true,
        originalFileName: true,
        fileSize: true,
        fileType: true,
        storagePath: true,
        thumbnailPath: true,
        uploadCompletedAt: true,
      },
    })

    if (!upload?.uploadCompletedAt) {
      return NextResponse.json({ error: 'Upload not found' }, { status: 404 })
    }

    const rawFileName = upload.originalFileName || upload.fileName

    // Disposition is not an access grant. Only a separately stored thumbnail
    // or a generated frame is a preview. Never serve the upload as its own thumbnail.
    const preview = inline && thumb && !dlt
    if (!preview) {
      const planDenied = await requireProjectCapability(projectId, 'asset_download', 'studio')
      if (planDenied) return planDenied
    }

    if (inline && thumb) {
      if (upload.thumbnailPath && posix.normalize(upload.thumbnailPath) === posix.normalize(upload.storagePath)) {
        return NextResponse.json({ error: 'No thumbnail available' }, { status: 404 })
      }
      if (!upload.thumbnailPath) {
        if (dlt || !isVideoUpload({ fileName: rawFileName, fileType: upload.fileType })) {
          return NextResponse.json({ error: 'No thumbnail available' }, { status: 404 })
        }

        let frame = pendingFrames.get(uploadId)
        if (!frame) {
          if (pendingFrames.size >= MAX_CONCURRENT_FRAMES) {
            return NextResponse.json({ error: 'Preview temporarily unavailable' }, { status: 503, headers: { 'Retry-After': '1' } })
          }
          frame = getVideoProbeSource(upload.storagePath)
            .then(source => extractVideoPreviewFrame(source, isS3Mode()))
            .finally(() => pendingFrames.delete(uploadId))
          pendingFrames.set(uploadId, frame)
        }
        try {
          return new NextResponse(new Uint8Array(await frame), {
            headers: { ...inlineHeaders, 'Content-Type': 'image/jpeg' },
          })
        } catch {
          return NextResponse.json({ error: 'No thumbnail available' }, { status: 404 })
        }
      }
      const thumbBody = request.method === 'HEAD' ? null : createWebReadableStream(await downloadFile(upload.thumbnailPath))
      return new NextResponse(thumbBody, { headers: { ...inlineHeaders, 'Content-Type': 'image/webp' } })
    }

    const disposition = contentDispositionAttachment(rawFileName).replace(/^attachment/, inline ? 'inline' : 'attachment')
    if (isS3Mode()) {
      const response = await reviewObjectResponse(request, upload.storagePath, upload.fileType || 'application/octet-stream', rawFileName)
      if (response.ok) response.headers.set('Content-Disposition', disposition)
      return response
    }

    const filePath = getFilePath(upload.storagePath)

    const stat = await fs.stat(filePath).catch(() => null)
    if (!stat?.isFile()) {
      return NextResponse.json({ error: 'File not found on disk' }, { status: 404 })
    }

    const range = request.headers.get('range')
    const slice = range ? parseDownloadRangeHeader(range, stat.size) : undefined
    const headers = new Headers({
      'Content-Type': sanitizeContentType(upload.fileType || 'application/octet-stream'),
      'Content-Disposition': disposition,
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    if (range && (!slice || !stat.size)) {
      headers.set('Content-Range', `bytes */${stat.size}`)
      return new NextResponse(null, { status: 416, headers })
    }
    if (slice) headers.set('Content-Range', `bytes ${slice.start}-${slice.end}/${stat.size}`)
    headers.set('Content-Length', String(slice ? slice.end - slice.start + 1 : stat.size))
    const body = request.method === 'HEAD' ? null : createWebReadableStream(createReadStream(filePath, slice || undefined))
    return new NextResponse(body, { status: slice ? 206 : 200, headers })
  } catch (error) {
    logError('Error downloading project upload:', error)
    return NextResponse.json({ error: 'Failed to download file' }, { status: 500 })
  }
}
