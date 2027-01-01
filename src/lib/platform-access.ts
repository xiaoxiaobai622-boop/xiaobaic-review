import { PLAN_STORAGE_GB } from './plan-storage'
import { measureFailedVideos } from './failed-upload-storage'
import { measureLegacyRecycleStorage } from './recycle-storage'
import type { Prisma } from '@prisma/client'
import { getTeamEntitlements, type TeamEntitlements } from './team-entitlements'
import { prisma } from '@/lib/db'
import { SYSTEM_SHARED_STORAGE_PREFIX } from '@/lib/storage-keys'

export const FREE_PLAN = 'FREE'
export const ENTERPRISE_PLAN = 'ENTERPRISE'
export const BETA_PLAN = 'BETA'

// 新建团队默认额度（5 名成员 / 5 GiB 存储，项目与视频数量不限）。
export const DEFAULT_TEAM_QUOTA = {
  maxMembers: 5,
  maxProjects: 0,
  maxVideos: 0,
  maxStorageGB: PLAN_STORAGE_GB.FREE,
} as const

// 保留旧导出名以兼容现有脚本引用。
export const BETA_QUOTA = DEFAULT_TEAM_QUOTA

// 「额度列填 0 或负数 = 不限」这一条口径原来住在 `@/lib/billing-pricing`，
// 写闸门是全站唯一还在用它的活代码；计费面 10-04 整体搬进 `src/disabled-billing/` 后就地自带一份，
// 免得一条通向已停功能的 import 把死代码拖回构建产物。搬回来的那天两枚二选一。
export function isUnlimitedQuota(value: number): boolean {
  return value <= 0
}

export function isTeamSubscriptionActive(_team: { subscriptionPlan: string; subscriptionExpiresAt: Date | null }) {
  // 免费内测期没有到期这回事：写闸门照旧调用这里，但只有团队状态能拦下写操作。
  return true
}

export async function isTeamFeatureEnabled(teamId: string, featureKey: string) {
  const [grant, feature] = await Promise.all([
    prisma.teamFeatureGrant.findUnique({
      where: { teamId_featureKey: { teamId, featureKey } },
      select: { enabled: true },
    }),
    prisma.platformFeature.findUnique({
      where: { key: featureKey },
      select: { defaultEnabled: true },
    }),
  ])

  return grant?.enabled ?? feature?.defaultEnabled ?? false
}

export function effectiveQuota<T extends { maxMembers: number; maxStorageGB: number; source: string; maxProjects: number }>(
  base: T, plan: Pick<TeamEntitlements, 'displayPlan' | 'hasLegacyEntitlement' | 'creatorGift'>,
) {
  const maxStorageGB = PLAN_STORAGE_GB[plan.displayPlan]
  if (plan.displayPlan !== 'CREATOR' && plan.creatorGift?.status !== 'ACTIVE') return { ...base, maxStorageGB }
  const protectSeats = base.source === 'MANUAL' || plan.hasLegacyEntitlement || plan.displayPlan === 'ENTERPRISE' ||
    base.maxMembers > DEFAULT_TEAM_QUOTA.maxMembers
  return {
    ...base,
    maxMembers: isUnlimitedQuota(base.maxMembers) ? base.maxMembers : protectSeats ? Math.max(3, base.maxMembers) : 3,
    maxStorageGB,
    maxProjects: 0,
  }
}

export async function getTeamQuota(teamId: string, db: Prisma.TransactionClient = prisma, plan?: TeamEntitlements) {
  const [row, entitlements] = await Promise.all([
    db.teamQuota.findUnique({ where: { teamId } }),
    plan ?? getTeamEntitlements(teamId, db),
  ])
  const base = row ? { ...row, recorded: true } : { teamId, ...BETA_QUOTA, source: 'PLAN', recorded: false }
  return { ...effectiveQuota(base, entitlements), base }
}

export async function getTeamUsage(teamId: string) {
  const [members, projects, videos] = await Promise.all([
    prisma.teamMember.count({ where: { teamId, status: 'ACTIVE' } }),
    prisma.project.count({ where: { teamId, isSystemSample: false } }),
    prisma.video.count({ where: {
      project: { teamId },
      originalStoragePath: { not: { startsWith: SYSTEM_SHARED_STORAGE_PREFIX } },
    } }),
  ])
  return { members, projects, videos }
}

