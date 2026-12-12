import type { NextRequest } from 'next/server'
import { prisma } from '@/lib/db'
import { photoForbidden } from '@/lib/photo-policy'
import { DELETE as deletePhoto } from '@/app/api/photos/[id]/route'

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string; albumId: string; photoId: string }> }) {
  const { id: projectId, albumId, photoId } = await params
  if (!await prisma.photo.count({ where: { projectId, albumId, id: photoId } })) return photoForbidden()
  return deletePhoto(request, { params: Promise.resolve({ id: photoId }) })
}
