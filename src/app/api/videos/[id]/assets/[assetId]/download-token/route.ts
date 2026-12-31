import { visibleVideoAssets } from '@/lib/comment-asset-policy'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { verifyProjectAccess } from '@/lib/project-access'
import { enforceShareVideoScope } from '@/lib/share-scope'
import { generateVideoAccessToken } from '@/lib/video-access'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError } from '@/lib/logging'
import { requireProjectCapability } from '@/lib/team-entitlements'

/**
 * Generate a temporary download token for asset downloads (admins and share users)
 * This allows using window.open() without loading files into browser memory
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; assetId: string }> }
) {
  try {
    const locale = await getConfiguredLocale().catch(() => 'en')
    const messages = await loadLocaleMessages(locale).catch(() => null)
    const videoMessages = messages?.videos || {}

    const { id: videoId, assetId } = await params
    const body = await request.json().catch(() => null)
    const mode = body?.mode === 'view' ? 'view' : 'download'

    const asset = await prisma.videoAsset.findUnique({
      where: { id: assetId },
      select: {
        videoId: true,
        uploadedBy: true,
        video: {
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
        },
      },
    })

    if (!asset || asset.videoId !== videoId) {
      return NextResponse.json({ error: messages?.share?.assetNotFound || 'Asset not found' }, { status: 404 })
    }

    const project = asset.video.project
    const isClientAsset = asset.uploadedBy === 'client'

    // Inline preview is only for comment attachments, never for project assets
    // that require a download grant.
    if (mode === 'view' && !isClientAsset) {
      return NextResponse.json({ error: videoMessages.unauthorizedApi || 'Unauthorized' }, { status: 403 })
    }

    // Client-uploaded comment attachments only need view-level access ('comment');
    // admin/regular assets need 'download'. Guests are never allowed here.
    const accessCheck = await verifyProjectAccess(
      request,
      project.id,
      project.sharePassword,
      project.authMode,
      {
        allowGuest: false,
        requiredPermission: mode === 'view' ? 'comment' : 'download',
      }
    )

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

    if (mode !== 'view') {
      const planDenied = await requireProjectCapability(project.id, 'asset_download', accessCheck)
      if (planDenied) return planDenied
    }

    // Video access tokens also gate asset downloads. A stable admin session id lets
    // repeated downloads reuse the cached token instead of minting one per click.
    const sessionId = accessCheck.shareTokenSessionId || (accessCheck.isAdmin ? `admin:${project.id}` : `guest:${Date.now()}`)
    const token = await generateVideoAccessToken(videoId, project.id, 'original', request, sessionId, {
      studioUserId: accessCheck.studioUserId,
      assetId,
      permissions: accessCheck.permissions,
      shareId: accessCheck.shareId,
      policyFingerprint: accessCheck.policyFingerprint,
    })

    return NextResponse.json({
      url: `/api/content/${token}?${mode === 'view' ? 'inline=true' : 'download=true'}&assetId=${assetId}`,
    })
  } catch (error) {
    logError('Asset download token generation error:', error)
    const locale = await getConfiguredLocale().catch(() => 'en')
    const messages = await loadLocaleMessages(locale).catch(() => null)
    const videoMessages = messages?.videos || {}
    return NextResponse.json(
      { error: videoMessages.failedToGenerateDownloadLink || 'Failed to generate download link' },
      { status: 500 }
    )
  }
}
