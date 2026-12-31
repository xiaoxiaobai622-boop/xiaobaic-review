import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from './db'
import { photoAccess, photoForbidden } from './photo-policy'
import { getCurrentUserFromRequest } from './auth'
import { sanitizeAndValidateContent, handleCommentNotifications } from './comment-helpers'
import { filterCommentsForViewer } from './comment-visibility'
import { sanitizeComment } from './comment-sanitization'
import { annotationDataSchema } from './validation'
import { resolveProjectViewers, intersectMentionedViewers } from './in-app-notifications/recipients'
import { lockPhotoProject } from './photo-mutations'
import { emitCommentInAppNotifications } from './in-app-notifications/emit'
import { logError } from './logging'
import { checkWechatText, CONTENT_VIOLATION_MESSAGE } from './wechat-content-security'
import { requireProjectCapability } from './team-entitlements'

const payload = z.object({
  photoId: z.string().min(1),
  projectId: z.string().optional(),
  content: z.string().trim().min(1).max(10_000),
  parentId: z.string().optional(),
  annotations: annotationDataSchema.nullable().optional(),
  visibility: z.enum(['PUBLIC', 'INTERNAL']).optional(),
  assetIds: z.array(z.string()).max(20).optional(),
  mentionedUserIds: z.array(z.string()).max(20).optional(),
})

const assetSelect = {
  id: true, fileName: true, originalFileName: true, fileSize: true, fileType: true, category: true, createdAt: true,
}
const assetData = { where: { uploadCompletedAt: { not: null } }, select: assetSelect } as const
const authorData = { select: { id: true, name: true, email: true, avatarUrl: true } } as const

export async function listPhotoComments(request: NextRequest, photoId: string, projectId?: string, shareToken?: string) {
  const auth = await photoAccess(request, photoId, 'comment')
  if (auth instanceof Response) return auth
  if ((projectId && projectId !== auth.project.id) || (shareToken && !auth.access.isAdmin && auth.context?.shareId !== shareToken)) return photoForbidden()
  if (!auth.access.isAdmin && auth.project.hideFeedback) return NextResponse.json([])
  const acrossVersions = request.nextUrl.searchParams.get('group') === 'true'
  const viewer = await getCurrentUserFromRequest(request)
  const comments = await prisma.comment.findMany({
    where: {
      projectId: auth.project.id, parentId: null,
      photo: { AND: [auth.where, acrossVersions ? { name: auth.photo.name } : { id: photoId }] },
    },
    orderBy: { createdAt: 'asc' },
    include: {
      user: authorData, photoAssets: assetData,
      replies: { orderBy: { createdAt: 'asc' }, include: { user: authorData, photoAssets: assetData } },
    },
  })
  const visible = filterCommentsForViewer(comments, auth.access.isAdmin)
  return NextResponse.json(visible.map(comment => sanitizeComment({
    ...comment,
    assets: comment.photoAssets,
    replies: comment.replies.map(reply => ({ ...reply, assets: reply.photoAssets })),
  }, auth.access.isAdmin, auth.access.isAuthenticated, auth.project.companyName ?? undefined, viewer?.id)))
}

