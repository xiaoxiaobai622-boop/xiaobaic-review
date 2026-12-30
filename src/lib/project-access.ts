import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUserFromRequest, getShareAuth, getPresentedShareTokenId } from '@/lib/auth'
import { prisma, LIVE_VIDEO } from '@/lib/db'
import { getClientIpAddress } from '@/lib/utils'
import type { AuthUser, ShareTokenFailure } from '@/lib/auth'
import { SHARE_ERROR_CODES } from '@/lib/share-error-codes'
import { logShareDenial, requestEndpoint, shareTokenFromPath } from '@/lib/share-auth'
import type { Prisma, PrismaClient } from '@prisma/client'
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

/** True when the project sits in a restricted folder and this user is neither a member nor a team admin. */
export async function projectFolderAccessDenied(
  db: DbClient,
  user: Pick<AuthUser, 'id' | 'teamRole'>,
  project: { id: string; teamId: string; groupId: string | null },
  hasProjectMembership: boolean,
): Promise<boolean> {
  if (!project.groupId) return false
  if (user.teamRole === 'OWNER' || user.teamRole === 'ADMIN') return false
  if (hasProjectMembership) return false
  return isProjectFolderRestricted(db, project)
}

function projectAccessWhereForUser(user: AuthUser, projectId: string): Prisma.ProjectWhereInput {
  const assignmentAccess: Prisma.ProjectWhereInput = user.projectAccessScope === 'ASSIGNED_ONLY'
    ? {
        OR: [
          {
            team: {
              members: {
                some: {
                  userId: user.id,
                  status: 'ACTIVE',
                  role: { in: ['OWNER', 'ADMIN'] },
                },
              },
            },
          },
          { members: { some: { userId: user.id } } },
        ],
      }
    : {}

  return {
    id: projectId,
    ...LIVE_PROJECT,
    ...(user.authorizedTeamId ? { teamId: user.authorizedTeamId } : {}),
    team: {
      members: {
        some: {
          userId: user.id,
          status: 'ACTIVE',
        },
      },
    },
    // 两枚 OR 都要作数，所以都塞进 AND 数组：摊在同一层里后写的 `OR` 会顶掉前面那枚
    // （JS 对象字面量同名键后者赢），「仅指定项目」的成员于是看得见所有非受限项目 —— 403 变 200。
    AND: [
      assignmentAccess,
      // 与列表同一口径：受限项目只有项目成员和团队 OWNER/ADMIN 打得开。
      {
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
      },
    ],
  }
}

/**
 * 「能打开这个项目的人」的唯一口径：本团队 ACTIVE 成员里，角色不是 MEMBER 的、
 * 或授权范围不是「仅指定项目」的、或本项目确实认领了他的。三条分支抄上面那枚
 * projectAccessWhereForUser，也就是端点自己拒 403 用的那批人。
 *
 * 身份块那行人数、成员名单、加人撤人后的可见性都必须从这一枚 where 取。多写一份
 * OR 就是下一次改动的定时炸弹：「人数说能进」和「端点真让进」会各说各话。
 */
export function projectViewersWhere(project: { id: string; teamId: string; restricted?: boolean }): Prisma.TeamMemberWhereInput {
  const base = { teamId: project.teamId, status: 'ACTIVE' as const }

  // Restricted projects are invisible to MEMBER+ALL_PROJECTS unless they have
  // an explicit ProjectMember row. The identity count and the member panel must
  // use this same list, otherwise they count people who get a 403 on open.
  if (project.restricted) {
    return {
      ...base,
      OR: [
        { role: { not: 'MEMBER' } },
        { user: { projectMemberships: { some: { projectId: project.id } } } },
      ],
    }
  }

  return {
    ...base,
    OR: [
      { role: { not: 'MEMBER' } },
      {
        user: {
          teamMemberships: {
            some: {
              teamId: project.teamId,
              status: 'ACTIVE',
              projectAccessScope: { not: 'ASSIGNED_ONLY' },
            },
          },
        },
      },
      { user: { projectMemberships: { some: { projectId: project.id } } } },
    ],
  }
}

/**
 * Resolve the caller's role/scope from the project's own team. Share-page
 * callers reach verifyProjectAccess with a bare account user whose
 * projectAccessScope is only the account default; using that would let a
 * multi-team user's scope from one team leak into another.
 */
async function resolveProjectAuthUser(
  db: DbClient,
  user: AuthUser,
  projectId: string,
): Promise<AuthUser | null> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { teamId: true, team: { select: { status: true } } },
  })
  if (!project || project.team.status !== 'ACTIVE') return null

  const membership = await db.teamMember.findUnique({
    where: { teamId_userId: { teamId: project.teamId, userId: user.id } },
    select: {
      role: true,
      status: true,
      projectAccessScope: true,
      defaultProjectRole: true,
    },
  })
  if (!membership || membership.status !== 'ACTIVE') return null

  return {
    ...user,
    authorizedTeamId: project.teamId,
    teamRole: membership.role,
    projectAccessScope: membership.projectAccessScope,
    defaultProjectRole: membership.defaultProjectRole,
  }
}

