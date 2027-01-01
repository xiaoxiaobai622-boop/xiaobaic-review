// Data-only module. Safe for the UI, the server gates and the offline issuer.
export const BETA_GIFT_ID = 'beta-launch-v1'
const BEIJING_OFFSET = 8 * 60 * 60 * 1000

/** Advance by two civil months in Beijing. Clamp the day, keep the wall clock. */
export function betaGiftEnd(start: Date): Date {
  return addBeijingMonths(start, 2)
}

export function addBeijingMonths(start: Date, months: number): Date {
  const wall = new Date(start.getTime() + BEIJING_OFFSET)
  if (!Number.isFinite(wall.getTime())) throw new Error('赠期开始时间无效')
  const month = wall.getUTCMonth() + months
  const last = new Date(Date.UTC(wall.getUTCFullYear(), month + 1, 0)).getUTCDate()
  wall.setUTCMonth(month, Math.min(wall.getUTCDate(), last))
  return new Date(wall.getTime() - BEIJING_OFFSET)
}

export type BetaGiftStatus = 'SCHEDULED' | 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'ROLLED_BACK' | 'SUSPENDED'
export type BetaGiftSummary = {
  startsAt: string
  expiresAt: string
  evaluatedAt: string
  status: BetaGiftStatus
}

export type TeamGiftInfo = {
  creatorGift?: BetaGiftSummary | null
  displayPlan?: 'CREATOR' | 'ENTERPRISE' | 'FREE'
  betaGift?: BetaGiftSummary | null
  hasDirectEnterprise?: boolean
  hasDirectCreator?: boolean
  effectiveExpiresAt?: string | null
  evaluatedAt?: string
  afterGift?: {
    isEnterprise: boolean
    hasLegacyEntitlement: boolean
    canPlay1080p: boolean
    canDownloadAssets: boolean
  } | null
}

export function planPeriod(info?: TeamGiftInfo) {
  if (info?.effectiveExpiresAt) return '有效期至 ' + giftBeijingTime(info.effectiveExpiresAt).slice(0, 10)
  return '长期有效'
}

export function giftedPlanLabel(info?: TeamGiftInfo): string | null {
  if (info?.displayPlan === 'CREATOR') {
    if (info.hasDirectCreator) return '创作者版 · ' + planPeriod(info)
    if (info.creatorGift?.status === 'ACTIVE') {
      return '创作者版 · 限时赠送至 ' + giftBeijingTime(info.creatorGift.expiresAt).slice(0, 10)
    }
    return '创作者版'
  }
  if (info?.hasDirectEnterprise) return '企业版 · ' + planPeriod(info)
  if (info?.betaGift?.status !== 'ACTIVE') return null
  return '企业版 · 内测赠送至 ' + giftBeijingTime(info.betaGift.expiresAt).slice(0, 10)
}

export type BetaGiftRecord = {
  teamCreatedAt: Date
  revokedAt: Date | null
  team?: { auditEvents: GiftSourceEvent[] }
  campaign: {
    id: string
    cutoffAt: Date
    startsAt: Date
    expiresAt: Date
    rolledBackAt: Date | null
  }
}

type GiftSourceEvent = { id?: string; action: string; createdAt: Date; metadata: unknown }
type LegacyMarker = {
  id?: string; updatedAt?: Date; createdAt?: Date; enabled: boolean; expiresAt?: Date | null
}
export const LEGACY_GIFT_KEY = 'legacy_beta_entitlement'
export const legacySourceEvents = {
  where: { action: { in: ['LEGACY_ENTITLEMENT_MIGRATED', 'TEAM_PLAN_CHANGE', 'LEGACY_ENTITLEMENT_CHANGED', 'BETA_GIFT_GRANTED'] } },
  select: { id: true, action: true, metadata: true, createdAt: true },
}
export const legacyGrantSelect = {
  id: true, featureKey: true, enabled: true, expiresAt: true, createdAt: true, updatedAt: true,
} as const