export async function createPhotoComment(request: NextRequest, input: unknown, shareToken?: string) {
  const parsed = payload.safeParse(input)
  if (!parsed.success) return NextResponse.json({ error: 'Invalid photo comment' }, { status: 400 })
  const data = parsed.data
  const auth = await photoAccess(request, data.photoId, 'comment')
  if (auth instanceof Response) return auth
  const { project, photo, access } = auth
  const user = await getCurrentUserFromRequest(request)
  if (!user || (data.projectId && data.projectId !== project.id) ||
    (shareToken && !access.isAdmin && auth.context?.shareId !== shareToken) ||
    (!access.isAdmin && project.hideFeedback)) return photoForbidden()
  if (!access.isAdmin && data.visibility === 'INTERNAL') return photoForbidden()
  if (photo.status !== 'READY') return NextResponse.json({ error: 'Photo is not ready' }, { status: 409 })
  const { sanitizedContent, error } = await sanitizeAndValidateContent({ content: data.content })
  if (error || !sanitizedContent) return NextResponse.json({ error: error || 'Comment is empty' }, { status: 400 })
  const moderation = await checkWechatText(sanitizedContent, { userId: user.id, scene: 2 })
  if (!moderation.passed) {
    return NextResponse.json({ error: moderation.error }, { status: moderation.error === CONTENT_VIOLATION_MESSAGE ? 400 : 503 })
  }

  const who = access.shareTokenSessionId ?? user.id
  const ids = [...new Set(data.assetIds ?? [])]
  if (ids.length && !access.isAdmin && (!project.allowClientAssetUpload || !access.permissions?.includes('attach'))) return photoForbidden()
  const maxAttachments = (await prisma.settings.findUnique({ where: { id: 'default' }, select: { maxCommentAttachments: true } }))?.maxCommentAttachments ?? 10
  if (ids.length > maxAttachments) return NextResponse.json({ error: 'Too many attachments' }, { status: 400 })
  const mentionIds = access.isAdmin && data.mentionedUserIds?.length
    ? intersectMentionedViewers(await resolveProjectViewers(project.id, { excludeUserId: user.id }), data.mentionedUserIds, user.id).map(viewer => viewer.userId)
    : []

  const result = await prisma.$transaction(async tx => {
    await lockPhotoProject(tx, project.id)
    const live = await tx.photo.findUnique({ where: { id: photo.id } })
    if (!live || live.status !== 'READY') return photoForbidden()
    if (project.restrictCommentsToLatestVersion) {
      const latest = await tx.photo.findFirst({ where: { projectId: project.id, name: live.name, status: 'READY' }, orderBy: { version: 'desc' } })
      if (latest?.id !== live.id) return NextResponse.json({ error: 'Comments are restricted to the latest version' }, { status: 403 })
    }
    const parent = data.parentId ? await tx.comment.findFirst({
      where: { id: data.parentId, photoId: photo.id, projectId: project.id, parentId: null, ...(access.isAdmin ? {} : { visibility: 'PUBLIC' }) },
    }) : null
    if (data.parentId && !parent) return photoForbidden()
    const effectiveVisibility = access.isAdmin
      ? (parent?.visibility === 'INTERNAL' ? 'INTERNAL' : data.visibility ?? 'PUBLIC')
      : 'PUBLIC'
    if (effectiveVisibility === 'INTERNAL') {
      const planDenied = await requireProjectCapability(project.id, 'internal_comments', access)
      if (planDenied) return planDenied
    }
    const matching = { id: { in: ids }, photoId: photo.id, commentId: null, uploadedBy: user.id, uploadedBySessionId: who, uploadCompletedAt: { not: null } }
    const assets = await tx.photoAsset.findMany({ where: matching, select: { originalFileName: true, fileName: true } })
    if (assets.length !== ids.length) return photoForbidden()
    const comment = await tx.comment.create({
      data: {
        projectId: project.id, photoId: photo.id, photoVersion: live.version, timecode: '00:00:00:00', content: sanitizedContent,
        parentId: parent?.id, userId: user.id, authorName: user.name, authorEmail: user.email,
        isInternal: access.isAdmin,
        visibility: effectiveVisibility,
        annotations: data.annotations ?? undefined,
      },
    })
    if (ids.length) await tx.photoAsset.updateMany({ where: matching, data: { commentId: comment.id } })
    if (mentionIds.length) await tx.commentMention.createMany({ data: mentionIds.map(userId => ({ commentId: comment.id, userId })), skipDuplicates: true })
    return { comment, attachmentNames: assets.map(asset => asset.originalFileName || asset.fileName) }
  })
  if (result instanceof Response) return result
  void handleCommentNotifications({
    ...result, projectId: project.id, photoId: photo.id, parentId: data.parentId,
  }).catch(error => logError('[PHOTO COMMENT] Notification failed', error))
  void emitCommentInAppNotifications({ comment: result.comment, mentionedUserIds: mentionIds })
    .catch(error => logError('[PHOTO COMMENT] In-app notification failed', error))
  return NextResponse.json({ id: result.comment.id }, { status: 201 })
}
