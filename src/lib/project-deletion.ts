import type { Prisma, Video } from '@prisma/client'
import { INCLUDE_DELETED } from './db'
import { lockTeamStorage, resetStorageNotices } from './team-upload-quota'
import { derivedPreviewPaths, parentDirectory, referencedStoragePaths } from './video-storage-paths'
import { recordDurableTask } from './durable-tasks'
import { isSystemSharedStorageKey, teamProjectStorageKey } from './storage-keys'

function stringKeys(value: Prisma.JsonValue) {
  return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string') : []
}

/** A READY alias may only name the original. Preserve the worker's regular
 * 720p output for compatible aliases, never a clean or source-quality path. */
export async function retainSharedPreviews(
  tx: Prisma.TransactionClient,
  project: { teamId: string; applyPreviewLut: boolean; watermarkEnabled: boolean },
  videos: Video[],
) {
  const sources = videos.filter(video => video.status === 'READY' && video.preview720Path &&
    video.preview720Path !== video.originalStoragePath && video.preview720Path !== video.cleanPreview720Path &&
    video.preview720Path !== video.sourceQualityPath && video.preview720Path !== video.preview1080Path &&
    video.preview720Path !== video.preview2160Path && !isSystemSharedStorageKey(video.preview720Path))
  if (!sources.length) return
  const aliases = await tx.video.findMany({
    where: {
      id: { notIn: videos.map(video => video.id) }, deletedAt: INCLUDE_DELETED,
      originalStoragePath: { in: sources.map(video => video.originalStoragePath) },
      status: 'READY', preview720Path: null, hlsPath: null,
      project: { teamId: project.teamId, applyPreviewLut: project.applyPreviewLut, watermarkEnabled: project.watermarkEnabled },
    },
    select: { id: true, originalStoragePath: true, originalFileSize: true },
  })
  for (const alias of aliases) {
    const source = sources.find(video => video.originalStoragePath === alias.originalStoragePath &&
      video.originalFileSize === alias.originalFileSize)
    if (source) await tx.video.updateMany({
      where: { id: alias.id, preview720Path: null, originalStoragePath: alias.originalStoragePath },
      data: { preview720Path: source.preview720Path },
    })
  }
}

/** The caller holds the project row lock and has checked deletion permissions. */
export async function stageProjectDeletion(tx: Prisma.TransactionClient, projectId: string) {
  const project = await tx.project.findUniqueOrThrow({
    where: { id: projectId },
    include: {
      // Include versions and photos already in the bin, together with their assets.
      videos: { include: { assets: true } },
      projectUploads: true,
      recycleBinItems: true,
      photos: { include: { assets: true } },
    },
  })
  await lockTeamStorage(tx, project.teamId)
  const paths = [
    ...project.videos.flatMap(video => [...referencedStoragePaths(video, video.assets), ...derivedPreviewPaths(video)]),
    ...project.recycleBinItems.flatMap(item => stringKeys(item.paths)),
    ...project.projectUploads.flatMap(upload => [upload.storagePath, upload.thumbnailPath]),
    ...project.photos.flatMap(photo => [photo.storagePath, photo.thumbnailPath, photo.previewPath, ...photo.assets.map(asset => asset.storagePath)]),
  ].filter((path): path is string => Boolean(path) && !isSystemSharedStorageKey(path))

  const directories = [
    ...project.recycleBinItems.flatMap(item => stringKeys(item.directories)),
    ...project.videos.map(video => parentDirectory(video.hlsPath)),
    ...(project.isSystemSample ? [] : [teamProjectStorageKey(project.teamId, projectId)]),
  ].filter((value): value is string => !!value && !isSystemSharedStorageKey(value))
  await retainSharedPreviews(tx, project, project.videos)
  const task = await recordDurableTask(tx, 'DELETE_STORAGE', `delete-project-storage:${projectId}`, {
    teamId: project.teamId,
    paths: [...new Set(paths)],
    directories: [...new Set(directories)],
  })

  // Keep the audit trail without personal details from the deleted project.
  await tx.securityEvent.updateMany({
    where: { projectId },
    data: { ipAddress: null, referer: null, videoId: null, sessionId: null, details: { scrubbed: 'PROJECT_DELETED' } },
  })
  await tx.project.delete({ where: { id: projectId } })
  await resetStorageNotices(tx, project.teamId)
  return task.id
}
