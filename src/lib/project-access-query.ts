// Shared by the worker and Web. Keep request authentication out of this runtime dependency graph.
import type { Prisma, PrismaClient } from '@prisma/client'
import type { AuthUser } from './auth'
import { prisma } from './db'
import { LIVE_PROJECT } from './project-recycle-policy'

type DbClient = PrismaClient | Prisma.TransactionClient

type ProjectViewerContext = Pick<AuthUser, 'id' | 'authorizedTeamId' | 'teamRole' | 'projectAccessScope'>

export function projectAccessWhere(user: ProjectViewerContext, teamId?: string | null): Prisma.ProjectWhereInput {
  const scopedTeamId = teamId || user.authorizedTeamId
  return {
    ...LIVE_PROJECT,
    team: {
      members: {
        some: {
          userId: user.id,
          status: 'ACTIVE',
        },
      },
    },
    ...(scopedTeamId ? { teamId: scopedTeamId } : {}),
    ...(user.teamRole === 'MEMBER' && user.projectAccessScope === 'ASSIGNED_ONLY'
      ? { members: { some: { userId: user.id } } }
      : {}),
    // 受限项目（frame.io restricted 语义）：只对项目成员与团队 OWNER/ADMIN 可见，普通成员直接不可见。
    OR: [
      { restricted: false },
      { restricted: true, members: { some: { userId: user.id } } },
      {
        restricted: true,
        team: {
          members: {
            some: { userId: user.id, status: 'ACTIVE', role: { in: ['OWNER', 'ADMIN'] } },
          },
        },
      },
    ],
  }
}

type FolderRestrictionRow = { id: string; parentId: string | null; restricted: boolean }

function restrictedFolderIds(rows: FolderRestrictionRow[]): string[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const ids = new Set<string>()
  for (const row of rows) {
    let cursor: FolderRestrictionRow | undefined = row
    while (cursor) {
      if (cursor.restricted) {
        ids.add(row.id)
        break
      }
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined
    }
  }
  return [...ids]
}

async function loadFolderRestrictions(db: DbClient, teamId: string) {
  return db.projectGroup.findMany({
    where: { teamId },
    select: { id: true, parentId: true, restricted: true },
  })
}

/**
 * Same visibility as projectAccessWhere, plus restricted project folders:
 * a folder restriction is inherited by its subtree, and its projects stay
 * visible only to their ProjectMembers and team OWNER/ADMIN.
 */
export async function projectAccessWhereWithFolders(user: ProjectViewerContext, teamId?: string | null): Promise<Prisma.ProjectWhereInput> {
  const base = projectAccessWhere(user, teamId)
  if (user.teamRole === 'OWNER' || user.teamRole === 'ADMIN') return base

  const scopedTeamId = teamId || user.authorizedTeamId
  if (!scopedTeamId) return base

  const restrictedIds = restrictedFolderIds(await loadFolderRestrictions(prisma, scopedTeamId))
  if (restrictedIds.length === 0) return base

  return {
    AND: [
      base,
      {
        OR: [
          { groupId: null },
          { groupId: { notIn: restrictedIds } },
          { members: { some: { userId: user.id } } },
        ],
      },
    ],
  }
}

export async function isProjectFolderRestricted(
  db: DbClient,
  project: { teamId: string; groupId: string | null },
): Promise<boolean> {
  if (!project.groupId) return false
  const rows = await loadFolderRestrictions(db, project.teamId)
  return restrictedFolderIds(rows).includes(project.groupId)
}