/**
 * One place decides what a team's storage actually is. Two rows can name the same
 * object (a rolled-back version keeps its file through a 收录 copy, and promote
 * moves the collected file onto the video row), so summing per-row sizes charges
 * the team twice for one object — the meter therefore dedupes by path and keeps the
 * largest declaration. Tombstones are grouped separately rather than dropped: the
 * recycle bin really does still occupy the bucket for 7 days, and the upload gate
 * must count what it cannot reclaim, while the UI needs to show it as its own line.
 * "rank" only breaks size ties so a shared object always reports under the same
 * source — without it Postgres picks arbitrarily and the per-source split flips
 * between two identical requests.
 */
type TeamStorageUsageRow = {
  teamId: string
  projectId: string
  source: string
  inBin: boolean
  bytes: bigint
  versions: bigint
  unresolved: bigint
  reservedBytes: bigint
}

async function teamStorageUsageRows(teamIds: string[] | null, db: Prisma.TransactionClient = prisma) {
  const [legacy, failed] = await Promise.all([
    measureLegacyRecycleStorage(db, teamIds),
    measureFailedVideos(db, teamIds),
  ])
  return db.$queryRaw<TeamStorageUsageRow[]>`
    WITH named AS (
      SELECT p."teamId" AS "teamId", v."projectId" AS "projectId", v."originalStoragePath" AS path,
             coalesce(measured.bytes, nullif(v."originalFileSize", 0)) AS bytes,
             (v."deletedAt" IS NOT NULL) AS "inBin",
             CASE WHEN v."deletedAt" IS NULL AND v.status <> 'ROLLED_BACK' AND EXISTS (
               SELECT 1 FROM "Video" newer WHERE newer."projectId" = v."projectId" AND newer.name = v.name
                 AND newer.version > v.version AND newer."deletedAt" IS NULL AND newer.status NOT IN ('ROLLED_BACK','UPLOADING')
             ) THEN 'history' ELSE 'video' END AS source, 1 AS rank, v.status = 'UPLOADING' AS pending
      FROM "Video" v JOIN "Project" p ON p.id = v."projectId"
      LEFT JOIN jsonb_to_recordset(${JSON.stringify(failed)}::jsonb)
        AS measured(id text, path text, declared bigint, bytes bigint)
        ON measured.id = v.id AND v.status = 'ERROR' AND v."deletedAt" IS NULL
        AND v."originalStoragePath" = measured.path AND v."originalFileSize" = measured.declared
      WHERE (${teamIds}::text[] IS NULL OR p."teamId" = ANY(${teamIds}::text[])) AND (v."originalFileSize" > 0 OR v.status = 'ERROR')
      UNION ALL
      SELECT p."teamId", v."projectId", a."storagePath", a."fileSize", (v."deletedAt" IS NOT NULL), 'asset', 2, a."uploadCompletedAt" IS NULL
      FROM "VideoAsset" a JOIN "Video" v ON v.id = a."videoId" JOIN "Project" p ON p.id = v."projectId"
      WHERE (${teamIds}::text[] IS NULL OR p."teamId" = ANY(${teamIds}::text[])) AND a."fileSize" > 0
      UNION ALL
      SELECT p."teamId", u."projectId", u."storagePath", u."fileSize", false, 'upload', 3, u."uploadCompletedAt" IS NULL
      FROM "ProjectUpload" u JOIN "Project" p ON p.id = u."projectId"
      WHERE (${teamIds}::text[] IS NULL OR p."teamId" = ANY(${teamIds}::text[])) AND u."fileSize" > 0
      UNION ALL
      SELECT p."teamId", ph."projectId", obj.path, obj.bytes, (ph."deletedAt" IS NOT NULL), 'photo', 4, ph."uploadCompletedAt" IS NULL
      FROM "Photo" ph JOIN "Project" p ON p.id = ph."projectId"
      CROSS JOIN LATERAL (VALUES (ph."storagePath", ph."fileSize"), (ph."thumbnailPath", ph."thumbnailSize"), (ph."previewPath", ph."previewSize")) AS obj(path, bytes)
      WHERE (${teamIds}::text[] IS NULL OR p."teamId" = ANY(${teamIds}::text[]))
        AND obj.path IS NOT NULL AND obj.bytes > 0
      UNION ALL
      SELECT p."teamId", ph."projectId", a."storagePath", a."fileSize", (ph."deletedAt" IS NOT NULL), 'photo', 5, a."uploadCompletedAt" IS NULL
      FROM "PhotoAsset" a JOIN "Photo" ph ON ph.id = a."photoId" JOIN "Project" p ON p.id = ph."projectId"
      WHERE (${teamIds}::text[] IS NULL OR p."teamId" = ANY(${teamIds}::text[]))
        AND a."fileSize" > 0
      UNION ALL
      SELECT p."teamId", r."projectId", obj->>'path', (obj->>'bytes')::bigint, true, 'upload', 6, false
      FROM "RecycleBinItem" r JOIN "Project" p ON p.id = r."projectId"
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.metadata->'storageObjects') = 'array'
        THEN r.metadata->'storageObjects' ELSE '[]'::jsonb END) obj
      WHERE (${teamIds}::text[] IS NULL OR p."teamId" = ANY(${teamIds}::text[]))
        AND obj->>'bytes' ~ '^[0-9]+$'
      UNION ALL
      SELECT obj."teamId", obj."projectId", obj.path, obj.bytes, true, 'upload', 7, false
      FROM jsonb_to_recordset(${JSON.stringify(legacy)}::jsonb)
        AS obj("teamId" text, "projectId" text, path text, bytes bigint)
    ), deduped AS (
      SELECT DISTINCT ON ("teamId", path) "teamId", "projectId", max(bytes) OVER object AS bytes,
        max(bytes) OVER object - coalesce(max(bytes) FILTER (WHERE NOT pending) OVER object, 0) AS reserved,
        "inBin", source
      FROM named WHERE path NOT LIKE 'system/%'
      WINDOW object AS (PARTITION BY "teamId", path)
      ORDER BY "teamId", path, "inBin" ASC, rank ASC, bytes DESC NULLS LAST, "projectId"
    )
    SELECT "teamId", "projectId", source, "inBin", sum(bytes)::bigint AS bytes, coalesce(sum(reserved), 0)::bigint AS "reservedBytes", count(*) FILTER (WHERE bytes IS NULL) AS unresolved, count(*) FILTER (WHERE source = 'history') AS versions
    FROM deduped GROUP BY "teamId", "projectId", source, "inBin"
  `
}

