import { creatorGiftSelect, resolveCreatorGift, type CreatorGift } from './creator-gift'
import { PLAN_ENTITLEMENT_ERROR_CODE } from './plan-errors'
import { SHARE_ERROR_CODES } from './share-error-codes'
import { NextResponse } from 'next/server'
import type { Prisma, PrismaClient } from '@prisma/client'
import { prisma } from '@/lib/db'
import { getRedis } from '@/lib/redis'
import { betaGiftSelect, legacyGrantSelect, legacyMarkerSource, LEGACY_GIFT_KEY, resolveBetaGift, type BetaGiftRecord, type BetaGiftSummary, type TeamGiftInfo } from './beta-gift'

export const FREE_PLAN = 'FREE' as const
export const ENTERPRISE_PLAN = 'ENTERPRISE' as const
export const LEGACY_PLANS: ReadonlySet<string> = new Set(['BETA', 'TRIAL', 'MONTHLY', 'LEGACY'])
export const LEGACY_ENTITLEMENT_FEATURE_KEY = LEGACY_GIFT_KEY
export { PLAN_ENTITLEMENT_ERROR_CODE }

export type DisplayPlan = typeof FREE_PLAN | typeof ENTERPRISE_PLAN | 'CREATOR'
export type EntitlementTier = 'CREATOR' | 'ENTERPRISE' | 'LEGACY_PRESERVED' | 'FREE'

export type PlanCapability =
  | 'hd_1080_playback'
  | 'source_quality_playback'
  | 'asset_download'
  | 'internal_comments'

export interface TeamEntitlementInput {
  id?: string
  createdAt?: Date
  status?: string
  creatorGift?: CreatorGift | null
  betaGift?: BetaGiftRecord | null
  subscriptionPlan: string
  subscriptionExpiresAt: Date | null
}

export interface TeamGrantInput {
  id?: string
  updatedAt?: Date
  createdAt?: Date
  featureKey: string
  enabled: boolean
  expiresAt?: Date | null
}

export interface TeamEntitlements {
  teamId: string
  rawSubscriptionPlan: string
  displayPlan: DisplayPlan
  entitlementTier: EntitlementTier
  isEnterprise: boolean
  hasDirectEnterprise: boolean
  hasDirectCreator: boolean
  effectiveExpiresAt: string | null
  evaluatedAt: string
  creatorGift: BetaGiftSummary | null
  betaGift: BetaGiftSummary | null
  afterGift: TeamGiftInfo['afterGift']
  afterCreatorPlan: DisplayPlan
  hasLegacyEntitlement: boolean
  canPlay720p: true
  canPlay1080p: boolean
  canPlaySourceQuality: boolean
  canDownloadAssets: boolean
  canUseInternalComments: boolean
  canUsePublicComments: true
  canUseFrameReview: true
  canUseShareReview: true
  canCollectExternalFiles: boolean
  manualGrants: Array<{ featureKey: string; enabled: boolean; expiresAt: string | null }>
}

const CAPABILITY_LABELS: Record<PlanCapability, string> = {
  hd_1080_playback: '1080P 高清视频审阅为企业版功能，免费版最高支持 720P 审阅',
  source_quality_playback: '原画质视频审阅为企业版功能，请联系客服开通企业版',
  asset_download: '下载功能为企业版功能，请联系客服开通企业版',
  internal_comments: '内部评论为企业版功能，请联系客服开通企业版',
}

const TEAM_ENTITLEMENTS_CACHE_PREFIX = 'team_entitlements:'
const TOKEN_REV_VERSION_KEY = 'video_token_rev_version'

/**
 * Pure entitlement resolver shared by server gates, platform admin, and tests.
 *
 * Precedence:
 * 1. Direct subscriptions take priority. An active team gift is a separate,
 *    time-bounded source, never a change to the subscription or manual grants.
 * 2. After a gift takes over, legacy enum defaults and automated compatibility
 *    rows cannot prolong it. Independent, current grants remain effective.
 * 3. Unenrolled teams, pending gifts and campaign rollback use the previous
 *    baseline without writing to the subscription or deleting grant history.
 * 4. Explicit `video_1080p` can restrict 1080P within an eligible plan; `PlatformFeature.defaultEnabled`
 *    is deliberately NOT used as a fallback so free teams do not inherit 1080P.
 */
