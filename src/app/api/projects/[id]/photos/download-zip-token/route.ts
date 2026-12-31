import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { prisma } from '@/lib/db'
import { photoProjectAccess, photoForbidden } from '@/lib/photo-policy'
import { generatePhotoAccessToken } from '@/lib/photo-access'
import { getRedis } from '@/lib/redis'
import { rateLimit } from '@/lib/rate-limit'
import { requireProjectCapability } from '@/lib/team-entitlements'

const payload = z.object({ includeAssets: z.boolean().optional() }).and(z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('selection'), albumId: z.string().optional(), photoIds: z.array(z.string().min(1)).min(1).max(200) }),
  z.object({ scope: z.literal('album'), albumId: z.string().min(1) }),
  z.object({ scope: z.literal('project') }),
]))

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const limited = await rateLimit(request, { windowMs: 60_000, maxRequests: 30, message: 'Too many downloads' }, 'photo-zip')
  if (limited) return limited
  const parsed = payload.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid ZIP selection' }, { status: 400 })
  const auth = await photoProjectAccess(request, id, 'download')
  if (auth instanceof Response) return auth
  if (!auth.project.allowPhotoDownload) return photoForbidden()

  const planDenied = await requireProjectCapability(id, 'asset_download', auth.access)
  if (planDenied) return planDenied
  const input = parsed.data
  const albumId = input.scope === 'project' ? undefined : input.albumId
  if (input.scope === 'project' && auth.scope.scopeType !== 'PROJECT') return photoForbidden()
  if (input.scope === 'album' && auth.scope.scopeType !== 'PROJECT' && (
    auth.scope.scopeType !== 'PHOTO_ALBUM' || auth.scope.scopeId !== albumId
  )) return photoForbidden()

  const requestedIds = input.scope === 'selection' ? [...new Set(input.photoIds)] : null
  const photos = await prisma.photo.findMany({
    where: { AND: [
      auth.where,
      { uploadCompletedAt: { not: null } },
      ...(albumId ? [{ albumId }] : []),
      ...(requestedIds ? [{ id: { in: requestedIds } }] : [{ status: { not: 'ROLLED_BACK' as const } }]),
    ] },
    orderBy: [{ name: 'asc' }, { version: 'desc' }],
    ...(requestedIds ? {} : { distinct: ['name' as const] }),
    select: { id: true },
  })
  if (requestedIds && requestedIds.length !== photos.length) return photoForbidden()
  if (!photos.length) return NextResponse.json({ error: 'No photos found' }, { status: 404 })
  const token = randomBytes(24).toString('base64url')
  const accessToken = await generatePhotoAccessToken(auth, request)
  await getRedis().setex(`photo_zip:${token}`, 15 * 60, JSON.stringify({
    projectId: id, scope: input.scope, photoIds: photos.map(photo => photo.id), albumId, includeAssets: input.includeAssets, accessToken,
  }))
  return NextResponse.json({ url: `/api/content/photos-zip/${token}` })
}
