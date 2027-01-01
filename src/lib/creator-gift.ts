import { addBeijingMonths, type BetaGiftSummary } from './beta-gift'

export const CREATOR_GIFT_ID = 'creator-month-v1'
export const creatorGiftSelect = {
  teamCreatedAt: true,
  campaign: { select: { id: true, startsAt: true, expiresAt: true, rolledBackAt: true } },
}

export type CreatorGift = {
  teamCreatedAt: Date
  campaign: { id: string; startsAt: Date; expiresAt: Date; rolledBackAt: Date | null }
}

export function resolveCreatorGift(
  team: { createdAt?: Date; status?: string; creatorGift?: CreatorGift | null },
  now: Date,
): BetaGiftSummary | null {
  const gift = team.creatorGift
  if (!gift) return null
  const { id, startsAt, expiresAt, rolledBackAt } = gift.campaign
  if (id !== CREATOR_GIFT_ID || team.createdAt?.getTime() !== gift.teamCreatedAt.getTime() ||
      gift.teamCreatedAt >= startsAt || expiresAt.getTime() !== addBeijingMonths(startsAt, 1).getTime()) return null
  const status = rolledBackAt ? 'ROLLED_BACK' : now >= expiresAt ? 'EXPIRED' :
    team.status !== 'ACTIVE' ? 'SUSPENDED' : now < startsAt ? 'SCHEDULED' : 'ACTIVE'
  return { startsAt: startsAt.toISOString(), expiresAt: expiresAt.toISOString(), evaluatedAt: now.toISOString(), status }
}
