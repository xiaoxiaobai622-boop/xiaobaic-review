import { NextRequest, NextResponse } from 'next/server'
import { createPhotoComment, listPhotoComments } from '@/lib/photo-comments-api'
import { safeParseBody } from '@/lib/validation'
import { prisma, LIVE_COMMENT } from '@/lib/db'
import { getPrimaryRecipient } from '@/lib/recipients'
import { rateLimit } from '@/lib/rate-limit'
import { verifyProjectAccess } from '@/lib/project-access'
import { getCurrentUserFromRequest } from '@/lib/auth'
import { sanitizeComment } from '@/lib/comment-sanitization'
import { filterCommentsForViewer } from '@/lib/comment-visibility'
import { getRateLimitSettings } from '@/lib/settings'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError } from '@/lib/logging'
import { resolveShareMetadata, getShareScopeVideoIds, isShareLinkActive } from '@/lib/share-links'
import { SHARE_ERROR_CODES } from '@/lib/share-error-codes'
import { logShareDenial, requestEndpoint } from '@/lib/share-auth'

export const runtime = 'nodejs'




// Prevent static generation for this route
export const dynamic = 'force-dynamic'

/**
 * GET /api/share/[token]/comments
 *
 * Load comments for a share page (token-based access)
 * Replaces direct project ID access for better security
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params
    const locale = await getConfiguredLocale().catch(() => 'en')
    const messages = await loadLocaleMessages(locale).catch(() => null)
    const shareMessages = messages?.share
    const { ipRateLimit } = await getRateLimitSettings()

    // Rate limiting to prevent scraping
    const rateLimitResult = await rateLimit(request, {
      windowMs: 60 * 1000,
      maxRequests: ipRateLimit ? Math.max(1, Math.min(ipRateLimit, 1000)) : 30,
      message: shareMessages?.tooManyRequests || 'Too many requests. Please slow down.'
    }, `share-comments:${token}`)

    if (rateLimitResult) return rateLimitResult
    const photoId = request.nextUrl.searchParams.get('photoId')
    if (photoId) return listPhotoComments(request, photoId, undefined, token)

    // Fetch project by token (not by ID - more secure)
    const resolved = await resolveShareMetadata(token)
    if (resolved.policy && !isShareLinkActive(resolved.policy)) return NextResponse.json({ error: 'Share link is no longer active', code: SHARE_ERROR_CODES.LINK_INACTIVE }, { status: 410 })
    const project = resolved.project ? {
      id: resolved.project.id,
      teamId: resolved.project.teamId,
      sharePassword: resolved.policy?.sharePassword ?? resolved.project.sharePassword,
      authMode: resolved.policy?.authMode ?? resolved.project.authMode,
      companyName: resolved.project.companyName,
      hideFeedback: resolved.project.hideFeedback,
      guestMode: resolved.project.guestMode,
    } : null

    if (!project) {
      logShareDenial({ shareToken: token, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.LINK_MISSING })
      return NextResponse.json({ error: shareMessages?.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.LINK_MISSING }, { status: 403 })
    }

    // SECURITY: If feedback is hidden, return empty array (don't expose comments)
    if (project.hideFeedback) {
      return NextResponse.json([])
    }

    // Resolve the recipient label and the owning team label independently.
    // `companyName` identifies the client/project, while the public marker
    // shown beside internal authors must identify the review team.
    const [primaryRecipient, team] = await Promise.all([
      getPrimaryRecipient(project.id),
      prisma.team.findUnique({
        where: { id: project.teamId },
        select: { name: true },
      }),
    ])
    // Priority: companyName → primary recipient → 'Client'
    const fallbackName = project.companyName || primaryRecipient?.name || 'Client'

    // Verify project access using bearer admin/share tokens
    const accessCheck = await verifyProjectAccess(request, project.id, project.sharePassword, project.authMode, {
      requiredPermission: 'comment',
    })

    if (!accessCheck.authorized) {
      return accessCheck.errorResponse!
    }

    const { isAdmin, isAuthenticated } = accessCheck
    const viewer = await getCurrentUserFromRequest(request)

    const assetSelect = {
      select: {
        id: true,
        fileName: true,
        originalFileName: true,
        fileSize: true,
        fileType: true,
        category: true,
        createdAt: true,
      },
    }

    // Fetch comments with nested replies
    const scopedIds = await getShareScopeVideoIds(resolved.policy, project.id)
    const comments = await prisma.comment.findMany({
      where: {
        projectId: project.id,
        parentId: null,
        ...LIVE_COMMENT,
        photoId: null,
        ...(scopedIds ? { videoId: { in: Array.from(scopedIds) } } : {}),
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            email: true,
            avatarUrl: true,
            teamMemberships: {
              where: { teamId: project.teamId, status: 'ACTIVE' },
              select: { teamNickname: true, teamProfession: true, department: true, bio: true },
            },
          }
        },
        assets: assetSelect,
        replies: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                username: true,
            email: true,
            avatarUrl: true,
            teamMemberships: {
              where: { teamId: project.teamId, status: 'ACTIVE' },
              select: { teamNickname: true, teamProfession: true, department: true, bio: true },
            },
              }
            },
            assets: assetSelect,
          },
          orderBy: { createdAt: 'asc' }
        }
      },
      orderBy: { createdAt: 'asc' }
    })

    // Sanitize comments - never expose PII to non-admins. Internal notes are
    // team-only on this route too; a share visitor must not read them.
    const visibleComments = filterCommentsForViewer(comments, isAdmin)
    const sanitizedComments = visibleComments.map((comment: any) => sanitizeComment(
      comment,
      isAdmin,
      isAuthenticated,
      fallbackName,
      viewer?.id,
      team?.name,
    ))

    return NextResponse.json(sanitizedComments)
  } catch (error) {
    logError('Error fetching comments:', error)
    const locale = await getConfiguredLocale().catch(() => 'en')
    const messages = await loadLocaleMessages(locale).catch(() => null)
    return NextResponse.json({ error: messages?.share?.unableToProcessRequest || 'Unable to process request' }, { status: 500 })
  }
}


export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const limited = await rateLimit(request, { windowMs: 60_000, maxRequests: 30, message: 'Too many comments' }, 'photo-comments')
  if (limited) return limited
  const parsed = await safeParseBody(request, { maxBytes: 5_000_000 })
  if (!parsed.success) return parsed.response
  if (parsed.data?.videoId) return NextResponse.json({ error: 'Select one media host' }, { status: 400 })
  return createPhotoComment(request, parsed.data, (await params).token)
}
