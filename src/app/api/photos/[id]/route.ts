import { NextRequest, NextResponse } from 'next/server'
import { handleApprovalNotification } from '@/lib/notifications'
import { emitApprovalInAppNotification } from '@/lib/in-app-notifications/emit'
import { isSmtpConfigured } from '@/lib/settings'
import { logError } from '@/lib/logging'
import { getCurrentUserFromRequest } from '@/lib/auth'
import { z } from 'zod'
import { INCLUDE_DELETED, prisma } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { recomputeProjectApprovalStatus } from '@/lib/project-approval'
import { lockPhotoProject, recyclePhotos } from '@/lib/photo-mutations'
import { photoAccess, photoForbidden } from '@/lib/photo-policy'
import { VIDEO_REVIEW_STATUS_OPTIONS } from '@/lib/video-review-status'

export const runtime = 'nodejs'

const statusValues = VIDEO_REVIEW_STATUS_OPTIONS.map(option => option.value)
const updateSchema = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  albumId: z.string().min(1).nullable().optional(),
  moveGroup: z.boolean().optional(),
  approved: z.boolean().optional(),
  reviewStatus: z.enum(statusValues).nullable().optional(),
})

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const parsed = updateSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid photo update' }, { status: 400 })
  const { name, albumId, moveGroup, approved, reviewStatus } = parsed.data
  const photo = await prisma.photo.findUnique({ where: { id } })
  if (!photo) return photoForbidden()
  const { projectId } = photo
  const approval = reviewStatus !== undefined ? reviewStatus === 'APPROVED' : approved
  const editor = await requireProjectAction(request, projectId, 'edit')
  if (editor instanceof Response || request.headers.has('x-share-token')) {
    if (approved === undefined || name !== undefined || albumId !== undefined || reviewStatus !== undefined) return editor instanceof Response ? editor : photoForbidden()
    const auth = await photoAccess(request, id, 'approve')
    if (auth instanceof Response) return auth
    if (auth.access.isAdmin || !auth.project.clientCanApprove || !await getCurrentUserFromRequest(request)) return photoForbidden()
  }
  const result = await prisma.$transaction(async tx => {
    await lockPhotoProject(tx, projectId)
    const current = await tx.photo.findUnique({ where: { id } })
    if (!current) return photoForbidden()
    if (approval === true && current.status !== 'READY') {
      return NextResponse.json({ error: 'Photo must be ready for approval' }, { status: 409 })
    }
    const group = { projectId, name: current.name }
    if (albumId && !await tx.photoAlbum.count({ where: { projectId, id: albumId } })) return photoForbidden()
    if (name !== undefined && name !== current.name) {
      if (await tx.photo.count({ where: { projectId, name, deletedAt: INCLUDE_DELETED } })) {
        return NextResponse.json({ error: 'Photo name already exists' }, { status: 409 })
      }
      await tx.photo.updateMany({ where: group, data: { name } })
    }
    if (albumId !== undefined) {
      const matching = moveGroup ? { projectId, name: name ?? current.name } : { id }
      const moving = await tx.photo.findMany({ where: matching, select: { id: true } })
      await tx.photoAlbum.updateMany({
        where: { projectId, id: { not: albumId ?? '' }, coverPhotoId: { in: moving.map(row => row.id) } },
        data: { coverPhotoId: null },
      })
      await tx.photo.updateMany({ where: matching, data: { albumId } })
    }
    if (reviewStatus !== undefined || approved !== undefined) {
      await tx.photo.update({ where: { id }, data: {
        ...(approval !== undefined ? { approved: approval, approvedAt: approval ? current.approvedAt ?? new Date() : null } : {}),
        reviewStatus: reviewStatus !== undefined ? reviewStatus : approved ? 'APPROVED' : 'PENDING_REVIEW',
      } })
    }
    return NextResponse.json({ ok: true })
  })
  if (result.ok) {
    const before = await prisma.project.findUnique({ where: { id: projectId }, select: { status: true } })
    await recomputeProjectApprovalStatus(projectId)
    if (approval !== undefined && approval !== photo.approved) {
      const [actor, project] = await Promise.all([
        getCurrentUserFromRequest(request),
        prisma.project.findUnique({ where: { id: projectId } }),
      ])
      if (project) {
        const isComplete = before?.status !== 'APPROVED' && project.status === 'APPROVED'
        void emitApprovalInAppNotification({
          projectId, photoId: id, approved: approval, isComplete, actorUserId: actor?.id, actorName: actor?.name,
        }).catch(error => logError('[PHOTO APPROVAL] In-app notification failed', error))
        void isSmtpConfigured().then(configured => configured ? handleApprovalNotification({
          project, video: { id, name: photo.name, versionLabel: photo.versionLabel },
          approved: approval, isComplete, authorName: actor?.name, authorEmail: actor?.email,
        }) : undefined).catch(error => logError('[PHOTO APPROVAL] Notification failed', error))
      }
    }
  }
  return result
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const photo = await prisma.photo.findUnique({ where: { id } })
  if (!photo) return photoForbidden()
  const access = await requireProjectAction(request, photo.projectId, photo.uploadCompletedAt ? 'delete' : 'edit')
  if (access instanceof Response) return access
  const group = request.nextUrl.searchParams.get('group') === 'true'
  await prisma.$transaction(async tx => {
    await lockPhotoProject(tx, photo.projectId)
    const current = await tx.photo.findUnique({ where: { id } })
    if (!current) return
    if (!current.uploadCompletedAt && !group) {
      await tx.photo.delete({ where: { id } })
      return
    }
    const photos = group ? await tx.photo.findMany({ where: { projectId: current.projectId, name: current.name } }) : [current]
    await recyclePhotos(tx, current.projectId, photos)
  })
  await recomputeProjectApprovalStatus(photo.projectId)
  return NextResponse.json({ ok: true })
}
