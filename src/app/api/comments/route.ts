import { NextRequest, NextResponse } from 'next/server'
import { prisma, LIVE_COMMENT } from '@/lib/db'
import { getAuthContext } from '@/lib/auth'
import { rateLimit } from '@/lib/rate-limit'
import { validateRequest, createCommentSchema, safeParseBody } from '@/lib/validation'
import { getPrimaryRecipient } from '@/lib/recipients'
import { maskPhone } from '@/lib/phone-field'
import { verifyProjectAccess } from '@/lib/project-access'
import { sanitizeComment } from '@/lib/comment-sanitization'
import { filterCommentsForViewer } from '@/lib/comment-visibility'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import {
  checkWechatText,
  CONTENT_VIOLATION_MESSAGE,
} from '@/lib/wechat-content-security'
import { SHARE_ERROR_CODES } from '@/lib/share-error-codes'
import { logShareDenial, requestEndpoint } from '@/lib/share-auth'
import { getShareScopeVideoIds, isShareLinkActive, resolveShareMetadata } from '@/lib/share-links'
import {

  validateCommentPermissions,
  sanitizeAndValidateContent,
  handleCommentNotifications,
  fetchProjectComments

} from '@/lib/comment-helpers'
import { createPhotoComment, listPhotoComments } from '@/lib/photo-comments-api'
import { logError } from '@/lib/logging'
import { emitCommentInAppNotifications, logInAppEmitResult } from '@/lib/in-app-notifications/emit'
import { intersectMentionedViewers, resolveProjectViewers } from '@/lib/in-app-notifications/recipients'
import { requireProjectCapability } from '@/lib/team-entitlements'
export const runtime = 'nodejs'


