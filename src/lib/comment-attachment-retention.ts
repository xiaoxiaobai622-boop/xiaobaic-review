import { Prisma } from '@prisma/client'
import { isSelectedCover, systemCover } from './video-cover'

type CommentHost = { projectId: string; videoId: string | null; photoId: string | null }
type LockedComment = CommentHost & { id: string; visibility: string }

// Lock a level before finding its children. The foreign keys need a key-share
// lock to add a reply or attach a file, so neither can slip into the cascade.
export async function protectCommentAttachments(
  tx: Prisma.TransactionClient, id: string, host: CommentHost, internalAllowed: boolean,
) {
  let level = await tx.$queryRaw<LockedComment[]>`
    SELECT "id", "projectId", "videoId", "photoId", "visibility"
    FROM "Comment" WHERE "id" = ${id} FOR UPDATE`
  const ids = new Set<string>()
  while (level.length) {
    for (const row of level) {
      if (row.projectId !== host.projectId || row.videoId !== host.videoId || row.photoId !== host.photoId
        || ids.has(row.id) || (!internalAllowed && row.visibility === 'INTERNAL')) return null
      ids.add(row.id)
    }
    level = await tx.$queryRaw<LockedComment[]>`
      SELECT "id", "projectId", "videoId", "photoId", "visibility"
      FROM "Comment" WHERE "parentId" IN (${Prisma.join(level.map(row => row.id))})
      ORDER BY "id" FOR UPDATE`
  }
  if (!ids.size) return null

  // Preserve real uploader/session fields. Where older rows never recorded a
  // session, reserve a non-claimable owner in the existing attachment namespace.
  // Keep the original comment id for reconciliation after ON DELETE SET NULL.
  const affected = Prisma.join([...ids])
  if (host.photoId) {
    await tx.$executeRaw`
      UPDATE "PhotoAsset"
      SET "uploadedBySessionId" = 'detached-comment:' || "commentId", "updatedAt" = CURRENT_TIMESTAMP
      WHERE "commentId" IN (${affected}) AND "uploadedBySessionId" IS NULL`
  }
  if (!host.videoId) return { cover: null }
  await tx.$executeRaw`
    UPDATE "VideoAsset"
    SET "uploadedBySessionId" = 'detached-comment:' || "commentId", "updatedAt" = CURRENT_TIMESTAMP
    WHERE "commentId" IN (${affected}) AND "uploadedBySessionId" IS NULL`
  const video = await tx.video.findFirst({
    where: { id: host.videoId, projectId: host.projectId, thumbnailPath: { not: null } },
    select: {
      id: true, projectId: true, project: { select: { teamId: true } }, thumbnailPath: true,
      assets: { where: { commentId: { in: [...ids] } }, select: { id: true, storagePath: true } },
    },
  })
  if (!video || !video.assets.some(asset => isSelectedCover(video, asset))) return { cover: null }
  const changed = await tx.video.updateMany({
    where: { id: video.id, thumbnailPath: video.thumbnailPath },
    data: { thumbnailPath: systemCover(video) },
  })
  return { cover: changed.count ? video : null }
}
