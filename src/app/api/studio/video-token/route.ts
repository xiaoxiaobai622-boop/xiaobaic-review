import { studioMediaIdentity } from '@/lib/studio-media-grant'
import { canIssueHls } from '@/lib/plan-hls'
import { previewSelection, resolvePlanPreview } from '@/lib/resolve-plan-preview'
import { NextRequest, NextResponse } from 'next/server'
import { requireApiUser } from '@/lib/auth'
import { findAccessibleVideo } from '@/lib/project-access'
import { generateVideoAccessToken, getCachedVideoAccessToken } from '@/lib/video-access'
import { prisma } from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError } from '@/lib/logging'
import { isSourceQualityPlaybackEnabled } from '@/lib/settings'
import { trackSourceQualityEvent } from '@/lib/source-quality-analytics'
import { canPlaySourceQuality } from '@/lib/video-playback'
import { isLocal1080AllowedForDimensions } from '@/lib/playback-quality'
import {
  getProjectTeamEntitlements,
  PLAN_ENTITLEMENT_ERROR_CODE,
  planEntitlementDeniedResponse,
} from '@/lib/team-entitlements'


export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Playback renditions the studio surfaces. Originals go through
// /api/videos/[id]/download-token, so they must never be minted from here.
const PLAYBACK_QUALITIES = ['thumbnail', 'hls', '720p', '1080p', 'source']

/**
 * Admin Video Token Generation Endpoint
 *
 * Generates video access tokens for admin users to stream/download videos
 * Admins bypass normal share authentication but still need tokens for content delivery
 */
export async function GET(request: NextRequest) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const videosMessages = messages?.videos || {}

  // Check authentication
  const authResult = await requireApiUser(request)
  if (authResult instanceof Response) {
    return authResult
  }

  try {
    // Use NextRequest's parsed URL. In production the reverse proxy can expose
    // an internal request.url that omits the original query string.
    const { searchParams } = request.nextUrl
    const videoId = searchParams.get('videoId')
    const projectId = searchParams.get('projectId')
    const quality = searchParams.get('quality')
    const force = searchParams.get('force') === '1'

    if (!videoId || !projectId || !quality) {
      return NextResponse.json(
        { error: videosMessages.missingRequiredParameters || 'Missing required parameters' },
        { status: 400 }
      )
    }

    // The server supplies the session and principal. Only known renditions
    // can allocate a playback cache entry.
    if (!PLAYBACK_QUALITIES.includes(quality)) {
      return NextResponse.json(
        { error: videosMessages.invalidQuality || 'Unsupported quality' },
        { status: 400 }
      )
    }

    const { sessionId, studioUserId } = studioMediaIdentity(authResult)

    const video = await findAccessibleVideo(prisma, authResult, projectId, videoId)
    if (!video) {
      return NextResponse.json(
        { error: '你没有这个项目的访问权限，请联系团队管理员' },
        { status: 403 }
      )
    }

    if (quality === 'hls') {
      const team = await getProjectTeamEntitlements(projectId)
      if (!team || !await canIssueHls(video.hlsPath, team.canPlay1080p)) {
        return NextResponse.json({ error: '当前团队没有可用的合规预览', code: 'HLS_PREVIEW_UNAVAILABLE' }, { status: 403 })
      }
    }

    if (quality === '1080p' || quality === 'source') {
      const entitlements = await getProjectTeamEntitlements(projectId)
      if (quality === '1080p' && entitlements && !entitlements.canPlay1080p) {
        return planEntitlementDeniedResponse('hd_1080_playback', {
          teamId: entitlements.teamId,
          currentPlan: entitlements.displayPlan,
        })
      }
      if (quality === 'source' && entitlements && !entitlements.canPlaySourceQuality) {
        return planEntitlementDeniedResponse('source_quality_playback', {
          teamId: entitlements.teamId,
          currentPlan: entitlements.displayPlan,
        })
      }
    }

    if (quality === 'source') {
      const enabled = await isSourceQualityPlaybackEnabled()
      if (!enabled || !canPlaySourceQuality(video)) {
        return NextResponse.json(
          { error: 'Source quality unavailable', code: 'SOURCE_QUALITY_UNAVAILABLE' },
          { status: 403 }
        )
      }
    }

    if (quality === '1080p' || quality === '720p') {
      const media = await prisma.video.findFirst({ where: { id: videoId, projectId }, select: previewSelection })
      if (!media || (quality === '1080p' && !isLocal1080AllowedForDimensions(media.width, media.height))) {
        return NextResponse.json({ error: 'Quality unavailable', code: 'QUALITY_UNAVAILABLE' }, { status: 403 })
      }
      if (!await resolvePlanPreview(media, quality, true)) {
        return NextResponse.json({ error: '预览尚未就绪，请稍后重试', code: 'PREVIEW_NOT_READY' }, { status: 409 })
      }
    }

    // Cached tokens are cheap and should not count against the burst limit.
    // Source-quality deliberately skips the cache: an older cached token may
    // predate the sourceQualityAllowed claim.
    if (quality !== 'source' && !force) {
      const cachedToken = await getCachedVideoAccessToken(videoId, projectId, quality, sessionId, { studioUserId })
      if (cachedToken) {
        return NextResponse.json({ token: cachedToken })
      }
    }

    // Rate limiting: Allow generous limit for new token generation.
    const rateLimitResult = await rateLimit(request, {
      windowMs: 60 * 1000,
      maxRequests: 600,
      message: videosMessages.tooManyTokenGenerationRequests || 'Too many token generation requests. Please slow down.'
    }, 'admin-video-token', authResult.id)

    if (rateLimitResult) {
      return rateLimitResult
    }

    // Generate video access token
    const token = await generateVideoAccessToken(
      videoId,
      projectId,
      quality,
      request,
      sessionId,
      { studioUserId, skipCacheCheck: true, sourceQualityAllowed: quality === 'source' },
    )

    if (quality === 'source') {
      void trackSourceQualityEvent({
        eventType: 'SOURCE_QUALITY_TOKEN',
        videoId,
        projectId,
      }).catch(() => {})
    }

    return NextResponse.json({ token })
  } catch (error) {
    logError('[API] Failed to generate admin video token:', error)
    return NextResponse.json(
      { error: videosMessages.failedToGenerateToken || 'Failed to generate token' },
      { status: 500 }
    )
  }
}