export async function canAccessProject(db: DbClient, user: AuthUser, projectId: string) {
  // Routes that reach this with a bare getCurrentUserFromRequest user carry the
  // account-level scope, not the selected team's. Resolve it from the project's
  // own membership before applying the predicate.
  const scopedUser = user.authorizedTeamId && user.teamRole
    ? user
    : await resolveProjectAuthUser(db, user, projectId)
  if (!scopedUser) return false

  const project = await db.project.findFirst({
    where: projectAccessWhereForUser(scopedUser, projectId),
    select: { id: true, teamId: true, groupId: true },
  })
  if (!project) return false
  if (!project.groupId || scopedUser.teamRole === 'OWNER' || scopedUser.teamRole === 'ADMIN') return true

  const membership = await db.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId: scopedUser.id } },
    select: { role: true },
  })
  if (membership) return true
  return !(await projectFolderAccessDenied(db, scopedUser, project, false))
}

/**
 * Resolve a video only when its parent project is accessible to the user.
 * This folds the project-membership and video-ownership checks into one
 * indexed query for the high-frequency admin token endpoint.
 */
export async function findAccessibleVideo(
  db: DbClient,
  user: AuthUser,
  projectId: string,
  videoId: string,
): Promise<{
  id: string
  projectId: string
  status: string
  originalStoragePath: string
  hlsPath: string | null
  originalFileName: string
  codec: string | null
  sourceQualityPath: string | null
  sourceQualityError: string | null
  project: { watermarkEnabled: boolean; applyPreviewLut: boolean }
} | null> {
  const video = await db.video.findFirst({
    where: {
      id: videoId,
      projectId,
      project: projectAccessWhereForUser(user, projectId),
    },
    select: {
      id: true,
      projectId: true,
      status: true,
      originalStoragePath: true,
      hlsPath: true,
      originalFileName: true,
      codec: true,
      sourceQualityPath: true,
      sourceQualityError: true,
      project: { select: { teamId: true, groupId: true, watermarkEnabled: true, applyPreviewLut: true } },
    },
  })
  if (!video) return null
  if (!video.project.groupId || user.teamRole === 'OWNER' || user.teamRole === 'ADMIN') return video

  const membership = await db.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId: user.id } },
    select: { role: true },
  })
  if (membership) return video
  if (await projectFolderAccessDenied(db, user, { id: projectId, teamId: video.project.teamId, groupId: video.project.groupId }, false)) return null
  return video
}

export async function canAdministerProject(db: DbClient, user: AuthUser, projectId: string, options?: { includeRecycled?: boolean }) {
  const project = await db.project.findFirst({
    where: {
      id: projectId,
      ...(options?.includeRecycled ? {} : LIVE_PROJECT),
      ...(user.authorizedTeamId ? { teamId: user.authorizedTeamId } : {}),
      team: {
        status: 'ACTIVE',
        members: {
          some: {
            userId: user.id,
            status: 'ACTIVE',
            role: { in: ['OWNER', 'ADMIN'] },
          },
        },
      },
    },
    select: { id: true },
  })
  return Boolean(project)
}

export async function canManageProjectApproval(db: DbClient, user: AuthUser, projectId: string) {
  const project = await db.project.findFirst({
    where: {
      id: projectId,
      ...LIVE_PROJECT,
      ...(user.authorizedTeamId ? { teamId: user.authorizedTeamId } : {}),
      team: {
        status: 'ACTIVE',
        members: {
          some: {
            userId: user.id,
            status: 'ACTIVE',
          },
        },
      },
      OR: [
        { createdById: user.id },
        {
          team: {
            members: {
              some: {
                userId: user.id,
                status: 'ACTIVE',
                role: { in: ['OWNER', 'ADMIN'] },
              },
            },
          },
        },
      ],
    },
    select: { id: true },
  })

  return Boolean(project)
}

export async function nextProjectCode(db: DbClient, teamId: string) {
  // Two-key form: the class id stays fixed and the team id derives the object key, so
  // creating a project in one team no longer queues every other team behind it.
  await db.$executeRaw`SELECT pg_advisory_xact_lock(86230401, hashtext(${teamId}))`
  const existing = await db.project.findMany({
    where: { teamId },
    select: { projectCode: true },
  })
  const used = new Set(existing.map((item) => Number(item.projectCode)))
  for (let value = 1; value <= 999; value += 1) {
    if (!used.has(value)) return String(value).padStart(3, '0')
  }
  throw new Error('PROJECT_CODE_LIMIT_REACHED')
}

