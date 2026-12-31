import { protectCommentAttachments } from '@/lib/comment-attachment-retention'
import { releaseVideoCover } from '@/lib/video-cover'
import { NextRequest, NextResponse } from 'next/server'
import { prisma, LIVE_COMMENT } from '@/lib/db'
import { rateLimit } from '@/lib/rate-limit'
import { photoAccess } from '@/lib/photo-policy'
import { isVideoInShareScope, resolveShareMetadata } from '@/lib/share-links'
import { getCurrentUserFromRequest, getPresentedShareTokenId, getShareContext } from '@/lib/auth'
import { verifyProjectAccess } from '@/lib/project-access'
import { cancelCommentNotification } from '@/lib/comment-helpers'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { SHARE_ERROR_CODES } from '@/lib/share-error-codes'
import { logShareDenial, requestEndpoint, shareTokenFromPath } from '@/lib/share-auth'
import { requireProjectCapability } from '@/lib/team-entitlements'
export const runtime = 'nodejs'

function logCommentPermissionDenial(request: NextRequest) {
  logShareDenial({
    shareToken: getPresentedShareTokenId(request) || shareTokenFromPath(request),
    endpoint: requestEndpoint(request),
    reason: SHARE_ERROR_CODES.PERMISSION_DENIED,
  })
}

// Prevent static generation for this route
export const dynamic = 'force-dynamic'

async function loadCommentProject(projectId: string) {
  return prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, teamId: true, sharePassword: true, authMode: true },
  })
}

/**
 * A share token with `comment` permission only proves the holder may take part
 * in the discussion, not that they own the row, so deletions still have to be
 * traced back to an account: the author or somebody on the owning team.
 * Resolving is a shared workflow toggle and only needs a signed-in account.
 */
async function getCommentActor(
  request: NextRequest,
  teamId: string,
  authorUserId: string | null,
): Promise<{ isAuthor: boolean; teamRole: string | null }> {
  const viewer = await getCurrentUserFromRequest(request)
  if (!viewer) return { isAuthor: false, teamRole: null }

  const membership = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId: viewer.id } },
    select: { role: true, status: true, team: { select: { status: true } } },
  })
  const teamRole =
    membership?.status === 'ACTIVE' && membership.team.status === 'ACTIVE'
      ? membership.role
      : null

  return { isAuthor: Boolean(authorUserId && viewer.id === authorUserId), teamRole }
}

async function canAccessCommentHost(request: NextRequest, row: { projectId: string; photoId: string | null; videoId: string | null; visibility: string; parent: { visibility: string } | null }, isAdmin: boolean) {
  if (row.photoId) {
    const auth = await photoAccess(request, row.photoId, 'comment')
    if (auth instanceof Response) return false
    if (isAdmin) return true
    return !auth.project.hideFeedback && row.visibility === 'PUBLIC' && row.parent?.visibility !== 'INTERNAL'
  }
  if (isAdmin) return true
  if (row.visibility !== 'PUBLIC' || row.parent?.visibility === 'INTERNAL') return false
  const context = await getShareContext(request)
  if (!context || !row.videoId) return false
  const [share, video] = await Promise.all([
    resolveShareMetadata(context.shareId),
    prisma.video.findUnique({ where: { id: row.videoId }, select: { id: true, name: true, folderId: true } }),
  ])
  return Boolean(share.policy && video && await isVideoInShareScope(share.policy, row.projectId, video))
}

