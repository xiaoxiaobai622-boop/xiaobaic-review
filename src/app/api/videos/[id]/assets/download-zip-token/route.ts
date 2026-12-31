import { ordinaryVideoAsset } from '@/lib/comment-asset-policy'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyProjectAccess } from '@/lib/project-access'
import { enforceShareVideoScope } from '@/lib/share-scope'
import { rateLimit } from '@/lib/rate-limit'
import { getRedis } from '@/lib/redis'
import { getClientIpAddress } from '@/lib/utils'
import crypto from 'crypto'
import { z } from 'zod'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError } from '@/lib/logging'
import { requireProjectCapability } from '@/lib/team-entitlements'

export const runtime = 'nodejs'

const downloadZipTokenSchema = z.object({
  assetIds: z.array(z.string().min(1)).min(1, 'No assets selected').max(50, 'Too many assets requested'),
  includeVideo: z.boolean().optional(),
})

/**
 * Generate a temporary download token for ZIP downloads
 * This allows using window.open() for non-blocking downloads
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const videoMessages = messages?.videos || {}

  const { id: videoId } = await params

  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 10,
    message: videoMessages.tooManyAssetZipTokenRequests || 'Too many asset download requests. Please slow down.',
  }, `asset-zip-token:${videoId}`)
  if (rateLimitResult) return rateLimitResult

  try {
    const body = await request.json()
    const parsed = downloadZipTokenSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }
    const { assetIds, includeVideo } = parsed.data

    const video = await prisma.video.findUnique({
      where: { id: videoId },
      select: {
        approved: true,
        project: {
          select: {
            id: true,
            sharePassword: true,
            authMode: true,
            allowAssetDownload: true,
          },
        },
      },
    })

    if (!video) {
      return NextResponse.json({ error: videoMessages.videoNotFoundApi || 'Video not found' }, { status: 404 })
    }

    const project = video.project

    const accessCheck = await verifyProjectAccess(
      request,
      project.id,
      project.sharePassword,
      project.authMode,
      {
        allowGuest: false,
        requiredPermission: 'download',
      }
    )

    if (!accessCheck.authorized) {
      return NextResponse.json({ error: videoMessages.unauthorizedApi || 'Unauthorized' }, { status: 403 })
    }

    const scopeDenied = await enforceShareVideoScope(request, project.id, videoId, accessCheck.isAdmin)
    if (scopeDenied) return scopeDenied

    const planDenied = await requireProjectCapability(project.id, 'asset_download', accessCheck)
    if (planDenied) return planDenied

    // Every requested asset must belong to this video and be fully uploaded.
    const assets = await prisma.videoAsset.findMany({
      where: {
        ...ordinaryVideoAsset,
        id: { in: assetIds },
        videoId,
      },
      select: { id: true },
    })

    if (assets.length === 0) {
      return NextResponse.json({ error: messages?.share?.noValidAssetsFound || 'No valid assets found' }, { status: 404 })
    }

    if (assets.length !== assetIds.length) {
      return NextResponse.json({ error: videoMessages.someAssetsInvalid || 'Some assets are invalid' }, { status: 400 })
    }

    const token = crypto.randomBytes(32).toString('base64url')

    const redis = getRedis()
    // Stable admin session id so repeated downloads reuse the cached token
    const sessionId = accessCheck.shareTokenSessionId || (accessCheck.isAdmin ? `admin:${project.id}` : `guest:${Date.now()}`)
    const ipAddress = getClientIpAddress(request)
    const userAgentHash = crypto
      .createHash('sha256')
      .update(request.headers.get('user-agent') || 'unknown')
      .digest('hex')

    const tokenData = {
      videoId,
      projectId: project.id,
      assetIds,
      includeVideo: includeVideo || false,
      sessionId,
      ipAddress,
      userAgentHash,
      createdAt: Date.now(),
      studioUserId: accessCheck.studioUserId,
      isAdmin: accessCheck.isAdmin || false,
      shareId: accessCheck.shareId,
      policyFingerprint: accessCheck.policyFingerprint,
    }

    await redis.setex(
      `zip_download:${token}`,
      15 * 60, // 15 minutes
      JSON.stringify(tokenData)
    )

    return NextResponse.json({
      url: `/api/content/zip/${token}`,
    })
  } catch (error) {
    logError('ZIP download token generation error:', error)
    return NextResponse.json(
      { error: videoMessages.failedToGenerateDownloadLink || 'Failed to generate download link' },
      { status: 500 }
    )
  }
}
