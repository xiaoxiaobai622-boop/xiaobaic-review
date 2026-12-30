/**
 * 旧批次只读核对和回滚。新赠期使用 beta-enterprise-gifts.mts，不再按建队日期新增永久授权。
 *
 * 用法：
 *   npx tsx scripts/migrate-legacy-team-entitlements.mts --preview
 *   npx tsx scripts/migrate-legacy-team-entitlements.mts --rollback --batch-id=<ID>
 */
import 'dotenv/config'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import fs from 'node:fs'
import path from 'node:path'
import { prisma } from '../src/lib/db'
import {
  ENTERPRISE_PLAN,
  FREE_PLAN,
  LEGACY_ENTITLEMENT_FEATURE_KEY,
  LEGACY_PLANS,
} from '../src/lib/team-entitlements'

function argValue(prefix: string): string | null {
  const hit = process.argv.find((arg) => arg.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : null
}

const isApply = process.argv.includes('--apply')
const isRollback = process.argv.includes('--rollback')
const isPreview = !isApply && !isRollback

const cutoffRaw = argValue('--cutoff=')
const cutoffDate = cutoffRaw ? new Date(cutoffRaw) : new Date()
if (Number.isNaN(cutoffDate.getTime())) {
  console.error(`无效的 --cutoff 时间: ${cutoffRaw}`)
  process.exit(1)
}

const batchId = argValue('--batch-id=') ?? ''
if (['--batch-id=', '--cutoff='].some(prefix => process.argv.filter(a => a.startsWith(prefix)).length > 1) ||
    [isApply, isRollback, process.argv.includes('--preview')].filter(Boolean).length > 1 ||
    (!isPreview && !/^[A-Za-z0-9_-]{1,80}$/.test(batchId)) ||
    (isApply && (!cutoffRaw || !/(Z|[+-]\d\d:\d\d)$/.test(cutoffRaw) || cutoffDate > new Date()))) {
  throw new Error('请选择单一模式。写入必须指定批次，迁移必须提供带时区且已到达的上线截止时间。')
}
const knownPlans = [...LEGACY_PLANS, ENTERPRISE_PLAN, FREE_PLAN]

async function runPreview() {
  const { cutoff } = await history(prisma)
  // Default to the recorded launch time, not today's date, on later previews.
  const effectiveDate = !cutoffRaw && cutoff ? new Date(cutoff) : cutoffDate
  checkBoundary(cutoff, effectiveDate)
  const [teams, quotas, grants, only2160Videos, native900With1080] = await Promise.all([
    prisma.team.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        status: true,
        subscriptionPlan: true,
        subscriptionExpiresAt: true,
        createdAt: true,
        quota: { select: { maxMembers: true, maxProjects: true, maxVideos: true, maxStorageGB: true, source: true } },
        featureGrants: { select: { featureKey: true, enabled: true, expiresAt: true } },
      },
    }),
    prisma.teamQuota.count(),
    prisma.teamFeatureGrant.count(),
    prisma.video.count({
      where: {
        OR: [{ preview2160Path: { not: null } }, { cleanPreview2160Path: { not: null } }],
        preview720Path: null,
        cleanPreview720Path: null,
        preview1080Path: null,
        cleanPreview1080Path: null,
        hlsPath: null,
      },
    }),
    prisma.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM "Video"
      WHERE "width" > 0 AND "height" > 0
        AND LEAST("width", "height") < 1080
        AND LEAST("width", "height") >= 900
        AND ("preview1080Path" IS NOT NULL OR "local1080Status" != 'NONE')
    `,
  ])

  const byPlan: Record<string, number> = {}
  const missingQuota: string[] = []
  const anomalousPlans: Array<{ id: string; name: string; subscriptionPlan: string }> = []
  const now = new Date()
  let enabled = 0
  let expired = 0
  let disabled = 0
  let missing = 0

  for (const team of teams) {
    byPlan[team.subscriptionPlan] = (byPlan[team.subscriptionPlan] || 0) + 1
    if (!team.quota) missingQuota.push(team.id)
    if (!LEGACY_PLANS.has(team.subscriptionPlan) && team.subscriptionPlan !== FREE_PLAN && team.subscriptionPlan !== ENTERPRISE_PLAN) {
      anomalousPlans.push({ id: team.id, name: team.name, subscriptionPlan: team.subscriptionPlan })
    }
    if (team.createdAt > effectiveDate || !knownPlans.includes(team.subscriptionPlan)) continue
    // Apply skips any existing marker, including disabled or expired manual grants.
    const marker = team.featureGrants.find(g => g.featureKey === LEGACY_ENTITLEMENT_FEATURE_KEY)
    if (!marker) missing++
    else if (!marker.enabled) disabled++
    else if (marker.expiresAt && marker.expiresAt <= now) expired++
    else enabled++
  }

  console.log('=== 老团队存量权益迁移预览报告 ===')
  console.log(`统计截止时间: ${effectiveDate.toISOString()}`)
  console.log(`团队总数: ${teams.length} | TeamQuota 行数: ${quotas} | 现有 TeamFeatureGrant 行数: ${grants}`)
  console.log(`按原 subscriptionPlan 分布:`, JSON.stringify(byPlan))
  console.log(`截止范围内已识别老团队数 ${enabled + expired + disabled + missing}（已有启用 ${enabled}，显式停用 ${disabled}，已过期 ${expired}，无标记 ${missing}，本版不新增永久标记）`)
  console.log(`异常检查 - 缺 TeamQuota 行团队数: ${missingQuota.length}`, missingQuota.length ? missingQuota : '')
  console.log(`异常检查 - 非预期 subscriptionPlan 团队数: ${anomalousPlans.length}`, anomalousPlans.length ? anomalousPlans : '')
  console.log(`异常检查 - 仅 2160p 预览且无 720p/1080p/HLS 的视频数: ${only2160Videos}`)
  console.log(`异常检查 - 900–1079 短边且带 1080p 标记的视频数: ${native900With1080[0]?.count ?? 0}`)
}

type Ledger = {
  cutoff: string | null
  batchId: string | null
  fileSha: string | null
  platform: boolean
}

type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>

async function history(db: Reader) {
  // Old versions wrote one event per newly inserted grant. An empty batch has
  // no such row, so the new, team-independent receipt is part of the same commit.
  const entries = await db.$queryRaw<Ledger[]>`
    SELECT DISTINCT "metadata"->>'cutoff' AS cutoff, "metadata"->>'batchId' AS "batchId",
           NULL::text AS "fileSha", false AS platform
      FROM "TeamAuditEvent" WHERE "action" = 'LEGACY_ENTITLEMENT_MIGRATED'
    UNION ALL
    SELECT "details"->>'cutoff', "details"->>'batchId', "details"->>'snapshotSha256', true
      FROM "SecurityEvent" WHERE "type" = 'PLATFORM_ADMIN_ACTION'
       AND "details"->>'action' = 'LEGACY_ENTITLEMENT_BATCH'`
  const first = entries[0]?.cutoff
  const batches = new Set<string>()
  for (const event of entries) {
    if (!event.cutoff || !event.batchId || event.cutoff !== first ||
        !Number.isFinite(Date.parse(event.cutoff)) || new Date(event.cutoff).toISOString() !== event.cutoff) {
      throw new Error('上线截止时间与原迁移记录不一致，请人工核对原始审批和备份')
    }
    if (event.platform) {
      if (!event.fileSha || !/^[a-f0-9]{64}$/.test(event.fileSha) || batches.has(event.batchId)) {
        throw new Error('迁移批次审计不完整或重复，请人工核对')
      }
      batches.add(event.batchId)
    }
  }
  return {
    cutoff: first,
    prior: entries.find(e => e.batchId === batchId && e.platform) ?? entries.find(e => e.batchId === batchId),
  }
}

function checkBoundary(first: string | null | undefined, date: Date) {
  if (first && first !== date.toISOString()) throw new Error('上线截止时间与原迁移记录不一致')
}

const checksum = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
const snapshotPath = (dir: string) => path.join(dir, `legacy-entitlement-migration-${batchId}.json`)

function readSnapshot(file: string) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) {
      throw new Error('迁移快照必须是仅当前执行人可读的普通单一文件')
    }
    return fs.readFileSync(fd, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}

// Check archived snapshots as a second source when there is no database
// receipt, e.g. a first run of the previous tool with no new grants.
async function serialize(tx: Prisma.TransactionClient) {
  // Serialize this CLI's apply and rollback operations without locking the
  // whole teams table. Read committed observes the preceding batch after wait.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(20261227, 60000)`
}

