import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requirePlatformAuth } from '@/lib/auth'
import { logPlatformAudit } from '@/lib/platform-audit'
import { logError } from '@/lib/logging'
import { creatorGiftSelect } from '@/lib/creator-gift'
import { betaGiftSelect, legacyGrantSelect } from '@/lib/beta-gift'
import {
  ENTERPRISE_PLAN,
  FREE_PLAN,
  LEGACY_ENTITLEMENT_FEATURE_KEY,
  ensureLegacyEntitlementFeature,
  getTeamEntitlements,
  invalidateTeamEntitlements,
  resolveTeamEntitlements,
} from '@/lib/team-entitlements'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PLAN_AUDIT_ACTIONS = [
  'TEAM_PLAN_CHANGE',
  'BETA_GIFT_GRANTED',
  'BETA_GIFT_REVOKED',
  'BETA_GIFT_ROLLBACK',
  'LEGACY_ENTITLEMENT_MIGRATED',
  'LEGACY_ENTITLEMENT_CHANGED',
  'LEGACY_ENTITLEMENT_ROLLBACK',
]

async function loadPlanHistory(teamId: string) {
  const events = await prisma.teamAuditEvent.findMany({
    where: {
      teamId,
      action: { in: PLAN_AUDIT_ACTIONS },
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  })

  const actorIds = [...new Set(events.map((e) => e.actorUserId).filter((v): v is string => Boolean(v)))]
  const actors = actorIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, name: true, email: true },
      })
    : []
  const actorMap = new Map(actors.map((a) => [a.id, a]))

  return events.map((event) => {
    const actor = event.actorUserId ? actorMap.get(event.actorUserId) : null
    return {
      id: event.id,
      action: event.action,
      actorUserId: event.actorUserId,
      actorName: actor?.name || actor?.email || (event.actorUserId ? event.actorUserId : '系统/迁移脚本'),
      metadata: event.metadata,
      createdAt: event.createdAt.toISOString(),
    }
  })
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requirePlatformAuth(request)
  if (user instanceof Response) return user
  const { id } = await params

  const team = await prisma.team.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      status: true,
      subscriptionPlan: true,
      subscriptionStartedAt: true,
      subscriptionExpiresAt: true,
      createdAt: true,
    },
  })
  if (!team) return NextResponse.json({ error: '团队不存在' }, { status: 404 })

  const [entitlements, history] = await Promise.all([
    getTeamEntitlements(id),
    loadPlanHistory(id),
  ])

  return NextResponse.json({
    team: {
      ...team,
      createdAt: team.createdAt.toISOString(),
      subscriptionStartedAt: team.subscriptionStartedAt.toISOString(),
      subscriptionExpiresAt: team.subscriptionExpiresAt?.toISOString() ?? null,
    },
    entitlements,
    history,
  })
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requirePlatformAuth(request)
  if (user instanceof Response) return user
  const { id } = await params

  const body = await request.json().catch(() => null)
  const action = body?.action
  const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''

  if (action !== 'ENABLE_ENTERPRISE' && action !== 'CANCEL_ENTERPRISE' && action !== 'REVOKE_BETA_GIFT') {
    return NextResponse.json({ error: '无效的操作类型' }, { status: 400 })
  }
  if (!reason || reason.length > 500) {
    return NextResponse.json({ error: '请填写操作原因（1–500 字）' }, { status: 400 })
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Serialize competing platform actions before reading the baseline.
      await tx.$queryRaw`SELECT id FROM "Team" WHERE id = ${id} FOR UPDATE`
      const team = await tx.team.findUnique({
        where: { id },
        select: {
          id: true,
          status: true,
          createdAt: true,
          betaGift: { select: betaGiftSelect },
          creatorGift: { select: creatorGiftSelect },
          subscriptionPlan: true,
          subscriptionStartedAt: true,
          subscriptionExpiresAt: true,
          featureGrants: {
            select: legacyGrantSelect,
          },
        },
      })
      if (!team) return null

      const now = new Date()
      const before = resolveTeamEntitlements(team, team.featureGrants, now)

      if (action === 'REVOKE_BETA_GIFT') {
        const result = { before, afterPlan: team.subscriptionPlan, hadLegacy: before.hasLegacyEntitlement }
        const gift = before.betaGift
        if (!gift || !['ACTIVE', 'SCHEDULED', 'SUSPENDED'].includes(gift.status)) {
          return { ...result, unchanged: true }
        }
        const affected = await tx.teamBetaGift.updateMany({
          where: { teamId: id, revokedAt: null, campaign: { rolledBackAt: null } },
          data: { revokedAt: now, revokedBy: user.id, revokeReason: reason },
        })
        if (affected.count !== 1) return { ...result, unchanged: true }
        await tx.teamAuditEvent.create({
          data: {
            teamId: id, actorUserId: user.id, action: 'BETA_GIFT_REVOKED',
            metadata: { operation: action, reason, startsAt: gift.startsAt, expiresAt: gift.expiresAt },
          },
        })
        return { ...result, unchanged: false }
      }

      if (action === 'ENABLE_ENTERPRISE') {
        if (before.hasDirectEnterprise) {
          return { unchanged: true, before, afterPlan: ENTERPRISE_PLAN, hadLegacy: before.hasLegacyEntitlement }
        }

        // A promotion must not turn compatibility with an old plan into a new
        // permanent grant. Cancellation restores the exact stored plan below.
        let compatibilityGrant: { id: string; updatedAt: Date } | undefined
        if (before.hasLegacyEntitlement && !before.betaGift &&
            !team.featureGrants.some(grant => grant.featureKey === LEGACY_ENTITLEMENT_FEATURE_KEY)) {
          await ensureLegacyEntitlementFeature(tx)
          const [created] = await tx.teamFeatureGrant.createManyAndReturn({
            data: [{ teamId: id, featureKey: LEGACY_ENTITLEMENT_FEATURE_KEY, enabled: true }],
            skipDuplicates: true, select: { id: true, updatedAt: true },
          })
          compatibilityGrant = created
        }

        await tx.team.update({
          where: { id },
          data: {
            subscriptionPlan: ENTERPRISE_PLAN,
            subscriptionStartedAt: now,
            subscriptionExpiresAt: null,
          },
        })

        await tx.teamAuditEvent.create({
          data: {
            teamId: id,
            actorUserId: user.id,
            action: 'TEAM_PLAN_CHANGE',
            metadata: {
              operation: 'ENABLE_ENTERPRISE',
              fromPlan: team.subscriptionPlan,
              fromStartedAt: team.subscriptionStartedAt.toISOString(),
              fromExpiresAt: team.subscriptionExpiresAt?.toISOString() ?? null,
              enabledAt: now.toISOString(),
              ...(compatibilityGrant ? {
                compatibilityGrantId: compatibilityGrant.id,
                compatibilityGrantUpdatedAt: compatibilityGrant.updatedAt.toISOString(),
              } : {}),
              toPlan: ENTERPRISE_PLAN,
              hadLegacyEntitlement: before.hasLegacyEntitlement,
              keepsLegacyEntitlement: before.hasLegacyEntitlement,
              reason,
            },
          },
        })

        return { unchanged: false, before, afterPlan: ENTERPRISE_PLAN, hadLegacy: before.hasLegacyEntitlement }
      }

      // CANCEL_ENTERPRISE
      if (!before.hasDirectEnterprise) {
        return { unchanged: true, before, afterPlan: team.subscriptionPlan, hadLegacy: before.hasLegacyEntitlement }
      }

      const lastEnableEvent = await tx.teamAuditEvent.findFirst({
        where: { teamId: id, action: 'TEAM_PLAN_CHANGE', metadata: { path: ['operation'], equals: 'ENABLE_ENTERPRISE' } },
        orderBy: { createdAt: 'desc' },
        select: { metadata: true },
      })
      const meta = (lastEnableEvent?.metadata && typeof lastEnableEvent.metadata === 'object' && !Array.isArray(lastEnableEvent.metadata))
        ? lastEnableEvent.metadata as Record<string, unknown>
        : null
      const matching = meta?.enabledAt === team.subscriptionStartedAt.toISOString()
      const previousPlan = (matching || !meta?.enabledAt) && typeof meta?.fromPlan === 'string' && meta.fromPlan !== ENTERPRISE_PLAN
        ? meta.fromPlan
        : null
      // Pre-launch enterprise rows have no baseline snapshot. Preserve their
      // recorded start, and let the migrated grant determine legacy rights.
      const restoredPlan = previousPlan || FREE_PLAN
      const startedAt = matching && typeof meta?.fromStartedAt === 'string'
        ? new Date(meta.fromStartedAt) : team.subscriptionStartedAt
      const expiresAt = matching && typeof meta?.fromExpiresAt === 'string'
        ? new Date(meta.fromExpiresAt) : null

      await tx.team.update({
        where: { id },
        data: {
          subscriptionPlan: restoredPlan,
          subscriptionStartedAt: startedAt,
          subscriptionExpiresAt: expiresAt,
        },
      })

      await tx.teamAuditEvent.create({
        data: {
          teamId: id,
          actorUserId: user.id,
          action: 'TEAM_PLAN_CHANGE',
          metadata: {
            operation: 'CANCEL_ENTERPRISE',
            fromPlan: team.subscriptionPlan,
            toPlan: restoredPlan,
            baselineSnapshotMatched: matching,
            restoredStartedAt: startedAt.toISOString(),
            restoredExpiresAt: expiresAt?.toISOString() ?? null,
            hadLegacyEntitlement: before.hasLegacyEntitlement,
            keepsLegacyEntitlement: before.hasLegacyEntitlement,
            reason,
          },
        },
      })

      return { unchanged: false, before, afterPlan: restoredPlan, hadLegacy: before.hasLegacyEntitlement }
    })

    if (!result) {
      return NextResponse.json({ error: '团队不存在' }, { status: 404 })
    }

    await invalidateTeamEntitlements(id)

    if (!result.unchanged) {
      await logPlatformAudit({
        request,
        actorId: user.id,
        action: action === 'REVOKE_BETA_GIFT' ? 'BETA_GIFT_REVOKED' : 'TEAM_PLAN_CHANGE',
        teamId: id,
        targetType: 'Team',
        targetId: id,
        details: {
          operation: action,
          fromPlan: result.before.rawSubscriptionPlan,
          toPlan: result.afterPlan,
          hadLegacyEntitlement: result.hadLegacy,
          reason,
        },
      }).catch((err) => logError('[PLATFORM] Failed to audit team plan change:', err))
    }

    const [entitlements, history] = await Promise.all([
      getTeamEntitlements(id),
      loadPlanHistory(id),
    ])

    return NextResponse.json({ entitlements, history })
  } catch (error) {
    logError('[PLATFORM] Failed to update team plan:', error)
    return NextResponse.json({ error: '套餐变更失败，请稍后重试' }, { status: 500 })
  }
}
