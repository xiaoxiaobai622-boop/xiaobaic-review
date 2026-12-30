import { canIssueHls } from '@/lib/plan-hls'
import { getProjectTeamEntitlements } from '@/lib/team-entitlements'
import { previewSelection, resolvePlanPreview } from '@/lib/resolve-plan-preview'
import { GET as issueShareToken } from '../video-token/route'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { generateVideoAccessToken } from '@/lib/video-access'
import { rateLimit } from '@/lib/rate-limit'
import { getAppUrl } from '@/lib/url'
import { logError } from '@/lib/logging'
import { sharePolicyFingerprint, resolveShareMetadata, isShareLinkActive, isVideoInShareScope } from '@/lib/share-links'
import { verifyProjectAccess } from '@/lib/project-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const STREAM_ALLOWED_QUALITIES = new Set(['hls', '720p', '1080p', 'source'])

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const limited = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 300,
    message: '请求过于频繁，请稍后再试',
  }, 'share-stream')
  if (limited) return limited

  try {
    const { token } = await params
    const videoId = request.nextUrl.searchParams.get('videoId')
    const quality = request.nextUrl.searchParams.get('quality') || '720p'
    if (!videoId) return NextResponse.json({ error: 'videoId is required' }, { status: 400 })
    if (!STREAM_ALLOWED_QUALITIES.has(quality)) return NextResponse.json({ error: 'Unsupported quality' }, { status: 400 })

    const resolved = await resolveShareMetadata(token)
    if (resolved.policy && !isShareLinkActive(resolved.policy)) return NextResponse.json({ error: 'Share link is no longer active' }, { status: 410 })
    const project = resolved.project ? {
      id: resolved.project.id,
      sharePassword: resolved.policy?.sharePassword ?? resolved.project.sharePassword,
      authMode: resolved.policy?.authMode ?? resolved.project.authMode,
    } : null
    if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 })

    const accessCheck = await verifyProjectAccess(request, project.id, project.sharePassword, project.authMode, {
      requiredPermission: 'view',
    })
    if (!accessCheck.authorized) return accessCheck.errorResponse || NextResponse.json({ error: 'Access denied' }, { status: 403 })

    const video = await prisma.video.findFirst({
      where: { id: videoId, projectId: project.id, status: 'READY' },
      select: { ...previewSelection, id: true, name: true, folderId: true },
    })
    if (!video) return NextResponse.json({ error: 'Video not found' }, { status: 404 })
    if (!(await isVideoInShareScope(resolved.policy, project.id, video))) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }

    if (quality === 'hls') {
      const team = await getProjectTeamEntitlements(project.id)
      if (!team || !await canIssueHls(video.hlsPath, team.canPlay1080p)) {
        return NextResponse.json({ error: '当前没有可用的合规预览', code: 'HLS_PREVIEW_UNAVAILABLE' }, { status: 403 })
      }
    }

    if (quality === 'source' || quality === '1080p') {
      const issued = await issueShareToken(request, { params: Promise.resolve({ token }) })
      if (!issued.ok) return issued
      const { token: signed } = await issued.json()
      return NextResponse.redirect(new URL(`/api/content/${signed}`, await getAppUrl(request)), 302)
    }

    if (quality === '720p' && !await resolvePlanPreview(video, '720p', true)) {
      return NextResponse.json({ error: '预览尚未就绪', code: 'PREVIEW_NOT_READY' }, { status: 409 })
    }
    const contentToken = await generateVideoAccessToken(
      video.id,
      project.id,
      quality,
      request,
      `share-stream:${project.id}:${token}:${quality}`,
      { shareId: token, policyFingerprint: sharePolicyFingerprint(resolved.policy, resolved.project) ?? undefined },
    )

    const appUrl = await getAppUrl(request)
    return NextResponse.redirect(new URL(`/api/content/${contentToken}`, appUrl), 302)
  } catch (error) {
    logError('[SHARE] Stream redirect failed:', error)
    return NextResponse.json({ error: 'Stream redirect failed' }, { status: 500 })
  }
}