export function resolveTeamEntitlements(
  team: TeamEntitlementInput,
  grants: TeamGrantInput[],
  now = new Date(),
): TeamEntitlements {
  const current = evaluateTeam(team, grants, now, false)
  const gift = current.creatorGift
  if (gift?.status === 'ACTIVE' || gift?.status === 'SCHEDULED') {
    current.afterCreatorPlan = evaluateTeam(team, grants, new Date(gift.expiresAt), false).displayPlan
  }
  return current
}

function evaluateTeam(team: TeamEntitlementInput, grants: TeamGrantInput[], now: Date, projection: boolean): TeamEntitlements {
  const activeGrants = grants.filter((grant) => !grant.expiresAt || grant.expiresAt.getTime() > now.getTime())
  const grantMap = new Map<string, boolean>()
  for (const grant of activeGrants) {
    grantMap.set(grant.featureKey, grant.enabled)
  }

  const betaGift = resolveBetaGift(team, now)
  const hasDirectEnterprise =
    team.subscriptionPlan === ENTERPRISE_PLAN &&
    (!team.subscriptionExpiresAt || team.subscriptionExpiresAt.getTime() > now.getTime())
  const isEnterprise = hasDirectEnterprise || (!projection && betaGift?.status === 'ACTIVE')

  const explicitLegacy = grantMap.get(LEGACY_ENTITLEMENT_FEATURE_KEY)
  // A damaged gift is not evidence for either an enterprise grant or an
  // implicit legacy fallback. Valid independent rights remain usable.
  const enrolled = !!team.betaGift && !team.betaGift.campaign.rolledBackAt &&
    (!betaGift || projection || betaGift.status === 'REVOKED' || now.getTime() >= Date.parse(betaGift.startsAt))
  const source = enrolled ? legacyMarkerSource(
    activeGrants.find(g => g.featureKey === LEGACY_ENTITLEMENT_FEATURE_KEY),
    team.betaGift?.team?.auditEvents ?? [],
  ) : null
  const paidTerm = team.subscriptionPlan === 'MONTHLY' && !!team.subscriptionExpiresAt && team.subscriptionExpiresAt > now
  const hasLegacyEntitlement = enrolled
    ? source === 'EXPLICIT' || (paidTerm && explicitLegacy !== false)
    : explicitLegacy ?? LEGACY_PLANS.has(team.subscriptionPlan)

  const creatorGift = resolveCreatorGift(team, now)
  const hasDirectCreator = team.subscriptionPlan === 'CREATOR' &&
    (!team.subscriptionExpiresAt || team.subscriptionExpiresAt > now)
  const isCreator = creatorGift?.status === 'ACTIVE' || hasDirectCreator
  const displayPlan: DisplayPlan = isEnterprise ? ENTERPRISE_PLAN : isCreator ? 'CREATOR' : FREE_PLAN
  // Combine only terms within the effective tier. A lower-tier gift cannot
  // extend enterprise access or shorten a longer or perpetual subscription.
  const direct = isEnterprise ? hasDirectEnterprise : hasDirectCreator
  const gift = isEnterprise ? betaGift : creatorGift
  const giftEnd = gift?.status === 'ACTIVE' ? Date.parse(gift.expiresAt) : 0
  const directEnd = direct ? team.subscriptionExpiresAt?.getTime() : 0
  const end = directEnd === undefined ? 0 : Math.max(directEnd, giftEnd)
  const entitlementTier: EntitlementTier = isEnterprise
    ? 'ENTERPRISE'
    : hasLegacyEntitlement
      ? 'LEGACY_PRESERVED'
      : displayPlan === 'CREATOR' ? 'CREATOR' : 'FREE'

  const baseFull = isEnterprise || hasLegacyEntitlement
  const canPlay1080p = baseFull && grantMap.get('video_1080p') !== false
  // Project the remaining rights from the same resolver, including the future
  // expiry of a direct subscription or a manual restriction. No gift recursion.
  const after = betaGift && !projection ? evaluateTeam(
    team, grants,
    ['ACTIVE', 'SCHEDULED', 'SUSPENDED'].includes(betaGift.status) ? new Date(betaGift.expiresAt) : now,
    true,
  ) : null

  return {
    teamId: team.id ?? '',
    rawSubscriptionPlan: team.subscriptionPlan,
    displayPlan,
    afterCreatorPlan: displayPlan,
    entitlementTier,
    isEnterprise,
    hasDirectEnterprise,
    hasDirectCreator,
    effectiveExpiresAt: end ? new Date(end).toISOString() : null,
    evaluatedAt: now.toISOString(),
    betaGift,
    creatorGift,
    afterGift: after && {
      isEnterprise: after.isEnterprise, hasLegacyEntitlement: after.hasLegacyEntitlement,
      canPlay1080p: after.canPlay1080p, canDownloadAssets: after.canDownloadAssets,
    },
    hasLegacyEntitlement,
    canPlay720p: true,
    canPlay1080p,
    canPlaySourceQuality: baseFull,
    canDownloadAssets: baseFull,
    canUseInternalComments: baseFull,
    canUsePublicComments: true,
    canUseFrameReview: true,
    canUseShareReview: true,
    canCollectExternalFiles: isCreator || baseFull,
    manualGrants: activeGrants.filter(grant => !enrolled || grant.featureKey !== LEGACY_ENTITLEMENT_FEATURE_KEY ||
      source === 'EXPLICIT' || source === 'DISABLED').map((grant) => ({
      featureKey: grant.featureKey,
      enabled: grant.enabled,
      expiresAt: grant.expiresAt ? grant.expiresAt.toISOString() : null,
    })),
  }
}