export type TeamStorageBreakdown = {
  /** Objects named by rows that are not in the recycle bin. */
  liveBytes: bigint
  /** Objects only the recycle bin still names — recoverable, but not free. */
  recycleBinBytes: bigint
  totalBytes: bigint
  /** Incremental reservations already included in liveBytes or recycleBinBytes. */
  reservedBytes: bigint
  unresolvedObjects: number
  bySource: Record<'video' | 'history' | 'asset' | 'upload' | 'photo', bigint>
  byProject: Map<string, { liveBytes: bigint; recycleBinBytes: bigint; historyBytes: bigint; historyCount: number }>
}

const ZERO = BigInt(0)

export function emptyStorageBreakdown(): TeamStorageBreakdown {
  return {
    liveBytes: ZERO,
    recycleBinBytes: ZERO,
    totalBytes: ZERO,
    reservedBytes: ZERO,
    unresolvedObjects: 0,
    bySource: { video: ZERO, history: ZERO, asset: ZERO, upload: ZERO, photo: ZERO },
    byProject: new Map(),
  }
}

function summarizeStorageRows(rows: TeamStorageUsageRow[]): Map<string, TeamStorageBreakdown> {
  const byTeam = new Map<string, TeamStorageBreakdown>()
  for (const row of rows) {
    const breakdown = byTeam.get(row.teamId) ?? emptyStorageBreakdown()
    const bytes = row.bytes ?? ZERO
    breakdown.reservedBytes += row.reservedBytes
    breakdown.unresolvedObjects += Number(row.unresolved)
    const project = breakdown.byProject.get(row.projectId) ?? { liveBytes: ZERO, recycleBinBytes: ZERO, historyBytes: ZERO, historyCount: 0 }
    if (row.inBin) {
      breakdown.recycleBinBytes += bytes
      project.recycleBinBytes += bytes
    } else {
      breakdown.liveBytes += bytes
      project.liveBytes += bytes
    }
    if (row.source === 'history') {
      project.historyBytes += bytes
      project.historyCount += Number(row.versions)
    }
    if (!row.inBin && (row.source === 'history' || row.source === 'video' || row.source === 'asset' || row.source === 'upload' || row.source === 'photo')) {
      breakdown.bySource[row.source] += bytes
    }
    breakdown.byProject.set(row.projectId, project)
    byTeam.set(row.teamId, breakdown)
  }
  for (const breakdown of byTeam.values()) {
    breakdown.totalBytes = breakdown.liveBytes + breakdown.recycleBinBytes
  }
  return byTeam
}

