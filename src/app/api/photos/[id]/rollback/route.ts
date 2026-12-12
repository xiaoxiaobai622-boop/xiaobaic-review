import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { recomputeProjectApprovalStatus } from '@/lib/project-approval'
import { lockPhotoProject } from '@/lib/photo-mutations'
import { photoForbidden } from '@/lib/photo-policy'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const photo = await prisma.photo.findUnique({ where: { id } })
  if (!photo) return photoForbidden()
  const access = await requireProjectAction(request, photo.projectId, 'edit')
  if (access instanceof Response) return access
  const previous = await prisma.$transaction(async tx => {
    await lockPhotoProject(tx, photo.projectId)
    const versions = await tx.photo.findMany({
      where: { projectId: photo.projectId, name: photo.name, status: { not: 'ROLLED_BACK' } },
      orderBy: { version: 'desc' },
    })
    const previousReady = versions.slice(1).find(version => version.status === 'READY')
    if (versions[0]?.id !== id || !previousReady) return null
    await tx.photo.update({
      where: { id },
      data: { status: 'ROLLED_BACK', approved: false, approvedAt: null, reviewStatus: null },
    })
    return previousReady.id
  })
  if (!previous) return NextResponse.json({ error: 'No preceding ready version' }, { status: 409 })
  await recomputeProjectApprovalStatus(photo.projectId)
  return NextResponse.json({ photoId: previous })
}
