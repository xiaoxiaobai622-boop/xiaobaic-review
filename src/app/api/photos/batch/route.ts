import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { photoForbidden } from '@/lib/photo-policy'
import { requireProjectAction } from '@/lib/project-authorization'
import { recomputeProjectApprovalStatus } from '@/lib/project-approval'
import { lockPhotoProject, recyclePhotos } from '@/lib/photo-mutations'

const payload = z.object({
  projectId: z.string().min(1),
  photoIds: z.array(z.string().min(1)).min(1).max(200),
}).and(z.discriminatedUnion('action', [
  z.object({ action: z.literal('move'), albumId: z.string().min(1).nullable() }),
  z.object({ action: z.literal('reviewStatus'), reviewStatus: z.enum(['PENDING_REVIEW', 'IN_REVIEW', 'FEEDBACK_COMPLETE', 'APPROVED']).nullable() }),
  z.object({ action: z.literal('delete') }),
]))

export async function POST(request: NextRequest) {
  const parsed = payload.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid batch' }, { status: 400 })
  const data = parsed.data
  const { projectId } = data
  const access = await requireProjectAction(request, projectId, data.action === 'delete' ? 'delete' : 'edit')
  if (access instanceof Response) return access
  const ids = [...new Set(data.photoIds)]
  const result = await prisma.$transaction(async tx => {
    await lockPhotoProject(tx, projectId)
    const selected = await tx.photo.findMany({ where: { projectId, id: { in: ids } } })
    if (selected.length !== ids.length) return photoForbidden()
    const group = { projectId, name: { in: selected.map(row => row.name) } }
    if (data.action === 'move') {
      if (data.albumId && !await tx.photoAlbum.count({ where: { projectId, id: data.albumId } })) return photoForbidden()
      const moving = await tx.photo.findMany({ where: group, select: { id: true } })
      await tx.photoAlbum.updateMany({
        where: { projectId, id: { not: data.albumId ?? '' }, coverPhotoId: { in: moving.map(row => row.id) } },
        data: { coverPhotoId: null },
      })
      await tx.photo.updateMany({ where: { ...group, deletedAt: null }, data: { albumId: data.albumId } })
    } else if (data.action === 'delete') {
      const photos = await tx.photo.findMany({ where: group })
      for (const name of new Set(photos.map(row => row.name))) {
        await recyclePhotos(tx, projectId, photos.filter(row => row.name === name))
      }
    } else {
      const approved = data.reviewStatus === 'APPROVED'
      if (approved && selected.some(photo => photo.status !== 'READY')) return NextResponse.json({ error: 'Photos must be ready for approval' }, { status: 409 })
      await tx.photo.updateMany({
        where: { projectId, id: { in: ids } },
        data: { reviewStatus: data.reviewStatus, approved, approvedAt: approved ? new Date() : null },
      })
    }
    return NextResponse.json({ ok: true })
  })
  if (result.ok) await recomputeProjectApprovalStatus(projectId)
  return result
}