export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const commentsMessages = messages?.comments || {}
  const shareMessages = messages?.share || {}

  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 60,
    message: shareMessages.tooManyRequestsGeneric || 'Too many requests. Please slow down.'
  }, 'comments-read')

  if (rateLimitResult) {
    return rateLimitResult
  }

  try {
    const { searchParams } = new URL(request.url)
    const projectId = searchParams.get('projectId') ?? ''
    const photoId = searchParams.get('photoId')
    if (photoId) return listPhotoComments(request, photoId, projectId || undefined)

    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        sharePassword: true,
        authMode: true,
        companyName: true,
        teamId: true,
        hideFeedback: true,
        guestMode: true,
      }
    })

    if (!project) {
      logShareDenial({ shareToken: null, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.LINK_MISSING })
      return NextResponse.json(
        { error: shareMessages.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.LINK_MISSING },
        { status: 403 }
      )
    }

    // SECURITY: If feedback is hidden, don't expose comments
    if (project.hideFeedback) {
      return NextResponse.json([])
    }

    // Verify project access using dual auth pattern
    const accessCheck = await verifyProjectAccess(request, project.id, project.sharePassword, project.authMode)

    if (!accessCheck.authorized) {
      return accessCheck.errorResponse!
    }

    const { isAdmin, isAuthenticated } = accessCheck
    const authContext = await getAuthContext(request)
    const viewerUserId = authContext.user?.id

    // A share bearer is scoped to the link, not to the project. The sibling
    // /api/share/[token]/comments route already applies this rule; without it
    // here a single-video link can list every video's comments by project id.
    let scopedVideoIds: Set<string> | null = null
    if (!isAdmin && authContext.shareContext) {
      const resolvedShare = await resolveShareMetadata(authContext.shareContext.shareId)
      if (!resolvedShare.policy || !resolvedShare.project) {
        return NextResponse.json(
          { error: shareMessages.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.LINK_MISSING },
          { status: 403 }
        )
      }
      if (!isShareLinkActive(resolvedShare.policy)) {
        return NextResponse.json(
          { error: shareMessages.linkInvalid || 'This share link is no longer active', code: SHARE_ERROR_CODES.LINK_INACTIVE },
          { status: 410 }
        )
      }
      if (!accessCheck.permissions?.includes('comment')) {
        logShareDenial({ shareToken: authContext.shareContext.shareId, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.PERMISSION_DENIED })
        return NextResponse.json(
          { error: 'Insufficient permissions', code: SHARE_ERROR_CODES.PERMISSION_DENIED, requiredPermission: 'comment' },
          { status: 403 }
        )
      }
      scopedVideoIds = await getShareScopeVideoIds(resolvedShare.policy, project.id)
    }

    const primaryRecipient = await getPrimaryRecipient(projectId)
    // Priority: companyName → primary recipient → 'Client'
    const fallbackName = project.companyName || primaryRecipient?.name || 'Client'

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

    // Fetch all comments for the project
    const allComments = await prisma.comment.findMany({
      where: {
        projectId,
        parentId: null, // Only get top-level comments
        ...LIVE_COMMENT,
        photoId: null,
        ...(scopedVideoIds ? { videoId: { in: Array.from(scopedVideoIds) } } : {}),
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

    // Sanitize the response data
    // 内部可见（visibility=INTERNAL）的批注只给团队成员看。不能用 isAuthenticated 或
    // “登录了”当判据：verifyProjectAccess 对 authMode NONE 的路人和带分享 token 的观众
    // 也回 true；isAdmin 才表示“登录且属于该项目团队”。回复与父批注一起过滤。
    const visibleComments = filterCommentsForViewer(allComments, isAdmin)

    const sanitizedComments = visibleComments.map((comment: any) =>
      sanitizeComment(
        comment,
        isAdmin,
        isAuthenticated,
        fallbackName,
        viewerUserId,
        project.companyName,
      )
    )

    return NextResponse.json(sanitizedComments)
  } catch (error) {
    return NextResponse.json({ error: commentsMessages.operationFailed || 'Operation failed' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const commentsMessages = messages?.comments || {}
  const shareMessages = messages?.share || {}

  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 10,
    message: commentsMessages.tooManyComments || 'Too many comments. Please slow down.'
  }, 'comments-create')

  if (rateLimitResult) {
    return rateLimitResult
  }

  try {
    const authContext = await getAuthContext(request)

    const parsed = await safeParseBody(request, { maxBytes: 5_000_000 })
    if (!parsed.success) return parsed.response
    const body = parsed.data
    if (body && typeof body === 'object' && !Array.isArray(body) && body.photoId) {
      if (body.videoId) return NextResponse.json({ error: 'Select one media host' }, { status: 400 })
      return createPhotoComment(request, body)
    }

    // Older/stale share-page bundles may omit projectId for guest sessions.
    // Recover it only from the verified signed share token; normal validation
    // and the video/project ownership check below still enforce consistency.
    const bodyWithProjectId = body && typeof body === 'object' && !Array.isArray(body)
      ? {
          ...body,
          projectId: authContext.shareContext?.projectId || body.projectId,
        }
      : body

    const validation = validateRequest(createCommentSchema, bodyWithProjectId)
    if (!validation.success) {
      return NextResponse.json(
        { error: validation.error, details: validation.details },
        { status: 400 }
      )
    }

    const {
      projectId,
      videoId,
      videoVersion,
      timecode,
      timecodeEnd,
      content,
      parentId,
      mentionedUserIds,
      assetIds,
      annotations,
      visibility,
    } = validation.data

    if (authContext.shareFailure && !authContext.user) {
      return NextResponse.json(
        { error: authContext.shareFailure.message, code: authContext.shareFailure.code },
        { status: 401 }
      )
    }

    if (!authContext.user) {
      return NextResponse.json(
        { error: 'Authentication required', code: SHARE_ERROR_CODES.LOGIN_REQUIRED },
        { status: 401 }
      )
    }

    // 署名会写进评论并被项目里其他人和客户看到，所以兜底用掩码号码，不留全号。
    const accountAuthorName = authContext.user.name?.trim()
      || maskPhone(authContext.user.phone)
      || authContext.user.email

    // Enforce configurable max comment attachments
    if (assetIds && assetIds.length > 0) {
      const globalSettings = await prisma.settings.findUnique({
        where: { id: 'default' },
        select: { maxCommentAttachments: true },
      })
      const maxAttachments = globalSettings?.maxCommentAttachments ?? 10
      if (assetIds.length > maxAttachments) {
        return NextResponse.json(
          { error: (commentsMessages.tooManyAttachments || 'Too many attachments. Maximum allowed: {maxAttachments}').replace('{maxAttachments}', String(maxAttachments)) },
          { status: 400 }
        )
      }
    }

    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        sharePassword: true,
        authMode: true,
        companyName: true,
      }
    })

    if (!project) {
      logShareDenial({ shareToken: authContext.shareContext?.shareId ?? null, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.LINK_MISSING })
      return NextResponse.json(
        { error: shareMessages.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.LINK_MISSING },
        { status: 403 }
      )
    }

    // Verify project access
    const accessCheck = await verifyProjectAccess(request, project.id, project.sharePassword, project.authMode, {
      allowGuest: false,
      requiredPermission: 'comment',
    })

    if (!accessCheck.authorized) {
      return accessCheck.errorResponse || NextResponse.json(
        { error: shareMessages.unableToProcessRequest || 'Unable to process request' },
        { status: 400 }
      )
    }

    // "Internal" means the comment was written in the studio, not on a share page.
    // The share token is the only trustworthy marker: it is signed with a different
    // secret and a different `type` claim than account tokens, so a studio request
    // can never be mistaken for a share request. The client must not get to choose
    // this — it drives the client->team Apprise push and the ADMIN_REPLY/CLIENT_COMMENT
    // queue type, so a self-declared `true` silenced every client comment forever.
    const isInternal = accessCheck.isAdmin

    const permissionCheck = await validateCommentPermissions({
      projectId,
      isInternal,
      currentUser: authContext.user
    })

    if (!permissionCheck.valid) {
      const code = permissionCheck.errorStatus === 403
        ? (permissionCheck.error?.toLowerCase().includes('disabled') ? SHARE_ERROR_CODES.COMMENTS_DISABLED : SHARE_ERROR_CODES.PERMISSION_DENIED)
        : SHARE_ERROR_CODES.AUTH_REQUIRED
      if (permissionCheck.errorStatus === 403) {
        logShareDenial({ shareToken: authContext.shareContext?.shareId ?? null, endpoint: requestEndpoint(request), reason: code })
      }
      return NextResponse.json(
        { error: permissionCheck.error, code },
        { status: permissionCheck.errorStatus || 403 }
      )
    }

    const uploaderSessionId = authContext.shareContext?.sessionId || accessCheck.shareTokenSessionId
    if (!uploaderSessionId) {
      return NextResponse.json(
        { error: shareMessages.unableToProcessRequest || 'Unable to process request' },
        { status: 400 }
      )
    }

    const { isAdmin, isAuthenticated } = accessCheck

    const finalAuthorEmail = authContext.user.email
    const fallbackName = accountAuthorName

    const contentValidation = await sanitizeAndValidateContent({
      content,
      authorName: accountAuthorName
    })

    if (!contentValidation.valid) {
      return NextResponse.json(
        { error: contentValidation.error },
        { status: contentValidation.errorStatus || 400 }
      )
    }

    const securityCheck = await checkWechatText(contentValidation.sanitizedContent, {
      userId: authContext.user.id,
      scene: 2,
    })
    if (!securityCheck.passed) {
      return NextResponse.json(
        { error: securityCheck.error },
        { status: securityCheck.error === CONTENT_VIOLATION_MESSAGE ? 400 : 503 },
      )
    }

    const video = await prisma.video.findUnique({
      where: { id: videoId },
      select: { id: true, projectId: true, version: true }
    })

    if (!video || video.projectId !== projectId) {
      return NextResponse.json(
        { error: commentsMessages.videoDoesNotBelongToProject || 'Video does not belong to this project' },
        { status: 400 }
      )
    }

    // A scoped share bearer may only write into the videos its link covers.
    // The project ownership check above is necessary but not sufficient.
    let scopedVideoIds: Set<string> | null = null
    if (!isAdmin && authContext.shareContext) {
      const resolvedShare = await resolveShareMetadata(authContext.shareContext.shareId)
      if (!resolvedShare.policy || !resolvedShare.project) {
        return NextResponse.json(
          { error: shareMessages.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.LINK_MISSING },
          { status: 403 }
        )
      }
      if (!isShareLinkActive(resolvedShare.policy)) {
        return NextResponse.json(
          { error: shareMessages.linkInvalid || 'This share link is no longer active', code: SHARE_ERROR_CODES.LINK_INACTIVE },
          { status: 410 }
        )
      }
      scopedVideoIds = await getShareScopeVideoIds(resolvedShare.policy, project.id)
      if (scopedVideoIds && !scopedVideoIds.has(videoId)) {
        logShareDenial({ shareToken: authContext.shareContext.shareId, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.SCOPE_DENIED })
        return NextResponse.json(
          { error: shareMessages.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.SCOPE_DENIED },
          { status: 403 }
        )
      }
    }

    // If version is omitted, infer from current video record
    const finalVideoVersion = videoVersion || video.version

    const parentComment = parentId
      ? await prisma.comment.findFirst({
          where: { id: parentId, projectId, videoId, ...LIVE_COMMENT },
          select: { id: true, visibility: true },
        })
      : null
    if (parentId && !parentComment) {
      return NextResponse.json({ error: commentsMessages.commentNotFound || 'Parent comment not found' }, { status: 404 })
    }
    if ((visibility === 'INTERNAL' || parentComment?.visibility === 'INTERNAL') && !accessCheck.isAdmin) {
      return NextResponse.json(
        { error: shareMessages.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.PERMISSION_DENIED },
        { status: 403 }
      )
    }

    const effectiveVisibility =
      parentComment?.visibility === 'INTERNAL' || (accessCheck.isAdmin && visibility === 'INTERNAL')
        ? 'INTERNAL'
        : 'PUBLIC'

    if (effectiveVisibility === 'INTERNAL') {
      const planDenied = await requireProjectCapability(projectId, 'internal_comments', accessCheck)
      if (planDenied) return planDenied
    }

    // Create comment
    const comment = await prisma.comment.create({
      data: {
        projectId,
        videoId,
        videoVersion: finalVideoVersion || null,
        timecode,
        timecodeEnd: timecodeEnd || null,
        content: contentValidation.sanitizedContent!,
        authorName: contentValidation.sanitizedAuthorName,
        authorEmail: finalAuthorEmail,
        isInternal,
        // 可见范围只有工作室登录者能选（公开/内部）；共享链接端一律公开。
        // 注意别用 isInternal 承载这个开关：它驱动 Apprise 推送和评论队列类型，见上面的守卫注释。
        visibility: effectiveVisibility,
        parentId: parentId || null,
        userId: authContext.user?.id || null,
        annotations: annotations || undefined,
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            email: true,
          }
        },
        replies: {
          include: {
            user: {
              select: {
                id: true,
                name: true,
                username: true,
                email: true,
              }
            }
          },
          orderBy: { createdAt: 'asc' }
        }
      }
    })

    // Link client assets to comment
    if (assetIds && assetIds.length > 0) {
      const assets = await prisma.videoAsset.findMany({
        where: {
          id: { in: assetIds },
          videoId,
          uploadedBy: 'client',
          uploadedBySessionId: uploaderSessionId,
          commentId: null,
        },
      })

      if (assets.length !== assetIds.length) {
        return NextResponse.json(
          { error: commentsMessages.invalidAttachments || 'One or more attachments are invalid or no longer available. Please attach the file again.' },
          { status: 400 }
        )
      }

      await prisma.videoAsset.updateMany({
        where: { id: { in: assets.map(a => a.id) } },
        data: { commentId: comment.id },
      })
    }

    // Collect attachment file names for notifications
    let attachmentNames: string[] | undefined
    if (assetIds && assetIds.length > 0) {
      const linkedAssets = await prisma.videoAsset.findMany({
        where: { commentId: comment.id },
        select: { fileName: true, originalFileName: true },
      })
      attachmentNames = linkedAssets.map(a => a.originalFileName || a.fileName)
    }

    // @ targets are only accepted from the studio side; a share visitor must
    // never be able to ping team members by crafting a request body.
    let validMentionedUserIds: string[] = []
    if (accessCheck.isAdmin && mentionedUserIds && mentionedUserIds.length > 0) {
      const viewers = await resolveProjectViewers(projectId, {
        excludeUserId: authContext.user.id,
      })
      validMentionedUserIds = intersectMentionedViewers(
        viewers,
        mentionedUserIds,
        authContext.user.id,
      ).map((viewer) => viewer.userId)

      if (validMentionedUserIds.length > 0) {
        await prisma.commentMention.createMany({
          data: validMentionedUserIds.map((userId) => ({ commentId: comment.id, userId })),
          skipDuplicates: true,
        }).catch((mentionError) => {
          logError('[COMMENT-NOTIFICATION] Failed to store mentions', mentionError)
        })
      }
    }

    await handleCommentNotifications({
      comment,
      projectId,
      videoId,
      parentId,
      attachmentNames,
    })

    void emitCommentInAppNotifications({
      comment: {
        id: comment.id,
        projectId: comment.projectId,
        videoId,
        videoVersion: comment.videoVersion,
        parentId: comment.parentId,
        userId: comment.userId,
        authorEmail: comment.authorEmail,
        authorName: comment.authorName,
        content: comment.content,
        timecode: comment.timecode,
        visibility: comment.visibility,
        createdAt: comment.createdAt,
      },
      mentionedUserIds: validMentionedUserIds,
    }).then((result) => logInAppEmitResult('comment', result)).catch((notificationError) => {
      logError('[COMMENT-NOTIFICATION] Failed to emit in-app notification', notificationError)
    })

    const allComments = filterCommentsForViewer(await fetchProjectComments(projectId), accessCheck.isAdmin)
    // The POST response is another read path. A scoped bearer must not receive
    // the whole project's comments just because it wrote one in its own scope.
    const responseComments = scopedVideoIds
      ? allComments.filter((comment: any) => scopedVideoIds!.has(comment.videoId))
      : allComments

    const sanitizedComments = responseComments.map((comment: any) =>
      sanitizeComment(comment, isAdmin, isAuthenticated, fallbackName, authContext.user?.id, project.companyName)
    )

    return NextResponse.json(sanitizedComments)
  } catch (error) {
    return NextResponse.json({ error: commentsMessages.operationFailed || 'Operation failed' }, { status: 500 })
  }
}