// PATCH /api/comments/[id] - Mark a comment complete/incomplete.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const commentsMessages = messages?.comments || {}
  const shareMessages = messages?.share || {}

  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 60,
    message: shareMessages.tooManyRequestsGeneric || 'Too many requests. Please slow down.',
  }, 'comments-resolve')
  if (rateLimitResult) return rateLimitResult

  // A comment that exists but may not be touched, and one that does not exist,
  // answer identically so the endpoint cannot be used to enumerate comment ids.
  const notAvailable = () => NextResponse.json(
    { error: commentsMessages.commentNotFound || 'Comment not found' },
    { status: 404 },
  )

  try {
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body.resolved !== 'boolean') {
      return NextResponse.json(
        { error: commentsMessages.resolvedMustBeBoolean || 'resolved must be a boolean' },
        { status: 400 },
      )
    }

    const comment = await prisma.comment.findUnique({
      where: { id, ...LIVE_COMMENT },
      select: { projectId: true, userId: true, photoId: true, videoId: true, visibility: true, parent: { select: { visibility: true } } },
    })
    if (!comment) return notAvailable()

    const project = await loadCommentProject(comment.projectId)
    if (!project) return notAvailable()

    const access = await verifyProjectAccess(
      request,
      project.id,
      project.sharePassword,
      project.authMode,
      { allowGuest: false, requiredPermission: 'comment' }
    )
    if (!access.authorized) {
      // A dead bearer has to stay distinguishable from "not yours"; the client
      // renews the former and keeps the id-hiding answer for the latter.
      if (access.errorResponse?.status === 401) return access.errorResponse
      return notAvailable()
    }

    if (!await canAccessCommentHost(request, comment, access.isAdmin) || !await getCurrentUserFromRequest(request)) return notAvailable()

    if (
      body.visibility === 'INTERNAL' ||
      comment.visibility === 'INTERNAL' ||
      comment.parent?.visibility === 'INTERNAL'
    ) {
      const planDenied = await requireProjectCapability(project.id, 'internal_comments', access)
      if (planDenied) return planDenied
    }

    // Resolving is a shared workflow toggle: any signed-in account with comment
    // access may flip it. Author/team checks stay on DELETE.
    const updated = await prisma.comment.update({
      where: { id },
      data: { resolved: body.resolved },
      select: { id: true, resolved: true },
    })
    return NextResponse.json(updated)
  } catch {
    return NextResponse.json(
      { error: commentsMessages.failedToUpdateComment || 'Failed to update comment' },
      { status: 500 },
    )
  }
}

// DELETE /api/comments/[id] - Delete a comment by its author or a team admin.
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const commentsMessages = messages?.comments || {}
  const shareMessages = messages?.share || {}

  // Rate limiting to prevent abuse
  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 20,
    message: shareMessages.tooManyRequestsGeneric || 'Too many requests. Please slow down.'
  }, 'comments-delete')

  if (rateLimitResult) {
    return rateLimitResult
  }

  // Uniform denial, exactly as PATCH does, so ids cannot be enumerated.
  const notAvailable = () => NextResponse.json(
    { error: commentsMessages.commentNotFound || 'Comment not found' },
    { status: 404 },
  )

  try {
    const { id } = await params

    // Get the comment to find its project
    const existingComment = await prisma.comment.findUnique({
      where: { id, ...LIVE_COMMENT },
      select: {
        projectId: true,
        userId: true,
        photoId: true, videoId: true, visibility: true, parent: { select: { visibility: true } },
        project: {
          select: {
            id: true,
            teamId: true,
            sharePassword: true,
            authMode: true,
          }
        }
      }
    })

    if (!existingComment) {
      return notAvailable()
    }

    const access = await verifyProjectAccess(
      request,
      existingComment.projectId,
      existingComment.project.sharePassword,
      existingComment.project.authMode,
      { allowGuest: false, requiredPermission: 'comment' },
    )
    if (!access.authorized) {
      if (access.errorResponse?.status === 401) return access.errorResponse
      return notAvailable()
    }

    if (!await canAccessCommentHost(request, existingComment, access.isAdmin)) return notAvailable()

    const actor = await getCommentActor(request, existingComment.project.teamId, existingComment.userId)
    if (!actor.isAuthor && !['OWNER', 'ADMIN'].includes(actor.teamRole ?? '')) {
      logCommentPermissionDenial(request)
      return NextResponse.json(
        { error: commentsMessages.onlyAuthorOrAdminCanDelete || 'Only the author or a team admin can delete this comment', code: SHARE_ERROR_CODES.PERMISSION_DENIED },
        { status: 403 },
      )
    }

    // Deleting a public parent must not cascade into read-only internal replies.
    const internal = existingComment.visibility === 'INTERNAL' || existingComment.parent?.visibility === 'INTERNAL' ||
      Boolean(await prisma.comment.count({ where: { parentId: id, visibility: 'INTERNAL' } }))
    if (internal) {
      if (!access.isAdmin) return notAvailable()
      const denied = await requireProjectCapability(existingComment.projectId, 'internal_comments', access)
      if (denied) return denied
    }

    const result = await prisma.$transaction(async tx => {
      const protectedThread = await protectCommentAttachments(tx, id, existingComment, internal)
      if (!protectedThread) return null
      await tx.comment.delete({ where: { id } })
      return protectedThread
    })
    if (!result) return notAvailable()
    // A rolled-back deletion must not invalidate pending notifications.
    await cancelCommentNotification(id)
    if (result.cover) await releaseVideoCover(result.cover)

    // Return success - client will refresh to get updated comments
    return NextResponse.json({ success: true })
  } catch {
    return NextResponse.json({ error: commentsMessages.failedToDeleteComment || 'Failed to delete comment' }, { status: 500 })
  }
}
