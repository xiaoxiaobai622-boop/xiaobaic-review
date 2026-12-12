import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma, LIVE_PHOTO } from '@/lib/db'
import { photoProjectAccess } from '@/lib/photo-policy'
import { generatePhotoAccessToken } from '@/lib/photo-access'
import { requireProjectAction } from '@/lib/project-authorization'
import { lockPhotoProject } from '@/lib/photo-mutations'

type Context = { params: Promise<{ id: string }> }
const nameSchema = z.object({ name: z.string().trim().min(1).max(100) })

export async function GET(request: NextRequest, { params }: Context) {
  const { id: projectId } = await params
  const auth = await photoProjectAccess(request, projectId)
  if (auth instanceof Response) return auth
  const { scope, where } = auth
  const contentToken = await generatePhotoAccessToken(auth, request)
  if (scope.scopeType === 'PHOTO' || scope.scopeType === 'PHOTO_VERSION') return NextResponse.json({ albums: [], contentToken })
  const albums = await prisma.photoAlbum.findMany({
    where: { projectId, ...(scope.scopeType === 'PHOTO_ALBUM' ? { id: scope.scopeId ?? '' } : {}) },
    orderBy: { name: 'asc' },
    include: { photos: {
      where: { AND: [where, LIVE_PHOTO, { status: { not: 'ROLLED_BACK' } }] },
      orderBy: [{ name: 'asc' }, { version: 'desc' }],
      select: { id: true, name: true, thumbnailPath: true, status: true },
    } },
  })
  return NextResponse.json({
    contentToken,
    albums: albums.map(({ photos, ...album }) => {
      const ready = photos.filter(photo => photo.status === 'READY' && photo.thumbnailPath)
      const cover = ready.find(photo => photo.id === album.coverPhotoId)
      const unique = new Map<string, string>()
      for (const photo of ready) if (!unique.has(photo.name)) unique.set(photo.name, photo.id)
      if (cover) unique.delete(cover.name)
      const coverPhotoIds = [...(cover ? [cover.id] : []), ...unique.values()].slice(0, 3)
      return { ...album, photoCount: new Set(photos.map(photo => photo.name)).size, coverPhotoIds, coverPhotoId: coverPhotoIds[0] ?? null, contentToken }
    }),
  })
}

export async function POST(request: NextRequest, { params }: Context) {
  const { id: projectId } = await params
  const access = await requireProjectAction(request, projectId, 'edit')
  if (access instanceof Response) return access
  const parsed = nameSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid album name' }, { status: 400 })
  return prisma.$transaction(async tx => {
    await lockPhotoProject(tx, projectId)
    const { name } = parsed.data
    if (await tx.photoAlbum.count({ where: { projectId, name } })) return NextResponse.json({ error: 'Album name already exists' }, { status: 409 })
    const album = await tx.photoAlbum.create({ data: { projectId, name } })
    return NextResponse.json({ album: { ...album, photoCount: 0, coverPhotoIds: [] } }, { status: 201 })
  })
}