// A specific migration grant is identified by its row id and the version
// originally written. Replacing or editing that row is a separate decision.
export function legacyMarkerSource(marker: LegacyMarker | undefined, events: GiftSourceEvent[], sameTransaction?: Set<string>) {
  if (!marker) return 'NONE'
  if (!marker.enabled) return 'DISABLED'
  // The approved campaign records the exact classified row version. The
  // ordinary request path never needs to inspect PostgreSQL transaction ids.
  for (const event of events) {
    if (event.action !== 'BETA_GIFT_GRANTED') continue
    const receipt = event.metadata as Record<string, unknown> | null
    if (marker.id && receipt?.originalGrantId === marker.id &&
        marker.updatedAt && receipt.originalGrantUpdatedAt === marker.updatedAt.toISOString() &&
        (receipt.legacySource === 'MIGRATED' || receipt.legacySource === 'PLAN_COMPATIBILITY')) {
      return receipt.legacySource
    }
  }
  let incomplete = false
  for (const event of events) {
    const meta = event.metadata as Record<string, unknown> | null
    if (event.action === 'LEGACY_ENTITLEMENT_MIGRATED') {
      if (!meta?.grantId) { incomplete = true; continue }
      if (meta.grantId !== marker.id) continue
      if (typeof meta.grantUpdatedAt !== 'string' || !marker.updatedAt ||
          !Number.isFinite(Date.parse(meta.grantUpdatedAt))) { incomplete = true; continue }
      const prior = Date.parse(meta.grantUpdatedAt)
      if (prior === marker.updatedAt.getTime()) return 'MIGRATED'
      if (prior > marker.updatedAt.getTime()) incomplete = true
    }
    if (event.action !== 'TEAM_PLAN_CHANGE' || meta?.operation !== 'ENABLE_ENTERPRISE') continue
    if (meta.compatibilityGrantId) {
      if (marker.id === meta.compatibilityGrantId && marker.updatedAt &&
          marker.updatedAt.toISOString() === meta.compatibilityGrantUpdatedAt) return 'PLAN_COMPATIBILITY'
      continue
    }
    // Legacy Prisma issued the marker and the audit as separate statements.
    // Row timestamps alone cannot establish that these were the same write.
    if (!marker.createdAt || marker.expiresAt || marker.createdAt > event.createdAt ||
        (marker.updatedAt && marker.updatedAt > event.createdAt) ||
        events.some(a => a.action === 'LEGACY_ENTITLEMENT_CHANGED' && a.createdAt >= event.createdAt)) continue
    const enabledAt = typeof meta.enabledAt === 'string' ? Date.parse(meta.enabledAt) : NaN
    if (marker.createdAt.getTime() < enabledAt) continue
    if (meta.hadLegacyEntitlement === true && event.id && sameTransaction?.has(event.id)) {
      return 'PLAN_COMPATIBILITY'
    }
    incomplete = true
  }
  return incomplete ? 'CHECK_SOURCE' : 'EXPLICIT'
}

export const betaGiftSelect = {
  teamCreatedAt: true,
  revokedAt: true,
  team: { select: { auditEvents: legacySourceEvents } },
  campaign: { select: { id: true, cutoffAt: true, startsAt: true, expiresAt: true, rolledBackAt: true } },
} as const

export function resolveBetaGift(
  team: { createdAt?: Date; status?: string; betaGift?: BetaGiftRecord | null },
  now: Date,
): BetaGiftSummary | null {
  const gift = team.betaGift
  if (!gift) return null
  const { id, startsAt, expiresAt, cutoffAt, rolledBackAt } = gift.campaign
  // No grant on a recycled team identity or a malformed/extended campaign.
  if (id !== BETA_GIFT_ID || team.createdAt?.getTime() !== gift.teamCreatedAt.getTime() ||
      gift.teamCreatedAt > cutoffAt || cutoffAt > startsAt ||
      expiresAt.getTime() !== betaGiftEnd(startsAt).getTime()) return null
  const status: BetaGiftStatus =
    rolledBackAt ? 'ROLLED_BACK' :
    gift.revokedAt ? 'REVOKED' :
    now >= expiresAt ? 'EXPIRED' :
    team.status !== 'ACTIVE' ? 'SUSPENDED' :
    now < startsAt ? 'SCHEDULED' : 'ACTIVE'
  return { startsAt: startsAt.toISOString(), expiresAt: expiresAt.toISOString(), evaluatedAt: now.toISOString(), status }
}

export function giftBeijingTime(iso: string): string {
  return new Date(Date.parse(iso) + BEIJING_OFFSET).toISOString().slice(0, 19).replace('T', ' ')
}

export const betaGiftStatusLabel: Record<BetaGiftStatus, string> = {
  ACTIVE: '赠送中', SCHEDULED: '待生效', EXPIRED: '已到期',
  REVOKED: '已撤销', ROLLED_BACK: '已回滚', SUSPENDED: '团队已停用',
}

export function betaGiftLabel(gift: BetaGiftSummary): string {
  return '内测赠送企业版 · ' + betaGiftStatusLabel[gift.status]
}