export async function getTeamStorageBreakdown(teamId: string, db: Prisma.TransactionClient = prisma): Promise<TeamStorageBreakdown> {
  return summarizeStorageRows(await teamStorageUsageRows([teamId], db)).get(teamId) ?? emptyStorageBreakdown()
}

/** One query for a page of teams; the console list must not fan out per row. */
export async function getTeamStorageSummaries(teamIds: string[], db: Prisma.TransactionClient = prisma): Promise<Map<string, TeamStorageBreakdown>> {
  if (teamIds.length === 0) return new Map()
  return summarizeStorageRows(await teamStorageUsageRows(teamIds, db))
}

/**
 * Platform-wide meter: the same dedupe-by-path口径 as a single team's, so the console's
 * total can never contradict the sum of what each team is charged for.
 */
export async function getPlatformStorageTotals(): Promise<PlatformStorageTotals> {
  const breakdowns = summarizeStorageRows(await teamStorageUsageRows(null))
  const totals = emptyStorageBreakdown()
  for (const breakdown of breakdowns.values()) {
    totals.liveBytes += breakdown.liveBytes
    totals.recycleBinBytes += breakdown.recycleBinBytes
    totals.totalBytes += breakdown.totalBytes
    totals.reservedBytes += breakdown.reservedBytes
    totals.bySource.video += breakdown.bySource.video
    totals.bySource.history += breakdown.bySource.history
    totals.bySource.asset += breakdown.bySource.asset
    totals.bySource.upload += breakdown.bySource.upload
    totals.bySource.photo += breakdown.bySource.photo
  }
  return {
    liveBytes: Number(totals.liveBytes),
    recycleBinBytes: Number(totals.recycleBinBytes),
    totalBytes: Number(totals.totalBytes),
    reservedBytes: Number(totals.reservedBytes),
    bySource: {
      video: Number(totals.bySource.video),
      history: Number(totals.bySource.history),
      asset: Number(totals.bySource.asset),
      upload: Number(totals.bySource.upload),
      photo: Number(totals.bySource.photo),
    },
  }
}

export type PlatformStorageTotals = {
  liveBytes: number
  recycleBinBytes: number
  totalBytes: number
  reservedBytes: number
  bySource: Record<'video' | 'history' | 'asset' | 'upload' | 'photo', number>
}

export async function getTeamStorageUsage(teamId: string): Promise<bigint> {
  return (await getTeamStorageBreakdown(teamId)).totalBytes
}


export function availableStorageBytes(maxStorageGB: number, storage: TeamStorageBreakdown) {
  if (isUnlimitedQuota(maxStorageGB)) return null
  const remaining = BigInt(maxStorageGB) * BigInt(1024 ** 3) - storage.totalBytes
  return storage.unresolvedObjects || remaining < ZERO ? ZERO : remaining
}

export async function checkTeamStorageQuota(
  teamId: string, incomingBytes: number | bigint, db: Prisma.TransactionClient = prisma, plan?: TeamEntitlements,
) {
  const quota = await getTeamQuota(teamId, db, plan)
  const storage = await getTeamStorageBreakdown(teamId, db)
  const { totalBytes: usedBytes, unresolvedObjects } = storage
  const limitBytes = isUnlimitedQuota(quota.maxStorageGB) ? null : BigInt(quota.maxStorageGB) * BigInt(1024 ** 3)
  return {
    allowed: limitBytes === null || (unresolvedObjects === 0 && usedBytes + BigInt(incomingBytes) <= limitBytes),
    usedBytes, limitBytes, unresolvedObjects, availableBytes: availableStorageBytes(quota.maxStorageGB, storage),
  }
}
