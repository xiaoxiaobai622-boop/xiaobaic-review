import { lockTeamStorage, resetStorageNotices } from './team-upload-quota'
import { prisma, INCLUDE_DELETED } from './db'
import { ProjectStatus, type Prisma, type PrismaClient } from '@prisma/client'
import { purgeDirectory, purgeFile } from './storage'
import { removeUnreferencedStorage } from './storage-references'
import { derivedPreviewPaths, parentDirectory, referencedStoragePaths } from './video-storage-paths'
import { recomputeProjectApprovalStatus } from './project-approval'
import { logError } from './logging'
import { PROJECT_RECYCLE_ITEM } from './project-recycle-policy'
import { retainSharedPreviews, stageProjectDeletion } from './project-deletion'
import { dispatchDurableTask } from './durable-tasks'

export const RECYCLE_BIN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

type RecyclePayload = {
  itemType: string
  itemName: string
  metadata?: Record<string, unknown>
  paths?: string[]
  directories?: string[]
}

export async function createRecycleBinItem(
  db: PrismaClient | Prisma.TransactionClient,
  projectId: string,
  payload: RecyclePayload,
) {
  const now = new Date()
  return db.recycleBinItem.create({
    data: {
      projectId,
      itemType: payload.itemType,
      itemName: payload.itemName,
      metadata: payload.metadata as any,
      paths: [...new Set(payload.paths || [])],
      directories: [...new Set(payload.directories || [])],
      deletedAt: now,
      expiresAt: new Date(now.getTime() + RECYCLE_BIN_RETENTION_MS),
    },
  })
}