export function hasEntitlementCapability(
  entitlements: TeamEntitlements,
  capability: PlanCapability,
): boolean {
  switch (capability) {
    case 'hd_1080_playback':
      return entitlements.canPlay1080p
    case 'source_quality_playback':
      return entitlements.canPlaySourceQuality
    case 'asset_download':
      return entitlements.canDownloadAssets
    case 'internal_comments':
      return entitlements.canUseInternalComments
  }
}

export function toPublicEntitlementSummary(entitlements: TeamEntitlements) {
  return {
    displayPlan: entitlements.displayPlan,
    entitlementTier: entitlements.entitlementTier,
    isEnterprise: entitlements.isEnterprise,
    hasLegacyEntitlement: entitlements.hasLegacyEntitlement,
    canPlay1080p: entitlements.canPlay1080p,
    canPlaySourceQuality: entitlements.canPlaySourceQuality,
    canDownloadAssets: entitlements.canDownloadAssets,
    canUseInternalComments: entitlements.canUseInternalComments,
    canCollectExternalFiles: entitlements.canCollectExternalFiles,
  }
}

// Keep the promotional dates out of public link and project DTOs.
export function toTeamEntitlementSummary(entitlements: TeamEntitlements) {
  return {
    ...toPublicEntitlementSummary(entitlements),
    hasDirectEnterprise: entitlements.hasDirectEnterprise,
    hasDirectCreator: entitlements.hasDirectCreator,
    effectiveExpiresAt: entitlements.effectiveExpiresAt,
    evaluatedAt: entitlements.evaluatedAt,
    betaGift: entitlements.betaGift,
    creatorGift: entitlements.creatorGift,
    afterGift: entitlements.afterGift,
  }
}

export async function getTeamEntitlements(teamId: string, db: Prisma.TransactionClient = prisma): Promise<TeamEntitlements> {
  // Authoritative reads avoid stale grants during a downgrade or expiry.
  const team = await db.team.findUnique({
    where: { id: teamId },
    select: {
      id: true,
      status: true,
      createdAt: true,
      betaGift: { select: betaGiftSelect },
      creatorGift: { select: creatorGiftSelect },
      subscriptionPlan: true,
      subscriptionExpiresAt: true,
      featureGrants: {
        select: legacyGrantSelect,
      },
    },
  })

  if (!team) {
    return resolveTeamEntitlements(
      { id: teamId, subscriptionPlan: FREE_PLAN, subscriptionExpiresAt: null },
      [],
    )
  }

  return resolveTeamEntitlements(team, team.featureGrants)
}