const transactionOptions = { isolationLevel: 'ReadCommitted' as const, timeout: 120_000 }

async function runApply() {
  await prisma.$transaction(async tx => {
    await serialize(tx)
    const { cutoff, prior } = await history(tx)
    checkBoundary(cutoff, cutoffDate)
    const dir = process.env.PLAN_SNAPSHOT_DIR
    if (prior) {
      if (prior.fileSha && dir && path.isAbsolute(dir) && fs.existsSync(snapshotPath(dir))) {
        if (checksum(readSnapshot(snapshotPath(dir))) !== prior.fileSha) {
          throw new Error('此批次已执行，但本地快照与审计记录不一致，请从只读备份复核')
        }
      }
      console.log('此批次已执行，跳过。已停用新增批次。')
      return null
    }
    throw new Error('已停用按建队日期批量新增永久授权，请改用 beta-enterprise-gifts.mts 预览内测赠期')
  }, transactionOptions)
}

async function runRollback() {
  if (!argValue('--batch-id=')) {
    console.error('回滚必须显式指定 --batch-id=<ID>')
    process.exit(1)
  }

  const { count, total } = await prisma.$transaction(async tx => {
    await serialize(tx)
    const auditEvents = await tx.teamAuditEvent.findMany({
      where: {
        action: 'LEGACY_ENTITLEMENT_MIGRATED',
        metadata: { path: ['batchId'], equals: batchId },
      },
      select: { teamId: true, metadata: true },
    })
    let count = 0
    for (const event of auditEvents) {
      const record = event.metadata as { grantId?: string; grantUpdatedAt?: string }
      if (!record?.grantId || !record.grantUpdatedAt) throw new Error('旧批次缺少行身份，需人工核对快照')
      const deleted = await tx.teamFeatureGrant.deleteMany({
        where: {
          id: record.grantId, teamId: event.teamId, featureKey: LEGACY_ENTITLEMENT_FEATURE_KEY,
          enabled: true, expiresAt: null, updatedAt: new Date(record.grantUpdatedAt),
        },
      })
      if (!deleted.count) continue
      await tx.teamAuditEvent.create({
        data: { teamId: event.teamId, action: 'LEGACY_ENTITLEMENT_ROLLBACK', metadata: { batchId, grantId: record.grantId } },
      })
      count += 1
    }
    return { count, total: auditEvents.length }
  }, transactionOptions)
  console.log(`回滚 ${batchId}，移除 ${count}，跳过已移除或已变更 ${total - count}`)
}

async function main() {
  if (isPreview) await runPreview()
  else if (isApply) await runApply()
  else if (isRollback) await runRollback()
}

main()
  .catch((error) => {
    console.error('迁移脚本执行失败:', error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