export async function recycleSystemSample(tx: Prisma.TransactionClient, project: { id: string; title: string; status: ProjectStatus }) {
  const existing = await tx.recycleBinItem.findFirst({ where: { projectId: project.id, itemType: PROJECT_RECYCLE_ITEM } })
  if (existing) return existing
  // Archived status also closes existing public links during the undo window.
  await tx.project.update({ where: { id: project.id }, data: { status: 'ARCHIVED' } })
  return createRecycleBinItem(tx, project.id, {
    itemType: PROJECT_RECYCLE_ITEM,
    itemName: project.title,
    metadata: { previousStatus: project.status },
  })
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function photoMetadata(item: RecycleItem) {
  if (item.itemType !== 'PHOTO' && item.itemType !== 'PHOTO_ALBUM') return null
  const data = item.metadata
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const albumId = item.itemType === 'PHOTO_ALBUM' && typeof data.albumId === 'string' ? data.albumId : null
  const hasTombstone = Array.isArray(item.itemType === 'PHOTO_ALBUM' ? data.cascadedPhotoIds : data.photoIds)
  if (!hasTombstone) return null
  return { albumId, photoIds: stringArray(albumId ? data.cascadedPhotoIds : data.photoIds) }
}

export function isRestorablePhotoItem(item: RecycleItem) {
  return photoMetadata(item) !== null
}

async function photoPurgePaths(tx: Prisma.TransactionClient, ids: string[], projectId: string) {
  const items = await tx.photo.findMany({
    where: { id: { in: ids }, projectId, deletedAt: { not: null } },
    select: { id: true, name: true, storagePath: true, thumbnailPath: true, previewPath: true, assets: { select: { storagePath: true } } },
  })
  const purgeIds = items.map(photo => photo.id)
  const paths = [...new Set(items.flatMap(photo => [photo.storagePath, photo.thumbnailPath, photo.previewPath, ...photo.assets.map(asset => asset.storagePath)]).filter((path): path is string => !!path))]
  return { items, purgeIds, paths }
}

/**
 * Objects are removed before the row so a failing COS call leaves both behind and
 * the next purge pass retries, instead of losing the video and leaking its files.
 *
 * A VIDEO record lists every object its row named, including ones a co-owner still
 * claims, so ownership is settled here where the surviving rows are known: files
 * another row points at stay, and go with that row's own purge instead.
 */
export async function permanentlyDeleteRecycleBinItem(itemId: string, projectId?: string) {
  const item = await prisma.recycleBinItem.findFirst({ where: { id: itemId, ...(projectId ? { projectId } : {}) } })
  if (!item) return false
  if (item.itemType === PROJECT_RECYCLE_ITEM) {
    const taskId = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${item.projectId} FOR UPDATE`
      const current = await tx.recycleBinItem.findFirst({
        where: { id: item.id, itemType: PROJECT_RECYCLE_ITEM, project: { isSystemSample: true } },
        select: { projectId: true },
      })
      return current ? stageProjectDeletion(tx, current.projectId) : null
    })
    if (!taskId) return false
    await dispatchDurableTask(taskId)
    return true
  }
  const photo = photoMetadata(item)
  if (photo) {
    const removed = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${item.projectId} FOR UPDATE`
      if (!await tx.recycleBinItem.count({ where: { id: item.id } })) return false
      const { items, purgeIds, paths } = await photoPurgePaths(tx, photo.photoIds, item.projectId)
      const owner = await tx.project.findUniqueOrThrow({ where: { id: item.projectId }, select: { teamId: true } })
      await lockTeamStorage(tx, owner.teamId)
      await removeUnreferencedStorage(tx, paths, [], purgeFile, purgeDirectory, { photoIds: purgeIds, itemId: item.id })
      for (const row of items) {
        const replacement = await tx.photo.findFirst({
          where: { projectId: item.projectId, name: row.name, id: { notIn: purgeIds } },
          orderBy: { version: 'desc' },
        })
        if (replacement) await tx.shareLink.updateMany({
          where: { projectId: item.projectId, scopeType: 'PHOTO', scopeId: row.id },
          data: { scopeId: replacement.id },
        })
      }
      await tx.photo.deleteMany({ where: { id: { in: purgeIds } } })
      if (photo.albumId) await tx.photoAlbum.deleteMany({ where: { id: photo.albumId, projectId: item.projectId, deletedAt: { not: null } } })
      await tx.recycleBinItem.delete({ where: { id: item.id } })
      const project = await tx.project.findUnique({ where: { id: item.projectId }, select: { teamId: true } })
      if (project) await resetStorageNotices(tx, project.teamId)
      return true
    }, { timeout: 60_000 })
    if (removed) await recomputeProjectApprovalStatus(item.projectId)
    return removed
  }
  const videoId = videoIdOf(item)
  const removed = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${item.projectId} FOR UPDATE`
    const current = await tx.recycleBinItem.findUnique({
      where: { id: item.id },
      include: { project: { select: { teamId: true, applyPreviewLut: true, watermarkEnabled: true } } },
    })
    if (!current) return false
    await lockTeamStorage(tx, current.project.teamId)
    const paths = stringArray(current.paths)
    const directories = stringArray(current.directories)
    if (videoId) {
      const video = await tx.video.findFirst({
        where: { id: videoId, projectId: item.projectId, deletedAt: { not: null } },
        include: { assets: true },
      })
      if (video) {
        await retainSharedPreviews(tx, current.project, [video])
        paths.push(...referencedStoragePaths(video, video.assets), ...derivedPreviewPaths(video))
        const hls = parentDirectory(video.hlsPath)
        if (hls) directories.push(hls)
      }
    }
    await removeUnreferencedStorage(tx, paths, directories, purgeFile, purgeDirectory, {
      itemId: item.id, videoIds: videoId ? [videoId] : [],
    })
    if (videoId) await tx.video.deleteMany({ where: { id: videoId, projectId: item.projectId, deletedAt: { not: null } } })
    await tx.recycleBinItem.delete({ where: { id: item.id } })
    await resetStorageNotices(tx, current.project.teamId)
    return true
  }, { timeout: 120_000 })
  if (removed && videoId) await recomputeProjectApprovalStatus(item.projectId)
  return removed
}

type RecycleItem = { itemType: string; metadata: Prisma.JsonValue }

function videoIdOf(item: RecycleItem) {
  if (item.itemType !== 'VIDEO') return null
  const metadata = item.metadata
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null
  const videoId = (metadata as Record<string, unknown>).videoId
  return typeof videoId === 'string' ? videoId : null
}

export type RestoreOutcome =
  | { ok: true }
  | { ok: false; reason: 'NOT_FOUND' | 'UNSUPPORTED' | 'ALREADY_GONE' }

/**
 * Undoing a delete is only possible while the item is in the bin: the row and its
 * comments are still there and no storage has been reclaimed.
 */
export async function restoreRecycleBinItem(itemId: string, projectId: string): Promise<RestoreOutcome> {
  const item = await prisma.recycleBinItem.findFirst({ where: { id: itemId, projectId } })
  if (!item) return { ok: false, reason: 'NOT_FOUND' }
  if (item.itemType === PROJECT_RECYCLE_ITEM) {
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`
      if (!await tx.recycleBinItem.count({ where: {
        id: itemId, expiresAt: { gt: new Date() }, project: { isSystemSample: true },
      } })) return { ok: false, reason: 'ALREADY_GONE' }
      const metadata = item.metadata
      const previousStatus = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata.previousStatus : null
      const status = Object.values(ProjectStatus).find(value => value === previousStatus) ?? ProjectStatus.IN_REVIEW
      await tx.project.update({ where: { id: projectId }, data: { status } })
      await tx.recycleBinItem.delete({ where: { id: itemId } })
      return { ok: true }
    })
  }
  const photo = photoMetadata(item)
  if (photo) {
    const restored = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`
      if (!await tx.recycleBinItem.count({ where: { id: item.id, expiresAt: { gt: new Date() } } })) return false
      if (photo.albumId) {
        const album = await tx.photoAlbum.findFirst({ where: { id: photo.albumId, projectId, deletedAt: { not: null } } })
        if (!album) return false
        let name = album.name
        for (let suffix = 1; await tx.photoAlbum.count({ where: { projectId, name } }); suffix++) {
          name = `${album.name} (恢复${suffix === 1 ? '' : ` ${suffix}`})`
        }
        await tx.photoAlbum.update({ where: { id: album.id }, data: { deletedAt: null, name } })
      } else {
        const restoreRows = await tx.photo.findMany({
          where: { id: { in: photo.photoIds }, projectId, deletedAt: { not: null } },
          select: { id: true, albumId: true, name: true, album: { select: { deletedAt: true } } },
        })
        if (!restoreRows.length) return false
        for (const row of restoreRows) {
          const sibling = await tx.photo.findFirst({ where: { projectId, name: row.name }, orderBy: { version: 'desc' } })
          if (sibling || row.album?.deletedAt) {
            await tx.photo.update({ where: { id: row.id }, data: { albumId: sibling ? sibling.albumId : null } })
          }
        }
      }
      await tx.photo.updateMany({ where: { id: { in: photo.photoIds }, projectId, deletedAt: { not: null } }, data: { deletedAt: null } })
      await tx.recycleBinItem.delete({ where: { id: item.id } })
      const project = await tx.project.findUnique({ where: { id: item.projectId }, select: { teamId: true } })
      if (project) await resetStorageNotices(tx, project.teamId)
      return true
    })
    if (!restored) return { ok: false, reason: 'ALREADY_GONE' }
    await recomputeProjectApprovalStatus(projectId)
    return { ok: true }
  }
  const videoId = videoIdOf(item)
  if (!videoId) return { ok: false, reason: 'UNSUPPORTED' }

  const video = await prisma.video.findUnique({
    where: { id: videoId, deletedAt: INCLUDE_DELETED },
    select: { id: true, deletedAt: true },
  })
  if (!video || !video.deletedAt) return { ok: false, reason: 'ALREADY_GONE' }

  const restored = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`
    if (!await tx.recycleBinItem.count({ where: { id: item.id, projectId, expiresAt: { gt: new Date() } } })) return false
    const update = await tx.video.updateMany({ where: { id: videoId, projectId, deletedAt: { not: null } }, data: { deletedAt: null } })
    if (!update.count) return false
    await tx.recycleBinItem.delete({ where: { id: item.id } })
    return true
  })
  if (!restored) return { ok: false, reason: 'ALREADY_GONE' }
  // Restoring an approved version can complete a group again, so the project flag
  // moves both ways across the recycle bin, not just on the way in.
  await recomputeProjectApprovalStatus(projectId)
  return { ok: true }
}