function insufficientPermissionResponse(
  request: NextRequest,
  shareToken: string | null,
  permissions: string[],
  options?: { requiredPermission?: string; requiredAnyPermission?: string[] },
): NextResponse | null {
  const required = options?.requiredPermission
  if (required && !permissions.includes(required)) {
    logShareDenial({ shareToken, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.PERMISSION_DENIED })
    return NextResponse.json(
      { error: 'Insufficient permissions', code: SHARE_ERROR_CODES.PERMISSION_DENIED, requiredPermission: required },
      { status: 403 },
    )
  }
  const anyOf = options?.requiredAnyPermission
  if (anyOf && anyOf.length > 0 && !anyOf.some(permission => permissions.includes(permission))) {
    logShareDenial({ shareToken, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.PERMISSION_DENIED })
    return NextResponse.json(
      { error: 'Insufficient permissions', code: SHARE_ERROR_CODES.PERMISSION_DENIED, requiredAnyPermission: anyOf },
      { status: 403 },
    )
  }
  return null
}

/**
 * Verify project access using dual authentication pattern
 *
 * Two authentication paths:
 * 1. Admin Path: JWT authentication (bypasses password protection)
 * 2. Share Path: bearer share token scoped to project
 *
 * This replaces duplicate auth logic in 6+ API routes.
 *
 * @param request - Next.js request object
 * @param projectId - Project ID to verify access for
 * @param sharePassword - Project's share password (null if not password-protected)
 * @returns Object with authorization status and user type
 */
export async function verifyProjectAccess(
  request: NextRequest,
  projectId: string,
  _sharePassword: string | null,
  authMode: string = 'PASSWORD',
  options?: {
    requiredPermission?: string
    requiredAnyPermission?: string[]
    allowGuest?: boolean
  }
): Promise<{
  authorized: boolean
  isAdmin: boolean
  isAuthenticated: boolean
  isGuest?: boolean
  permissions?: string[]
  studioUserId?: string
  shareTokenSessionId?: string
  shareId?: string
  policyFingerprint?: string
  shareFailure?: ShareTokenFailure
  errorResponse?: NextResponse
}> {
  const allowGuest = options?.allowGuest ?? true

  // Check if user is admin (admins bypass password protection)
  const rawUser = await getCurrentUserFromRequest(request)
  const currentUser = rawUser
    ? await resolveProjectAuthUser(prisma, rawUser, projectId)
    : null
  const isAdmin = Boolean(currentUser)
  const shareAuth = await getShareAuth(request)
  const shareContext = shareAuth.payload
  const shareToken = shareContext?.shareId || getPresentedShareTokenId(request) || shareTokenFromPath(request)

  const hasTeamAccess = currentUser
    ? await canAccessProject(prisma, currentUser, projectId)
    : false

  if (currentUser && hasTeamAccess) {
    return {
      authorized: true,
      isAdmin: true,
      isAuthenticated: true,
      permissions: ['view', 'comment', 'download', 'approve', 'attach'],
      studioUserId: currentUser.id,
      shareTokenSessionId: currentUser.sessionId
        ? `admin:${currentUser.sessionId}`
        : `member:${currentUser.id}`,
    }
  }

  // A bearer that was presented and refused is an authentication failure. It
  // must be answered before the anonymous (authMode NONE) branch, which would
  // otherwise treat the missing context as a view-only visitor and turn an
  // expired token into "Insufficient permissions".
  if (shareAuth.failure) {
    return {
      authorized: false,
      isAdmin: false,
      isAuthenticated: false,
      permissions: [],
      shareFailure: shareAuth.failure,
      errorResponse: NextResponse.json(
        { error: shareAuth.failure.message, code: shareAuth.failure.code },
        { status: 401 },
      ),
    }
  }

  const isUnauthenticated = authMode === 'NONE'
  if (isUnauthenticated && !shareContext) {
    const sessionId = `none:${projectId}:${getClientIpAddress(request)}`
    // authMode NONE only removes the gate for *entering* the project. It is not
    // a grant for commenting, downloading or approving, so the caller's
    // requiredPermission still has to be satisfied by this baseline.
    const permissions = ['view']
    const denied = insufficientPermissionResponse(request, shareToken, permissions, options)
    if (denied) {
      return {
        authorized: false,
        isAdmin: false,
        isAuthenticated: true,
        isGuest: false,
        permissions,
        errorResponse: denied,
      }
    }
    return {
      authorized: true,
      isAdmin: false,
      isAuthenticated: true,
      isGuest: false,
      permissions,
      shareTokenSessionId: sessionId,
    }
  }

  if (!shareContext) {
    return {
      authorized: false,
      isAdmin: false,
      isAuthenticated: false,
      errorResponse: NextResponse.json(
        { error: 'Authentication required', code: SHARE_ERROR_CODES.AUTH_REQUIRED, authMode },
        { status: 401 }
      )
    }
  }

  if (shareContext.projectId !== projectId) {
    return {
      authorized: false,
      isAdmin: false,
      isAuthenticated: false,
      errorResponse: NextResponse.json(
        { error: 'Access denied', code: SHARE_ERROR_CODES.TOKEN_SCOPE_MISMATCH },
        { status: 401 }
      )
    }
  }

  const isGuest = !!shareContext.guest
  const permissions = Array.isArray(shareContext.permissions) ? shareContext.permissions : []

  if (!allowGuest && isGuest) {
    logShareDenial({ shareToken, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.GUEST_RESTRICTED })
    return {
      authorized: false,
      isAdmin: false,
      isAuthenticated: true,
      isGuest: true,
      permissions,
      errorResponse: NextResponse.json(
        { error: 'Guest access is restricted for this action', code: SHARE_ERROR_CODES.GUEST_RESTRICTED },
        { status: 403 }
      )
    }
  }

  const permissionDenied = insufficientPermissionResponse(request, shareToken, permissions, options)
  if (permissionDenied) {
    return {
      authorized: false,
      isAdmin: false,
      isAuthenticated: true,
      isGuest,
      permissions,
      errorResponse: permissionDenied,
    }
  }

  return {
    authorized: true,
    isAdmin: false,
    isAuthenticated: true,
    isGuest,
    permissions,
    shareTokenSessionId: shareContext.sessionId,
    shareId: shareContext.shareId,
    policyFingerprint: shareContext.policyFingerprint,
  }
}

