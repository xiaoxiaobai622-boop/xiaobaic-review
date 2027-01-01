import { randomUUID } from 'node:crypto'
import { prisma } from './db'
import { getTeamQuota, getTeamStorageBreakdown } from './platform-access'
import { getTeamEntitlements } from './team-entitlements'
import { lockTeamStorage } from './team-upload-quota'

export const NOTICE_LEASE_MS = 6000
type Action = 'claim' | 'verify' | 'ack' | 'release'

export async function claimStorageNotice(teamId: string, userId: string, action: Action = 'claim', leaseId?: string) {
  return prisma.$transaction(async tx => {
    await lockTeamStorage(tx, teamId)
    const key = { teamId, userId }
    const where = { teamId_userId: key }
    const receipt = await tx.teamStorageNotice.findUnique({ where })
    if (action !== 'claim' && (!leaseId || receipt?.leaseId !== leaseId || receipt.shownAt)) return null
    if (action === 'release') {
      await tx.teamStorageNotice.deleteMany({ where: { ...key, leaseId, shownAt: null } })
      return null
    }
    const membership = await tx.teamMember.findFirst({
      where: { teamId, userId, status: 'ACTIVE', team: { status: 'ACTIVE' } },
      select: { role: true, team: { select: { name: true } } },
    })
    if (!membership) return null
    const plan = await getTeamEntitlements(teamId, tx)
    const [quota, storage] = await Promise.all([getTeamQuota(teamId, tx, plan), getTeamStorageBreakdown(teamId, tx)])
    const limit = BigInt(quota.maxStorageGB) * BigInt(1024 ** 3)
    if (limit <= 0 || storage.totalBytes < limit) {
      await tx.teamStorageNotice.deleteMany({ where: { teamId } })
      return null
    }
    const now = new Date()
    const activeLease = !!receipt?.leaseUntil && receipt.leaseUntil > now
    if (action !== 'claim' && !activeLease) return null
    if (action === 'ack') {
      await tx.teamStorageNotice.update({ where, data: { shownAt: now, leaseUntil: null } })
      return null
    }
    if (receipt?.shownAt || (action === 'claim' && activeLease)) return null
    const id = action === 'claim' ? randomUUID() : leaseId!
    const lease = { leaseId: id, leaseUntil: new Date(now.getTime() + NOTICE_LEASE_MS) }
    await tx.teamStorageNotice.upsert({ where, create: { ...key, ...lease }, update: lease })
    return {
      teamId, leaseId: id, name: membership.team.name, plan: plan.displayPlan, canManage: membership.role !== 'MEMBER',
      reserved: String(storage.reservedBytes), used: String(storage.totalBytes), limit: String(limit), recycle: String(storage.recycleBinBytes),
    }
  })
}
