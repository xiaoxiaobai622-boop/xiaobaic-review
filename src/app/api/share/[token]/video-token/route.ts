import { canIssueHls } from '@/lib/plan-hls'
import { previewSelection, resolvePlanPreview } from '@/lib/resolve-plan-preview'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getShareAuth } from '@/lib/auth'
import { verifyProjectAccess } from '@/lib/project-access'
import { logError } from '@/lib/logging'
import { generateVideoAccessToken } from '@/lib/video-access'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { resolveShareMetadata, isShareLinkActive, isVideoInShareScope, linkPermissions } from '@/lib/share-links'
import { SHARE_ERROR_CODES } from '@/lib/share-error-codes'
import { logShareDenial, requestEndpoint } from '@/lib/share-auth'
import { isSourceQualityPlaybackEnabled } from '@/lib/settings'
import { trackSourceQualityEvent } from '@/lib/source-quality-analytics'
import { canPlaySourceQuality } from '@/lib/video-playback'
import { isLocal1080AllowedForDimensions } from '@/lib/playback-quality'
import { getProjectTeamEntitlements, planEntitlementDeniedResponse } from '@/lib/team-entitlements'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SHARE_ALLOWED_QUALITIES = new Set(['thumbnail', 'hls', '720p', '1080p', 'source', 'original'])

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const shareMessages = messages?.share
  const url = new URL(request.url)
  const videoId = url.searchParams.get('videoId')
  const quality = url.searchParams.get('quality') || '720p'
  // A stream URL that the server already refused must not be handed back from
  // the mint cache. Recovery asks for a genuinely fresh token.
  const force = url.searchParams.get('force') === '1'

  if (!videoId) {
    return NextResponse.json({ error: shareMessages?.videoIdRequired || 'videoId is required' }, { status: 400 })
  }
  if (!SHARE_ALLOWED_QUALITIES.has(quality)) {
    return NextResponse.json({ error: 'Unsupported quality' }, { status: 400 })
  }

  const shareAuth = await getShareAuth(request)
  if (shareAuth.failure) {
    return NextResponse.json({ error: shareAuth.failure.message, code: shareAuth.failure.code }, { status: 401 })
  }
  const shareContext = shareAuth.payload
  if (!shareContext) {
    return NextResponse.json(
      { error: shareMessages?.unauthorized || 'Unauthorized', code: SHARE_ERROR_CODES.AUTH_REQUIRED },
      { status: 401 },
    )
  }

  const resolved = await resolveShareMetadata(token)
  if (resolved.policy && !isShareLinkActive(resolved.policy)) {
    return NextResponse.json({ error: 'Share link is no longer active', code: SHARE_ERROR_CODES.LINK_INACTIVE }, { status: 410 })
  }
  const project = resolved.project ? {
    id: resolved.project.id,
    slug: resolved.project.slug,
    sharePassword: resolved.policy?.sharePassword ?? resolved.project.sharePassword,
    authMode: resolved.policy?.authMode ?? resolved.project.authMode,
  } : null

  if (!project || shareContext.projectId !== project.id || shareContext.shareId !== token) {
    logShareDenial({ shareToken: shareContext.shareId, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.SCOPE_DENIED })
    return NextResponse.json({ error: shareMessages?.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.SCOPE_DENIED }, { status: 403 })
  }

  const accessCheck = await verifyProjectAccess(request, project.id, project.sharePassword, project.authMode, {
    requiredPermission: quality === 'original' || quality === 'source' ? 'download' : 'view',
  })
  if (!accessCheck.authorized) return accessCheck.errorResponse || NextResponse.json({ error: shareMessages?.accessDenied || 'Access denied' }, { status: 403 })

  const video = await prisma.video.findUnique({
    where: { id: videoId, status: { not: 'ROLLED_BACK' } },
    select: {
      ...previewSelection,
      projectId: true,
      thumbnailPath: true,
      name: true,
      folderId: true,
      originalFileName: true,
      codec: true,
      sourceQualityError: true,
    },
  })

  if (!video || video.projectId !== project.id) {
    return NextResponse.json({ error: shareMessages?.videoNotFound || 'Video not found' }, { status: 404 })
  }

  if (!(await isVideoInShareScope(resolved.policy, project.id, video))) {
    return NextResponse.json({ error: shareMessages?.accessDenied || 'Access denied' }, { status: 403 })
  }

  if (quality === 'hls') {
    const team = await getProjectTeamEntitlements(project.id)
    if (!team || !await canIssueHls(video.hlsPath, team.canPlay1080p)) {
      return NextResponse.json({ error: '当前没有可用的合规预览', code: 'HLS_PREVIEW_UNAVAILABLE' }, { status: 403 })
    }
  }

  if (quality === '1080p' || quality === 'source' || quality === 'original') {
    const entitlements = await getProjectTeamEntitlements(project.id)
    if (quality === '1080p' && entitlements && !entitlements.canPlay1080p) {
      return planEntitlementDeniedResponse('hd_1080_playback', {
        teamId: entitlements.teamId,
        currentPlan: entitlements.displayPlan,
      })
    }
    if (quality === '1080p' && !isLocal1080AllowedForDimensions(video.width, video.height)) {
      return NextResponse.json(
        { error: '1080P rendition is unavailable for this video resolution', code: 'QUALITY_UNAVAILABLE' },
        { status: 403 }
      )
    }
    if (quality === 'source' && entitlements && !entitlements.canPlaySourceQuality) {
      return planEntitlementDeniedResponse('source_quality_playback', {
        teamId: entitlements.teamId,
        currentPlan: entitlements.displayPlan,
      })
    }
    if (quality === 'original' && entitlements && !entitlements.canDownloadAssets) {
      return planEntitlementDeniedResponse('asset_download', {
        teamId: entitlements.teamId,
        currentPlan: entitlements.displayPlan,
      })
    }
  }

  if ((quality === '1080p' || quality === '720p') && !await resolvePlanPreview(video, quality, true)) {
    return NextResponse.json({ error: '预览尚未就绪，请稍后重试', code: 'PREVIEW_NOT_READY' }, { status: 409 })
  }

  if (quality === 'original' && !accessCheck.isAdmin && accessCheck.isGuest) {
    logShareDenial({ shareToken: shareContext.shareId, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.PERMISSION_DENIED })
    return NextResponse.json({ error: shareMessages?.originalQualityUnavailable || 'Original quality unavailable', code: SHARE_ERROR_CODES.PERMISSION_DENIED }, { status: 403 })
  }

  if (quality === 'source') {
    if (!accessCheck.isAdmin && (accessCheck.isGuest || !video.approved)) {
      logShareDenial({ shareToken: shareContext.shareId, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.PERMISSION_DENIED })
      return NextResponse.json(
        { error: shareMessages?.sourceQualityUnavailable || 'Source quality unavailable', code: SHARE_ERROR_CODES.PERMISSION_DENIED },
        { status: 403 },
      )
    }
    const enabled = await isSourceQualityPlaybackEnabled()
    if (!enabled || !canPlaySourceQuality(video)) {
      return NextResponse.json(
        { error: shareMessages?.sourceQualityUnavailable || 'Source quality unavailable', code: SHARE_ERROR_CODES.PERMISSION_DENIED },
        { status: 403 },
      )
    }
  }

  const sessionId = shareContext.sessionId || `share:${project.id}:${token}`

  try {
    const tokenValue = await generateVideoAccessToken(
      video.id,
      project.id,
      quality,
      request,
      sessionId,
      {
        shareId: token,
        playbackChain: ['720p', '1080p', 'source'].includes(quality)
          ? shareContext.playbackChain : undefined,
        policyFingerprint: shareContext.policyFingerprint,
        permissions: linkPermissions(resolved.policy),
        sourceQualityAllowed: quality === 'source',
        skipCacheCheck: quality === 'source' || force ? true : undefined,
      }
    )

    if (quality === 'source') {
      void trackSourceQualityEvent({
        eventType: 'SOURCE_QUALITY_TOKEN',
        videoId: video.id,
        projectId: project.id,
      }).catch(() => {})
    }

    return NextResponse.json({ token: tokenValue })
  } catch (error) {
    logError(`[SHARE] Failed to generate video token (videoId=${videoId}, quality=${quality})`, error)
    return NextResponse.json({ error: shareMessages?.failedToGenerateToken || 'Failed to generate token' }, { status: 500 })
  }
}