export async function fetchProjectWithVideos(
  token: string,
  isGuest: boolean,
  guestLatestOnly: boolean,
  projectId: string
) {
  // The share response only exposes playback metadata. Selecting the exact
  // fields here avoids pulling original storage paths, processing errors and
  // other large/internal columns into every share-page request.
  const videoSelect = {
    id: true,
    name: true,
    version: true,
    versionLabel: true,
    originalFileName: true,
    originalFileSize: true,
    duration: true,
    width: true,
    height: true,
    fps: true,
    codec: true,
    status: true,
    approved: true,
    approvedAt: true,
    reviewStatus: true,
    thumbnailPath: true,
    hlsPath: true,
    originalStoragePath: true,
    sourceQualityPath: true,
    sourceQualityError: true,
    preview2160Path: true,
    preview1080Path: true,
    preview720Path: true,
    cleanPreview2160Path: true,
    cleanPreview1080Path: true,
    cleanPreview720Path: true,
    // Background 1080p MP4 state for the review player's quality menu.
    local1080Status: true,
    local1080Error: true,
    folderId: true,
    createdAt: true,
    updatedAt: true,
    _count: { select: { assets: { where: { uploadCompletedAt: { not: null } } } } },
  } as const
  const projectSelect = {
    id: true,
    title: true,
    description: true,
    slug: true,
    status: true,
    companyName: true,
    sharePassword: true,
    authMode: true,
    guestMode: true,
    guestLatestOnly: true,
    guestShowPhotos: true,
    timestampDisplay: true,
    enableRevisions: true,
    maxRevisions: true,
    restrictCommentsToLatestVersion: true,
    hideFeedback: true,
    previewResolution: true,
    watermarkEnabled: true,
    applyPreviewLut: true,
    usePreviewForApprovedPlayback: true,
    allowAssetDownload: true,
    allowPhotoDownload: true,
    allowReverseShare: true,
    clientCanApprove: true,
    showClientTutorial: true,
  } as const

  if (isGuest && guestLatestOnly) {
    const allVideos = await prisma.video.findMany({
      where: {
        projectId,
        status: 'READY',
      },
      orderBy: { version: 'desc' },
      select: { id: true, name: true, version: true },
    })

    const latestVideoIds: string[] = []
    const seenNames = new Set<string>()
    for (const video of allVideos) {
      if (!seenNames.has(video.name)) {
        latestVideoIds.push(video.id)
        seenNames.add(video.name)
      }
    }

    return prisma.project.findUnique({
      where: { slug: token },
      select: {
        ...projectSelect,
        videos: {
          where: {
            ...LIVE_VIDEO,
            id: { in: latestVideoIds },
            status: 'READY',
          },
          orderBy: { version: 'desc' },
          select: videoSelect,
        },
      },
    })
  }

  return prisma.project.findUnique({
    where: { slug: token },
    select: {
      ...projectSelect,
      videos: {
        where: { ...LIVE_VIDEO, status: 'READY' as const },
        orderBy: { version: 'desc' },
        select: videoSelect,
      },
    },
  })
}
