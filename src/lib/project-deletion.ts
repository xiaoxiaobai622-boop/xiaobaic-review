import type { Prisma } from '@prisma/client'
import { recordDurableTask } from './durable-tasks'
import { isSystemSharedStorageKey, teamProjectStorageKey } from './storage-keys'

/** The caller holds the project row lock and has checked deletion permissions. */
export async function stageProjectDeletion(tx: Prisma.TransactionClient, projectId: string) {
  const project = await tx.project.findUniqueOrThrow({
    where: { id: projectId },
    include: {
      // Include versions and photos already in the bin, together with their assets.
      videos: { include: { assets: true } },
      projectUploads: true,
      photos: { include: { assets: true } },
    },
  })
  const paths = [
    ...project.videos.flatMap(video => [
      video.originalStoragePath, video.preview2160Path, video.preview1080Path, video.preview720Path,
      video.hlsPath, video.sourceQualityPath, video.cleanPreview2160Path, video.cleanPreview1080Path,
      video.cleanPreview720Path, video.thumbnailPath, ...video.assets.map(asset => asset.storagePath),
    ]),
    ...project.projectUploads.flatMap(upload => [upload.storagePath, upload.thumbnailPath]),
    ...project.photos.flatMap(photo => [photo.storagePath, photo.thumbnailPath, photo.previewPath, ...photo.assets.map(asset => asset.storagePath)]),
  ].filter((path): path is string => Boolean(path) && !isSystemSharedStorageKey(path))

  const task = await recordDurableTask(tx, 'DELETE_STORAGE', `delete-project-storage:${projectId}`, {
    paths: [...new Set(paths)],
    directories: project.isSystemSample ? [] : [teamProjectStorageKey(project.teamId, projectId)],
  })

  // Keep the audit trail without personal details from the deleted project.
  await tx.securityEvent.updateMany({
    where: { projectId },
    data: { ipAddress: null, referer: null, videoId: null, sessionId: null, details: { scrubbed: 'PROJECT_DELETED' } },
  })
  await tx.project.delete({ where: { id: projectId } })
  return task.id
}
