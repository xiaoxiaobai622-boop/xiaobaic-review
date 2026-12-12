import type { Photo, Prisma } from '@prisma/client'
import { createRecycleBinItem } from './recycle-bin'

export async function lockPhotoProject(tx: Prisma.TransactionClient, projectId: string) {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`
}

export async function recyclePhotos(
  tx: Prisma.TransactionClient,
  projectId: string,
  photos: Pick<Photo, 'id' | 'name'>[],
  album?: { id: string; name: string },
) {
  const ids = photos.map(photo => photo.id)
  if (ids.length === 0 && !album) return
  const now = new Date()
  await tx.photo.updateMany({ where: { id: { in: ids }, projectId, deletedAt: null }, data: { deletedAt: now } })
  if (album) await tx.photoAlbum.update({ where: { id: album.id }, data: { deletedAt: now } })
  await createRecycleBinItem(tx, projectId, album ? {
    itemType: 'PHOTO_ALBUM',
    itemName: album.name,
    metadata: { albumId: album.id, cascadedPhotoIds: ids },
  } : {
    itemType: 'PHOTO',
    itemName: photos[0].name,
    metadata: { photoIds: ids },
  })
}