export type PurgeOutcome = { purged: number; failed: Array<{ itemId: string; reason: string }> }

/**
 * Emptying the bin by hand is the same per-item purge the retention worker already
 * runs, one row at a time: an id that belongs to another project simply is not found,
 * and an object COS refuses keeps its row so the next pass retries it. Reporting the
 * failures rather than aborting the batch is the point — half a cleared bin is still
 * progress, and the caller has to be able to say which records are left.
 */
export async function purgeRecycleBinItems(projectId: string, itemIds: string[]): Promise<PurgeOutcome> {
  const failed: PurgeOutcome['failed'] = []
  let purged = 0
  for (const itemId of itemIds) {
    try {
      if (await permanentlyDeleteRecycleBinItem(itemId, projectId)) purged++
      else failed.push({ itemId, reason: 'NOT_FOUND' })
    } catch (error) {
      logError(`[RECYCLE_BIN] Failed to purge item ${itemId}`, error)
      failed.push({ itemId, reason: 'DELETE_FAILED' })
    }
  }
  return { purged, failed }
}

export async function purgeExpiredRecycleBinItems() {
  const items = await prisma.recycleBinItem.findMany({
    where: { expiresAt: { lte: new Date() } },
    select: { id: true },
  })
  let purged = 0
  for (const item of items) {
    try {
      if (await permanentlyDeleteRecycleBinItem(item.id)) purged++
    } catch (error) {
      logError(`[RECYCLE_BIN] Failed to purge item ${item.id}`, error)
    }
  }
  return purged
}
