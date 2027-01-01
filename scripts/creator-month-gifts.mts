import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import type { Prisma } from '@prisma/client'
import { prisma } from '../src/lib/db'
import { addBeijingMonths, betaGiftSelect, legacyGrantSelect } from '../src/lib/beta-gift'
import { CREATOR_GIFT_ID } from '../src/lib/creator-gift'
import { resolveTeamEntitlements } from '../src/lib/team-entitlements'
import { DEFAULT_TEAM_QUOTA, effectiveQuota, getTeamStorageSummaries } from '../src/lib/platform-access'

const { values: args } = parseArgs({ options: {
  preview: { type: 'boolean' }, apply: { type: 'boolean' }, rollback: { type: 'boolean' },
  file: { type: 'string' }, start: { type: 'string' }, batch: { type: 'string' },
  sha256: { type: 'string' }, actor: { type: 'string' }, reason: { type: 'string' },
} })
const hash = (data: string) => createHash('sha256').update(data).digest('hex')
const json = (data: unknown) => JSON.stringify(data, (_, value) => typeof value === 'bigint' ? String(value) : value)
const required = (key: keyof typeof args) => {
  const value = args[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error('缺少参数 ' + key)
  return value.trim()
}

async function inventory(tx: Prisma.TransactionClient, start: Date, batch: string) {
  const end = addBeijingMonths(start, 1)
  const teams = await tx.team.findMany({
    orderBy: { id: 'asc' },
    select: {
      id: true, name: true, createdAt: true, status: true, subscriptionPlan: true, subscriptionExpiresAt: true,
      betaGift: { select: betaGiftSelect }, quota: true,
      featureGrants: { select: legacyGrantSelect, orderBy: { featureKey: 'asc' } },
      _count: { select: { members: { where: { status: 'ACTIVE' } } } },
    },
  })
  const usage = await getTeamStorageSummaries(teams.map(team => team.id), tx)
  const rows = teams.map(team => {
    const eligible = team.createdAt < start
    const storage = usage.get(team.id)
    const base = team.quota ?? { ...DEFAULT_TEAM_QUOTA, source: 'PLAN' }
    const gift = eligible ? {
      teamCreatedAt: team.createdAt,
      campaign: { id: CREATOR_GIFT_ID, startsAt: start, expiresAt: end, rolledBackAt: null },
    } : null
    const at = (date: Date, withGift: boolean) => {
      const rights = resolveTeamEntitlements({ ...team, creatorGift: withGift ? gift : null }, team.featureGrants, date)
      const quota = effectiveQuota(base, rights)
      return {
        plan: rights.displayPlan, legacy: rights.hasLegacyEntitlement, beta: rights.betaGift,
        maxMembers: quota.maxMembers, maxStorageGB: quota.maxStorageGB, maxProjects: quota.maxProjects,
        maxVideos: quota.maxVideos, download: rights.canDownloadAssets, internal: rights.canUseInternalComments,
        source: rights.canPlaySourceQuality, hd: rights.canPlay1080p, grants: rights.manualGrants,
      }
    }
    const before = at(start, false)
    const during = at(start, true)
    const after = at(end, true)
    const conflict = eligible && before.beta?.status === 'ACTIVE'
    const protectedRights = eligible && (before.plan === 'ENTERPRISE' || before.legacy || before.grants.length > 0 ||
      base.source === 'MANUAL' || base.maxStorageGB > DEFAULT_TEAM_QUOTA.maxStorageGB || base.maxMembers > DEFAULT_TEAM_QUOTA.maxMembers ||
      base.maxStorageGB <= 0 || base.maxMembers <= 0)
    return {
      id: team.id, name: team.name, createdAt: team.createdAt, status: team.status, eligible, conflict, protectedRights,
      subscription: team.subscriptionPlan, expiresAt: team.subscriptionExpiresAt, historicalGift: !!team.betaGift,
      unresolvedObjects: storage?.unresolvedObjects ?? 0,
      recycleBinBytes: storage?.recycleBinBytes ?? BigInt(0), reservedBytes: storage?.reservedBytes ?? BigInt(0),
      grants: team.featureGrants, quotaSource: base.source, members: team._count.members, usedBytes: storage?.totalBytes ?? BigInt(0),
      before, during, after,
    }
  })
  const summary = {
    teams: rows.length, eligible: rows.filter(row => row.eligible).length,
    protected: rows.filter(row => row.protectedRights).length, conflicts: rows.filter(row => row.conflict).length,
    suspended: rows.filter(row => row.eligible && row.status !== 'ACTIVE').length,
  }
  return { campaign: CREATOR_GIFT_ID, batch, start: start.toISOString(), end: end.toISOString(), summary, rows }
}

async function run() {
  if ([args.preview, args.apply, args.rollback].filter(Boolean).length !== 1) throw new Error('请选择唯一操作')
  const file = required('file')
  const options = { isolationLevel: 'RepeatableRead' as const, timeout: 120000 }
  if (args.preview) {
    const input = required('start')
    const start = new Date(input)
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/.test(input) ||
        new Date(start.getTime() + 28800000).toISOString().slice(0, 19) !== input.slice(0, 19)) throw new Error('请输入完整北京时间')
    const batch = required('batch')
    const result = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      return inventory(tx, start, batch)
    }, options)
    const data = json(result)
    writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
    console.log(json({ ...result.summary, start: result.start, end: result.end, sha256: hash(data) }))
    return
  }
  const data = readFileSync(file, 'utf8')
  const digest = hash(data)
  if (required('sha256') !== digest) throw new Error('审批摘要不符')
  const manifest = JSON.parse(data) as Awaited<ReturnType<typeof inventory>>
  const actor = required('actor')
  const reason = required('reason')
  const where = { id: CREATOR_GIFT_ID }
  const result = await prisma.$transaction(async tx => {
    await tx.$executeRaw`LOCK TABLE "Team", "TeamFeatureGrant", "TeamQuota", "TeamBetaGift", "BetaGiftCampaign", "CreatorGiftCampaign" IN SHARE ROW EXCLUSIVE MODE`
    const existing = await tx.creatorGiftCampaign.findUnique({ where })
    if (existing && existing.manifestSha256 !== digest) throw new Error('活动已经登记，摘要不符')
    if (args.rollback) {
      if (!existing) throw new Error('活动尚未执行')
      if (existing.rolledBackAt) return '已回滚'
      await tx.creatorGiftCampaign.update({ where, data: { rolledBackAt: new Date(), rollbackActor: actor, rollbackReason: reason } })
      return '已回滚'
    }
    if (existing) return existing.rolledBackAt ? '已回滚，禁止再次发放' : '已执行，保持原期限'
    const start = new Date(manifest.start)
    if (start <= new Date()) throw new Error('请在活动开始前完成发放')
    const fresh = await inventory(tx, start, manifest.batch)
    // Live usage and member counts may change during review. Recheck all identities and rights.
    const scope = (value: typeof fresh) => value.rows.map(({ usedBytes, recycleBinBytes, reservedBytes, members, ...row }) => row)
    if (json(scope(fresh)) !== json(scope(manifest)) || fresh.end !== manifest.end || manifest.campaign !== CREATOR_GIFT_ID) {
      throw new Error('团队名单或权益已变化，请重新盘点')
    }
    const rows = fresh.rows.filter(row => row.eligible)
    await tx.creatorGiftCampaign.create({ data: {
      ...where, batchId: fresh.batch, startsAt: start, expiresAt: new Date(fresh.end),
      manifestSha256: digest, issuedCount: rows.length, actor, reason,
    } })
    const record = await tx.teamCreatorGift.createMany({ data: rows.map(row => ({
      teamId: row.id, teamCreatedAt: row.createdAt, campaignId: CREATOR_GIFT_ID,
    })) })
    if (record.count !== rows.length) throw new Error('名单数量不符')
    return '已登记 ' + record.count + ' 个团队'
  }, options)
  console.log(result)
}

run().catch(error => {
  console.error(error instanceof Error && !('clientVersion' in error) ? error.message : '数据库操作失败，请核对连接和迁移状态')
  process.exitCode = 1
}).finally(() => prisma.$disconnect())
