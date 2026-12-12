import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { lockPhotoProject, recyclePhotos } from '@/lib/photo-mutations'
import { recomputeProjectApprovalStatus } from '@/lib/project-approval'
import { photoForbidden } from '@/lib/photo-policy'

type Context = { params: Promise<{ id: string; albumId: string }> }
const albumPatch = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  coverPhotoId: z.string().min(1).nullable().optional(),
})

export async function PATCH(request: NextRequest, { params }: Context) {
  const { id: projectId, albumId } = await params
  const access = await requireProjectAction(request, projectId, 'edit')
  if (access instanceof Response) return access
  const parsed = albumPatch.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid album update' }, { status: 400 })
  return prisma.$transaction(async tx => {
    await lockPhotoProject(tx, projectId)
    if (!await tx.photoAlbum.findFirst({ where: { id: albumId, projectId } })) return photoForbidden()
    const { name, coverPhotoId } = parsed.data
    if (name && await tx.photoAlbum.count({ where: { projectId, name, id: { not: albumId } } })) {
      return NextResponse.json({ error: 'Album name already exists' }, { status: 409 })
    }
    if (coverPhotoId && !await tx.photo.findFirst({ where: { id: coverPhotoId, projectId, albumId, status: 'READY' } })) return photoForbidden()
    const album = await tx.photoAlbum.update({ where: { id: albumId }, data: parsed.data })
    return NextResponse.json({ album })
  })
}

export async function DELETE(request: NextRequest, { params }: Context) {
  const { id: projectId, albumId } = await params
  const access = await requireProjectAction(request, projectId, 'edit')
  if (access instanceof Response) return access
  const deleted = await prisma.$transaction(async tx => {
    await lockPhotoProject(tx, projectId)
    const album = await tx.photoAlbum.findFirst({ where: { id: albumId, projectId } })
    if (!album) return false
    const photos = await tx.photo.findMany({ where: { projectId, albumId }, select: { id: true, name: true } })
    await recyclePhotos(tx, projectId, photos, album)
    return true
  })
  if (!deleted) return photoForbidden()
  await recomputeProjectApprovalStatus(projectId)
  return NextResponse.json({ ok: true })
}
