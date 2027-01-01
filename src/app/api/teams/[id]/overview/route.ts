import { NextRequest, NextResponse } from 'next/server'
import { prisma, LIVE_VIDEO } from '@/lib/db'
import { requireApiUser } from '@/lib/auth'
import { projectAccessWhereWithFolders } from '@/lib/project-access-query'
import { RECYCLE_BIN_RETENTION_MS } from '@/lib/recycle-bin'
import { PLAN_STORAGE_GB } from '@/lib/plan-storage'
import { getUploadLimitGB } from '@/lib/team-upload-quota'
import { getTeamMember } from '@/lib/team-access'
import { availableStorageBytes, getTeamQuota, getTeamStorageBreakdown, getTeamUsage } from '@/lib/platform-access'
import { getTeamEntitlements, toTeamEntitlementSummary } from '@/lib/team-entitlements'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ZERO = BigInt(0)

function serializeBytes(value: bigint | null | undefined) {
  return value?.toString() ?? '0'
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authResult = await requireApiUser(request)
  if (authResult instanceof Response) return authResult

  const { id } = await params
  const membership = await getTeamMember(id, authResult.id)
  if (!membership || membership.status !== 'ACTIVE' || membership.team.status !== 'ACTIVE') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }

  const allProjects = request.nextUrl.searchParams.get('storage') === '1'
  const entitlements = await getTeamEntitlements(id)
  const [team, quota, storage, usage, projects, maxUploadSizeGB] = await Promise.all([
    prisma.team.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        avatarUrl: true,
        status: true,
        createdAt: true,
        subscriptionPlan: true,
        subscriptionStartedAt: true,
        subscriptionExpiresAt: true,
        // The seat gate counts ACTIVE members only; the panel has to show the same number.
        _count: { select: { members: { where: { status: 'ACTIVE' } }, projects: true } },
      },
    }),
    getTeamQuota(id, prisma, entitlements),
    getTeamStorageBreakdown(id),
    getTeamUsage(id),
    prisma.project.findMany({
      where: {
        ...await projectAccessWhereWithFolders({
          id: authResult.id, teamRole: membership.role, projectAccessScope: membership.projectAccessScope,
        }, id),
        ...(allProjects ? {} : { status: { not: 'ARCHIVED' } }),
      },
      orderBy: { updatedAt: 'desc' },
      take: allProjects ? undefined : 8,
      select: {
        id: true,
        title: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { videos: { where: LIVE_VIDEO }, members: true } },
      },
    }),
    getUploadLimitGB(prisma, id, entitlements),
  ])

  if (!team) return NextResponse.json({ error: 'Team not found' }, { status: 404 })

  const projectSummaries = projects.map((project) => {
    const usage = storage.byProject.get(project.id) ?? { liveBytes: ZERO, recycleBinBytes: ZERO, historyBytes: ZERO, historyCount: 0 }
    // Everything the team is charged for this project, recycle bin included, so the
    // project rows add back up to the team figure.
    return {
      ...project, sizeBytes: serializeBytes(usage.liveBytes + usage.recycleBinBytes),
      historyBytes: serializeBytes(usage.historyBytes),
      historyCount: usage.historyCount,
    }
  })
  if (allProjects) projectSummaries.sort((a, b) => {
    const diff = BigInt(b.sizeBytes) - BigInt(a.sizeBytes)
    return diff > 0 ? 1 : diff < 0 ? -1 : 0
  })

  return NextResponse.json({
    team,
    entitlements: toTeamEntitlementSummary(entitlements),
    currentRole: membership.role,
    retentionDays: RECYCLE_BIN_RETENTION_MS / 86400000,
    quota: {
      maxMembers: quota.maxMembers,
      maxProjects: quota.maxProjects,
      maxVideos: quota.maxVideos,
      maxStorageGB: quota.maxStorageGB,
      baseStorageGB: PLAN_STORAGE_GB[entitlements.afterCreatorPlan],
      maxUploadSizeGB,
    },
    usage: {
      members: team._count.members,
      projects: usage.projects,
      videos: usage.videos,
      usedBytes: serializeBytes(storage.liveBytes),
      totalBytes: serializeBytes(storage.totalBytes),
      reservedBytes: serializeBytes(storage.reservedBytes),
      availableBytes: availableStorageBytes(quota.maxStorageGB, storage)?.toString() ?? null,
      recycleBinBytes: serializeBytes(storage.recycleBinBytes),
      unresolvedObjects: storage.unresolvedObjects,
      bySource: {
        videos: serializeBytes(storage.bySource.video),
        history: serializeBytes(storage.bySource.history),
        assets: serializeBytes(storage.bySource.asset),
        uploads: serializeBytes(storage.bySource.upload),
        photos: serializeBytes(storage.bySource.photo),
      },
    },
    projects: projectSummaries,
  })
}
