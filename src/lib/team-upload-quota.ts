import type { Prisma } from '@prisma/client'
import { NextResponse } from 'next/server'
import { prisma } from './db'
import { checkTeamStorageQuota, getTeamStorageBreakdown, getTeamQuota } from './platform-access'
import { getTeamEntitlements, type TeamEntitlements } from './team-entitlements'

export async function lockTeamStorage(tx: Prisma.TransactionClient, teamId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('team-storage'), hashtext(${teamId}))`
}

export async function getUploadLimitGB(tx: Prisma.TransactionClient, teamId: string, plan: TeamEntitlements) {
  const [global, team] = await Promise.all([
    tx.settings.findUnique({ where: { id: 'default' }, select: { maxUploadSizeGB: true } }),
    tx.teamSettings.findUnique({ where: { teamId }, select: { maxUploadSizeGB: true } }),
  ])
  return Math.min(global?.maxUploadSizeGB ?? 1, team?.maxUploadSizeGB ?? Infinity, plan.displayPlan === 'CREATOR' ? 1 : Infinity)
}

// The pending upload row itself reserves bytes until completion or cleanup.
export async function uploadDenial(tx: Prisma.TransactionClient, teamId: string, size: number, reserved = false, external = false) {
  await lockTeamStorage(tx, teamId)
  const plan = await getTeamEntitlements(teamId, tx)
  if (external && !plan.canCollectExternalFiles) {
    return NextResponse.json({ error: '当前团队套餐未开放外部文件收录' }, { status: 403 })
  }
  const maximum = await getUploadLimitGB(tx, teamId, plan)
  if (!Number.isSafeInteger(size) || size <= 0 || size > maximum * 1024 ** 3) {
    return NextResponse.json({ error: '文件大小超过单文件上传上限' }, { status: 413 })
  }
  const capacity = await checkTeamStorageQuota(teamId, reserved ? 0 : size, tx, plan)
  if (!capacity.allowed && capacity.unresolvedObjects) {
    return NextResponse.json({ error: '请联系管理员核对大小未知的文件', code: 'STORAGE_SIZE_UNKNOWN' }, { status: 409 })
  }
  if (!capacity.allowed) {
    return NextResponse.json({ error: '团队存储空间不足，请清理旧素材和回收站', code: 'STORAGE_QUOTA_EXCEEDED' }, { status: 413 })
  }
  return null
}

export async function reserveUpload<T>(teamId: string, size: number, create: (tx: Prisma.TransactionClient) => Promise<T>, external = false) {
  return prisma.$transaction(async tx => {
    const denied = await uploadDenial(tx, teamId, size, false, external)
    return denied ?? create(tx)
  })
}

export type UploadTarget = { videoId?: string; photoId?: string; assetId?: string; projectUploadId?: string }

export async function validateUploadTarget(target: UploadTarget, size: number, tx?: Prisma.TransactionClient): Promise<Response | null> {
  if (!tx) return prisma.$transaction(db => validateUploadTarget(target, size, db))

  const { videoId, photoId, assetId, projectUploadId } = target
  const invalid = () => NextResponse.json({ error: '上传记录或文件大小不匹配' }, { status: 400 })
  if ([videoId, photoId, assetId, projectUploadId].filter(Boolean).length !== 1) return invalid()
  const project = { select: { teamId: true, team: { select: { status: true } } } } as const
  const row = videoId
    ? await tx.video.findFirst({ where: { id: videoId, status: 'UPLOADING' }, select: { originalFileSize: true, project } })
    : photoId
      ? await tx.photo.findFirst({ where: { id: photoId, uploadCompletedAt: null }, select: { fileSize: true, project } })
      : assetId
        ? await tx.videoAsset.findFirst({ where: { id: assetId, uploadCompletedAt: null }, select: { fileSize: true, video: { select: { project } } } })
        : await tx.projectUpload.findFirst({ where: { id: projectUploadId, uploadCompletedAt: null }, select: { fileSize: true, project } })
  if (!row || !Number.isSafeInteger(size) || BigInt(size) !== ('originalFileSize' in row ? row.originalFileSize : row.fileSize)) return invalid()
  const owner = 'video' in row ? row.video.project : row.project
  if (owner.team.status !== 'ACTIVE') return invalid()
  return uploadDenial(tx, owner.teamId, size, true, !!projectUploadId)
}

// Clear every member's receipt only after actual usage falls below the limit.
export async function resetStorageNotices(tx: Prisma.TransactionClient, teamId: string) {
  await lockTeamStorage(tx, teamId)
  if (!await tx.teamStorageNotice.count({ where: { teamId } })) return
  const [quota, storage] = await Promise.all([getTeamQuota(teamId, tx), getTeamStorageBreakdown(teamId, tx)])
  if (quota.maxStorageGB <= 0 || storage.totalBytes < BigInt(quota.maxStorageGB) * BigInt(1024 ** 3)) {
    await tx.teamStorageNotice.deleteMany({ where: { teamId } })
  }
}
