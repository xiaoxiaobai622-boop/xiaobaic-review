import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { rateLimit } from '@/lib/rate-limit'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError } from '@/lib/logging'
import { currentCoverSelection, prepareVideoCover, releaseVideoCover, systemCover } from '@/lib/video-cover'
import { LIVE_PROJECT } from '@/lib/project-recycle-policy'

export const runtime = 'nodejs'

// POST /api/videos/[id]/assets/[assetId]/set-thumbnail - Set asset as video thumbnail
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; assetId: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const videoMessages = messages?.videos || {}

  const rateLimitResult = await rateLimit(
    request,
    {
      windowMs: 60 * 1000,
      maxRequests: 30,
      message: videoMessages.tooManyThumbnailUpdateRequests || 'Too many thumbnail update requests. Please slow down.',
    },
    'set-asset-thumbnail'
  )
  if (rateLimitResult) return rateLimitResult

  const { id: videoId, assetId } = await params

  try {
    const body = await request.json()
    const action = body.action ?? 'set'
    if (action !== 'set' && action !== 'remove') return NextResponse.json({ error: 'Invalid action' }, { status: 400 })

    const video = await prisma.video.findFirst({
      where: { id: videoId, project: LIVE_PROJECT, status: { not: 'ROLLED_BACK' } },
      select: { id: true, projectId: true, thumbnailPath: true, originalStoragePath: true, project: { select: { teamId: true } } },
    })

    if (!video) {
      return NextResponse.json({ error: videoMessages.videoNotFoundApi || 'Video not found' }, { status: 404 })
    }
    const access = await requireProjectAction(request, video.projectId, 'edit')
    if (access instanceof Response) return access

    const asset = action === 'set' ? await prisma.videoAsset.findUnique({ where: { id: assetId } }) : null
    if (action === 'set' && asset?.videoId !== video.id) {
      return NextResponse.json(
        { error: videoMessages.assetNotFoundForVideo || 'Asset not found or does not belong to this video' },
        { status: 404 }
      )
    }
    const key = asset ? await prepareVideoCover(video, asset) : systemCover(video)
    if (!key) {
      return NextResponse.json(
        { error: videoMessages.invalidThumbnailFileType || 'Select a completed standalone JPEG or PNG image' },
        { status: 400 }
      )
    }

    // Image preparation may overlap deletion, attachment to a comment or
    // another editor selecting a new image. Publish only against our snapshot.
    const selected = await prisma.video.updateMany({
      where: currentCoverSelection(video, asset),
      data: { thumbnailPath: key },
    })
    if (!selected.count) {
      if (asset) await releaseVideoCover({ ...video, thumbnailPath: key })
      return NextResponse.json({ error: 'Cover source changed, reload and retry' }, { status: 409 })
    }
    await releaseVideoCover(video)
    return NextResponse.json({
      success: true,
      message: action === 'remove'
        ? videoMessages.thumbnailReverted || 'Reverted to system-generated thumbnail'
        : videoMessages.thumbnailUpdated || 'Thumbnail updated successfully',
    })
  } catch (error) {
    logError('Error setting asset as thumbnail:', error)
    return NextResponse.json(
      { error: videoMessages.failedToSetThumbnailApi || 'Failed to set thumbnail' },
      { status: 500 }
    )
  }
}
