import type { Prisma } from '@prisma/client'
import { BETA_GIFT_ID, betaGiftEnd, LEGACY_GIFT_KEY, legacyGrantSelect, legacyMarkerSource, legacySourceEvents } from '../src/lib/beta-gift'

export type Evidence = {
  teamId: string
  createdAt: string
  decision: 'CONFIRM_BETA' | 'NOT_BETA'
  reference: string
}
export type Settings = {
  batchId: string
  cutoffAt: string
  startsAt: string
  evidence: Evidence[]
}

export function exactTime(value: unknown): string {
  if (typeof value !== 'string' || !/^(20\d\d)-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    throw new Error('时间使用带时区的 ISO 日期时间，精度最多到毫秒')
  }
  const day = new Date(value.slice(0, 10) + 'T00:00:00Z')
  const instant = new Date(value)
  if (!Number.isFinite(instant.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10) ||
      value.slice(11, 13) === '24') throw new Error('无效日期或时间')
  return instant.toISOString()
}

export function settings(batchId: string, cutoff: string, start: string, records: unknown): Settings {
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(batchId)) throw new Error('无效批次')
  const cutoffAt = exactTime(cutoff)
  const startsAt = exactTime(start)
  if (startsAt < cutoffAt) throw new Error('生效不可早于名单截止时刻')
  if (!Array.isArray(records)) throw new Error('审核证据须为 JSON 数组')
  const seen = new Set<string>()
  const evidence: Evidence[] = records.map(row => {
    if (!row || Object.keys(row).sort().join(',') !== 'createdAt,decision,reference,teamId' ||
        typeof row.teamId !== 'string' || !row.teamId.trim() || seen.has(row.teamId) ||
        typeof row.reference !== 'string' || !row.reference.trim() || row.reference.length > 200 ||
        !['CONFIRM_BETA', 'NOT_BETA'].includes(row.decision)) throw new Error('审核证据缺失、重复或无效')
    seen.add(row.teamId)
    return { teamId: row.teamId, createdAt: exactTime(row.createdAt), decision: row.decision, reference: row.reference.trim() }
  })
  evidence.sort((a,b) => a.teamId < b.teamId ? -1 : 1)
  return { batchId, cutoffAt, startsAt, evidence }
}

const select = {
  id: true, createdAt: true, status: true, subscriptionPlan: true, subscriptionStartedAt: true,
  subscriptionExpiresAt: true, betaGift: { select: { campaignId: true } },
  featureGrants: { where: { featureKey: LEGACY_GIFT_KEY }, select: legacyGrantSelect },
  auditEvents: legacySourceEvents,
  orders: {
    where: { OR: [{ status: { in: ['PAID','FULFILLED'] } }, { paidAt: { not: null } }, { fulfilledAt: { not: null } }] },
    orderBy: { id: 'asc' as const },
    select: { periodEnd: true },
  },
} as const satisfies Prisma.TeamSelect

type Row = Prisma.TeamGetPayload<{ select: typeof select }>

function decision(team: Row, evidence: Evidence | undefined, config: Settings) {
  const excluded = (basis: string) => ({ decision: 'EXCLUDED' as const, basis })
  const review = (basis: string) => ({ decision: 'REVIEW' as const, basis })
  const eligible = (basis: string) => ({ decision: 'ELIGIBLE' as const, basis })
  if (team.createdAt.toISOString() > config.cutoffAt) return excluded('AFTER_CUTOFF')
  if (team.betaGift) return excluded('ALREADY_ISSUED')
  if (team.status !== 'ACTIVE') return excluded('INACTIVE')
  if (team.subscriptionPlan === 'FREE') return excluded('FREE')
  if (team.subscriptionPlan === 'ENTERPRISE') return excluded('DIRECT_ENTERPRISE')
  if (team.subscriptionPlan === 'MONTHLY') return excluded('PAID_PLAN')
  if (team.orders.some(order => !order.periodEnd || order.periodEnd.toISOString() > config.startsAt)) {
    return excluded('PAID_ORDER')
  }
  if (team.subscriptionPlan === 'BETA') return eligible('BETA')
  if (team.subscriptionPlan !== 'TRIAL' && team.subscriptionPlan !== 'LEGACY') {
    return review('UNKNOWN_PLAN')
  }
  if (!evidence) return review('NEEDS_BETA_EVIDENCE')
  if (evidence.decision === 'NOT_BETA') return excluded('CONFIRMED_NOT_BETA')
  return eligible('CONFIRMED_' + team.subscriptionPlan)
}

export async function roster(tx: Prisma.TransactionClient, config: Settings) {
  const evidence = new Map(config.evidence.map(r => [r.teamId,r]))
  const rows = []
  let cursor: string | undefined
  for (;;) {
    const teams: Row[] = await tx.team.findMany({
      select, orderBy: { id: 'asc' }, take: 250,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })
    // For pre-receipt plan switches, verify that the old upsert and its
    // matching audit belong to the same transaction, not just the same second.
    // Missing corroboration on an ambiguous row blocks approval.
    const candidates = teams.filter(t => t.featureGrants.length &&
      t.auditEvents.some(a => a.action === 'TEAM_PLAN_CHANGE')).map(t => t.id)
    const matches = candidates.length ? await tx.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM "TeamFeatureGrant" g JOIN "TeamAuditEvent" a
        ON a."teamId" = g."teamId" AND a.xmin = g.xmin
      WHERE g."teamId" = ANY(${candidates}::text[]) AND g."featureKey" = ${LEGACY_GIFT_KEY}
        AND a."action" = 'TEAM_PLAN_CHANGE' AND a."metadata"->>'operation' = 'ENABLE_ENTERPRISE'
        AND g."createdAt" = g."updatedAt" AND g."createdAt" <= a."createdAt"
    ` : []
    const sameTransaction = new Set(matches.map(a => a.id))
    for (const team of teams) {
      const entry = evidence.get(team.id)
      const marker = team.featureGrants[0]
      const legacySource = legacyMarkerSource(marker, team.auditEvents, sameTransaction)
      const outcome = decision(team, entry, config)
      const createdAt = team.createdAt.toISOString()
      if (entry) {
        if (entry.createdAt !== createdAt || !outcome.basis.startsWith('CONFIRMED_')) {
          throw new Error('证据对象不匹配，或该行不是待核实的 TRIAL / LEGACY')
        }
        evidence.delete(team.id)
      }
      rows.push({
        teamId: team.id, createdAt, status: team.status, plan: team.subscriptionPlan,
        subscriptionStartedAt: team.subscriptionStartedAt.toISOString(),
        subscriptionExpiresAt: team.subscriptionExpiresAt?.toISOString() ?? null,
        legacySource,
        legacyMarker: marker ? {
          id: marker.id, updatedAt: marker.updatedAt.toISOString(), enabled: marker.enabled,
          expiresAt: marker.expiresAt?.toISOString() ?? null,
        } : null,
        ...(legacySource === 'CHECK_SOURCE' && outcome.decision !== 'EXCLUDED'
          ? { decision: 'REVIEW' as const, basis: 'VERIFY_LEGACY_GRANT' } : outcome),
      })
    }
    if (teams.length < 250) break
    cursor = teams[teams.length-1].id
  }
  if (evidence.size) throw new Error('名单中存在找不到的团队')
  return {
    version: 1, campaign: BETA_GIFT_ID, ...config, expiresAt: betaGiftEnd(new Date(config.startsAt)).toISOString(),
    rows,
  }
}

export type Manifest = Awaited<ReturnType<typeof roster>>