export async function getTeamEntitlementsBatch(teamIds: string[]): Promise<Map<string, TeamEntitlements>> {
  const result = new Map<string, TeamEntitlements>()
  if (teamIds.length === 0) return result

  const teams = await prisma.team.findMany({
    where: { id: { in: teamIds } },
    select: {
      id: true,
      status: true,
      createdAt: true,
      betaGift: { select: betaGiftSelect },
      creatorGift: { select: creatorGiftSelect },
      subscriptionPlan: true,
      subscriptionExpiresAt: true,
      featureGrants: {
        select: legacyGrantSelect,
      },
    },
  })

  const now = new Date()
  for (const team of teams) {
    result.set(team.id, resolveTeamEntitlements(team, team.featureGrants, now))
  }
  return result
}

export async function getProjectTeamEntitlements(projectId: string): Promise<TeamEntitlements | null> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { teamId: true },
  })
  if (!project) return null
  return getTeamEntitlements(project.teamId)
}

/**
 * Invalidate cached entitlements for a team and bump the video token revision
 * version so in-process token caches re-verify against current team entitlements.
 */
export async function invalidateTeamEntitlements(teamId: string): Promise<void> {
  try {
    const redis = getRedis()
    await Promise.all([
      redis.del(`${TEAM_ENTITLEMENTS_CACHE_PREFIX}${teamId}`),
      redis.incr(TOKEN_REV_VERSION_KEY),
    ])
  } catch {
    // Content reads always recheck current grants in Postgres.
  }
}

export function planEntitlementDeniedResponse(
  feature: PlanCapability,
  context?: { teamId?: string; currentPlan?: DisplayPlan },
): NextResponse {
  return NextResponse.json(
    {
      error: CAPABILITY_LABELS[feature],
      code: PLAN_ENTITLEMENT_ERROR_CODE,
      feature,
      requiredPlan: ENTERPRISE_PLAN,
      currentPlan: context?.currentPlan ?? FREE_PLAN,
    },
    { status: 403 },
  )
}

export async function requireTeamCapability(
  teamId: string,
  capability: PlanCapability,
): Promise<NextResponse | null> {
  const entitlements = await getTeamEntitlements(teamId)
  if (hasEntitlementCapability(entitlements, capability)) return null
  return planEntitlementDeniedResponse(capability, {
    teamId,
    currentPlan: entitlements.displayPlan,
  })
}

// Share responses disclose only the action that is unavailable. Never expose the
// owning team's subscription, support path or the terms of another tier.
export function shareCapabilityDeniedResponse(capability: PlanCapability): NextResponse {
  const error = capability === 'asset_download'
    ? '此链接未开放下载，如需原文件请联系分享方。'
    : capability === 'internal_comments' ? '此链接未开放该操作。' : '此链接未开放该清晰度。'
  return NextResponse.json(
    { error, code: SHARE_ERROR_CODES.PERMISSION_DENIED },
    { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function requireProjectCapability(
  projectId: string,
  capability: PlanCapability,
  viewer: 'studio' | { isAdmin: boolean; shareId?: string | null; viaShare?: boolean },
): Promise<NextResponse | null> {
  const entitlements = await getProjectTeamEntitlements(projectId)
  if (!entitlements) return NextResponse.json({ error: 'Project not found' }, { status: 404 })
  if (hasEntitlementCapability(entitlements, capability)) return null
  if (viewer !== 'studio' && (!viewer?.isAdmin || viewer.shareId || viewer.viaShare)) {
    return shareCapabilityDeniedResponse(capability)
  }
  return planEntitlementDeniedResponse(capability, {
    teamId: entitlements.teamId,
    currentPlan: entitlements.displayPlan,
  })
}

type DbClient = PrismaClient | Prisma.TransactionClient

export async function ensureLegacyEntitlementFeature(db: DbClient = prisma): Promise<void> {
  await db.platformFeature.upsert({
    where: { key: LEGACY_ENTITLEMENT_FEATURE_KEY },
    create: {
      key: LEGACY_ENTITLEMENT_FEATURE_KEY,
      name: '原内测存量权益保留',
      category: '套餐权益',
      defaultEnabled: false,
      description: '正式版上线前存量老团队保留原有高清审阅、原画质、下载及内部评论权益。',
    },
    update: {},
  })
}
