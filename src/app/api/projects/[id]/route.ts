import { NextRequest, NextResponse } from 'next/server'
import { prisma, LIVE_VIDEO, LIVE_COMMENT } from '@/lib/db'
import { requireApiAdmin, requireApiUser } from '@/lib/auth'
import { canAccessProject, canAdministerProject, projectViewersWhere } from '@/lib/project-access'
import { requireProjectAction, getProjectAccessContext } from '@/lib/project-authorization'
import { canProject } from '@/lib/project-policy'
import { encrypt, decrypt } from '@/lib/encryption'
import { isSmtpConfigured, isSourceQualityPlaybackEnabled } from '@/lib/settings'
import { flushPendingClientNotifications } from '@/lib/notifications'
import { invalidateShareTokensByProject } from '@/lib/session-invalidation'
import { rateLimit } from '@/lib/rate-limit'
import { sanitizeComment } from '@/lib/comment-sanitization'
import { updateProjectSchema } from '@/lib/validation'
import { syncCompanyToDirectory } from '@/lib/client-directory-sync'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { logError, logMessage } from '@/lib/logging'
import { recordTeamAuditEvent } from '@/lib/team-audit'
import { dispatchDurableTask, recordDurableTask } from '@/lib/durable-tasks'
import { teamProjectStorageKey } from '@/lib/storage-keys'
import { hasProgressivePlayback, canPlaySourceQuality } from '@/lib/video-playback'
import {
  checkWechatText,
  CONTENT_VIOLATION_MESSAGE,
} from '@/lib/wechat-content-security'

export const runtime = 'nodejs'

// Comments and replies must hydrate the same author fields: sanitizeComment gates
// which of them a non-admin sees, and it cannot do that for a differently shaped reply author.
const COMMENT_USER_SELECT = {
  id: true,
  name: true,
  username: true,
  email: true,
  avatarUrl: true,
} as const

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const projectMessages = messages?.projects || {}

  const authResult = await requireApiUser(request)
  if (authResult instanceof Response) {
    return authResult
  }

  // Rate limiting: 60 requests per minute
  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 60,
    message: projectMessages.tooManyRequestsGeneric || 'Too many requests. Please slow down.'
  }, 'project-read')

  if (rateLimitResult) {
    return rateLimitResult
  }

  try {
    const { id } = await params
    // The review shell can defer comments until after the project/video data
    // is visible. Keep comments enabled by default for existing callers.
    const includeComments = request.nextUrl.searchParams.get('includeComments') !== 'false'

    if (!(await canAccessProject(prisma, authResult, id))) {
      return NextResponse.json({ error: '你没有这个项目的访问权限，请联系团队管理员' }, { status: 403 })
    }

    // Plain team members can read this project. Comment author PII (email,
    // department, bio) is reserved for project administrators, matching what
    // /api/comments already does. The same gate guards the clear-text share
    // password, so it is resolved for every request.
    const accessContext = await getProjectAccessContext(authResult.id, id)
    const projectRole = accessContext?.role ?? null
    const capabilities = {
      canUpload: canProject(projectRole, 'upload'),
      canEdit: canProject(projectRole, 'edit'),
      canDeleteContent: canProject(projectRole, 'delete'),
      canManageSettings: canProject(projectRole, 'manageSettings'),
      canManageMembers: canProject(projectRole, 'manageMembers'),
      canShare: canProject(projectRole, 'share'),
      canApprove: canProject(projectRole, 'approve'),
      canViewStats: canProject(projectRole, 'viewStats'),
    }
    const canAdminister = capabilities.canManageSettings
    const isProjectAdmin = !includeComments || canAdminister

    const project = await prisma.project.findUnique({
      where: { id },
      include: {
        videos: {
          where: { ...LIVE_VIDEO, status: { not: 'ROLLED_BACK' } },
          orderBy: { version: 'desc' },
          include: {
            sourceUpload: {
              select: { id: true, transcodeStatus: true },
            },
          },
        },
        ...(includeComments ? {
          comments: {
            where: { parentId: null, ...LIVE_COMMENT },
            include: {
              user: { select: COMMENT_USER_SELECT },
              replies: {
                include: {
                  user: { select: COMMENT_USER_SELECT },
                },
                orderBy: { createdAt: 'asc' },
              },
            },
            orderBy: { createdAt: 'desc' },
          },
        } : {}),
        recipients: {
          orderBy: [
            { isPrimary: 'desc' },
            { createdAt: 'asc' },
          ],
        },
        folders: {
          orderBy: { name: 'asc' },
          include: { _count: { select: { videos: { where: LIVE_VIDEO } } } },
        },
      },
    })

    if (!project) {
      return NextResponse.json({ error: projectMessages.projectNotFoundApi || 'Project not found' }, { status: 404 })
    }

    // The project payload only carries live, non-rolled-back videos. The version
    // panel still has to explain versions the user cannot see, so send back just
    // the version numbers and why they are hidden — never the deleted rows.
    const [deletedVersionRows, rolledBackVersionRows] = await Promise.all([
      prisma.video.findMany({
        where: { projectId: id, deletedAt: { not: null } },
        select: { name: true, version: true },
        orderBy: [{ name: 'asc' }, { version: 'asc' }],
      }),
      prisma.video.findMany({
        where: { projectId: id, status: 'ROLLED_BACK', deletedAt: null },
        select: { name: true, version: true },
        orderBy: [{ name: 'asc' }, { version: 'asc' }],
      }),
    ])
    const versionHistoryByName = new Map<string, { deletedVersions: number[]; rolledBackVersions: number[] }>()
    const versionHistoryFor = (name: string) => {
      let entry = versionHistoryByName.get(name)
      if (!entry) {
        entry = { deletedVersions: [], rolledBackVersions: [] }
        versionHistoryByName.set(name, entry)
      }
      return entry
    }
    for (const row of deletedVersionRows) versionHistoryFor(row.name).deletedVersions.push(row.version)
    for (const row of rolledBackVersionRows) versionHistoryFor(row.name).rolledBackVersions.push(row.version)
    const versionHistory = Array.from(versionHistoryByName, ([name, entry]) => ({ name, ...entry }))

    // Check SMTP configuration status
    const smtpConfigured = await isSmtpConfigured()

    /**
     * 身份行那枚人数＝能打开这个项目的人数。口径不在这里：见 projectViewersWhere
     * （src/lib/project-access.ts），成员名单走的是同一枚 where，所以「人数说能进」
     * 和「名单列得见人」不会各说各话。
     */
    const [memberCount, projectTeam] = await Promise.all([
      prisma.teamMember.count({ where: projectViewersWhere(project) }),
      prisma.team.findUnique({
        where: { id: project.teamId },
        select: { id: true, name: true, avatarUrl: true },
      }),
    ])

    const primaryRecipient = project.recipients?.find((r: any) => r.isPrimary) || project.recipients?.[0]
    const fallbackName = project.companyName || primaryRecipient?.name || 'Client'

    const sanitizedComments = includeComments
      ? (project as any).comments.map((comment: any) =>
          sanitizeComment(comment, isProjectAdmin, true, fallbackName, authResult.id, project.companyName)
        )
      : []

    // Decrypt password for admin view. Members only learn that a password
    // exists - the clear-text value stays behind the same gate as PATCH.
    const hasSharePassword = Boolean(project.sharePassword)
    const decryptedPassword = canAdminister && project.sharePassword
      ? decrypt(project.sharePassword)
      : null

    // Convert BigInt fields to strings for JSON serialization
    const sourceQualityEnabled = await isSourceQualityPlaybackEnabled()
    const projectData = {
      ...project,
      team: projectTeam,
      sourceQualityEnabled,
      memberCount,
      videos: project.videos.map((video: any) => ({
        ...video,
        // Background 1080p MP4 state, read by the review player's quality menu.
        // Kept explicit so the payload contract survives a narrower select later.
        local1080Status: video.local1080Status ?? 'NONE',
        local1080Error: video.local1080Error ?? null,
        hasSourceQuality: Boolean(sourceQualityEnabled && canPlaySourceQuality(video)),
        hasProgressivePlayback: hasProgressivePlayback(video),
        sourceQualityUnavailableReason: sourceQualityEnabled && !canPlaySourceQuality(video) && video.status === 'READY'
          ? 'source_quality_unsupported'
          : null,
        originalFileSize: video.originalFileSize.toString(),
        sourceQualityBytes: video.sourceQualityBytes?.toString() ?? null,
        createdAt: video.createdAt instanceof Date ? video.createdAt.toISOString() : video.createdAt ?? null,
        updatedAt: video.updatedAt instanceof Date ? video.updatedAt.toISOString() : video.updatedAt ?? null,
      })),
      comments: sanitizedComments,
      sharePassword: decryptedPassword,
      hasSharePassword,
      // PATCH requires canAdministerProject, so the settings form needs to know
      // whether saving is possible at all. Without it a plain member sees an
      // empty password box and a 保存 button that can only ever answer 403.
      canAdminister,
      projectRole,
      capabilities,
      versionHistory,
      smtpConfigured,
    }

    return NextResponse.json(projectData)
  } catch (error) {
    return NextResponse.json(
      { error: projectMessages.unableToProcessRequest || 'Unable to process request' },
      { status: 500 }
    )
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const projectMessages = messages?.projects || {}

  const { id } = await params
  const access = await requireProjectAction(request, id, 'manageSettings')
  if (access instanceof Response) return access
  const authResult = access.user

  // Rate limiting: mutation throttle
  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 30,
    message: projectMessages.tooManyProjectUpdateRequests || 'Too many project update requests. Please slow down.',
  }, 'project-update')
  if (rateLimitResult) return rateLimitResult

  try {
    const body = await request.json()
    const parsed = updateProjectSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }
    const validatedBody = parsed.data

    const securityFields = [
      { value: validatedBody.title, scene: 1 },
      { value: validatedBody.description, scene: 3 },
      { value: validatedBody.companyName, scene: 3 },
    ]
    for (const field of securityFields) {
      const securityCheck = await checkWechatText(field.value, { userId: authResult.id, scene: field.scene as 1 | 2 | 3 | 4 })
      if (!securityCheck.passed) {
        return NextResponse.json(
          { error: securityCheck.error },
          { status: securityCheck.error === CONTENT_VIOLATION_MESSAGE ? 400 : 503 },
        )
      }
    }

    const updateData: any = {}

    if (validatedBody.title !== undefined) {
      updateData.title = validatedBody.title
    }
    if (validatedBody.slug !== undefined) {
      const existingProject = await prisma.project.findFirst({
        where: {
          slug: validatedBody.slug,
          NOT: { id }
        }
      })
      
      if (existingProject) {
        return NextResponse.json(
          { error: projectMessages.shareLinkAlreadyInUse || 'This share link is already in use. Please choose a different one.' },
          { status: 409 }
        )
      }
      
      updateData.slug = validatedBody.slug
    }
    if (validatedBody.description !== undefined) {
      updateData.description = validatedBody.description || null
    }
    if (validatedBody.companyName !== undefined) {
      // Validate companyName (CRLF protection)
      if (validatedBody.companyName && /[\r\n]/.test(validatedBody.companyName)) {
        return NextResponse.json(
          { error: projectMessages.companyNameCannotContainLineBreaks || 'Company name cannot contain line breaks' },
          { status: 400 }
        )
      }
      updateData.companyName = validatedBody.companyName || null
    }

    if (validatedBody.clientCompanyId !== undefined) {
      updateData.clientCompanyId = validatedBody.clientCompanyId || null
    }

    if (validatedBody.groupId !== undefined) {
      const teamId = authResult.authorizedTeamId
      // requireApiAdmin guarantees a team, but an undefined teamId inside the filter below
      // would match *any* team's folder, so the write is refused rather than guessed at.
      if (!teamId) {
        return NextResponse.json({ error: 'You do not belong to a team' }, { status: 403 })
      }
      // null means "take it out of the folder". A real id must belong to this team, or the
      // project would be filed somewhere nobody in the console can reach.
      if (validatedBody.groupId) {
        const folder = await prisma.projectGroup.findFirst({
          where: { id: validatedBody.groupId, teamId },
          select: { id: true },
        })
        if (!folder) {
          return NextResponse.json({ error: projectMessages.folderNotFound }, { status: 400 })
        }
      }
      updateData.groupId = validatedBody.groupId
    }

    if (validatedBody.restricted !== undefined) {
      updateData.restricted = validatedBody.restricted
    }

    if (validatedBody.status !== undefined) {
      // Archive/unarchive stays team-level even though the rest of project
      // settings belongs to PROJECT_ADMIN.
      if (['ARCHIVED', 'IN_REVIEW'].includes(validatedBody.status) && !['OWNER', 'ADMIN'].includes(authResult.teamRole ?? '')) {
        return NextResponse.json({ error: 'Administrator permission required' }, { status: 403 })
      }
      updateData.status = validatedBody.status

      if (validatedBody.status === 'APPROVED') {
        updateData.approvedAt = new Date()
      }

      // When changing status away from APPROVED, clear approval metadata
      if (validatedBody.status !== 'APPROVED') {
        updateData.approvedAt = null
      }
    }

    if (validatedBody.enableRevisions !== undefined) {
      updateData.enableRevisions = validatedBody.enableRevisions
    }
    if (validatedBody.maxRevisions !== undefined) {
      updateData.maxRevisions = validatedBody.maxRevisions
    }

    if (validatedBody.restrictCommentsToLatestVersion !== undefined) {
      updateData.restrictCommentsToLatestVersion = validatedBody.restrictCommentsToLatestVersion
    }
    if (validatedBody.hideFeedback !== undefined) {
      updateData.hideFeedback = validatedBody.hideFeedback
    }
    if (validatedBody.timestampDisplay !== undefined) {
      updateData.timestampDisplay = validatedBody.timestampDisplay
    }

    if (validatedBody.previewResolution !== undefined) {
      updateData.previewResolution = validatedBody.previewResolution
    }

    if (validatedBody.skipTranscoding !== undefined) {
      updateData.skipTranscoding = validatedBody.skipTranscoding
    }

    if (validatedBody.applyPreviewLut !== undefined) {
      updateData.applyPreviewLut = validatedBody.applyPreviewLut
    }

    if (validatedBody.allowAssetDownload !== undefined) {
      updateData.allowAssetDownload = validatedBody.allowAssetDownload
    }

    if (validatedBody.guestShowPhotos !== undefined) {
      updateData.guestShowPhotos = validatedBody.guestShowPhotos
    }

    if (validatedBody.allowPhotoDownload !== undefined) {
      updateData.allowPhotoDownload = validatedBody.allowPhotoDownload
    }

    if (validatedBody.allowReverseShare !== undefined) {
      updateData.allowReverseShare = validatedBody.allowReverseShare
    }

    if (validatedBody.clientCanApprove !== undefined) {
      updateData.clientCanApprove = validatedBody.clientCanApprove
    }

    // Handle approved playback setting
    if (validatedBody.usePreviewForApprovedPlayback !== undefined) {
      updateData.usePreviewForApprovedPlayback = validatedBody.usePreviewForApprovedPlayback
    }

    if (validatedBody.showClientTutorial !== undefined) {
      updateData.showClientTutorial = validatedBody.showClientTutorial
    }

    let passwordWasChanged = false
    let authModeWasChanged = false
    let guestModeWasChanged = false
    let guestLatestOnlyWasChanged = false

    if (validatedBody.sharePassword !== undefined || validatedBody.authMode !== undefined || validatedBody.guestMode !== undefined || validatedBody.guestLatestOnly !== undefined) {
      const currentProject = await prisma.project.findUnique({
        where: { id },
        select: { authMode: true, sharePassword: true, guestMode: true, guestLatestOnly: true }
      })

      if (!currentProject) {
        return NextResponse.json({ error: projectMessages.projectNotFoundApi || 'Project not found' }, { status: 404 })
      }

      if (validatedBody.sharePassword !== undefined) {
        const currentPassword = currentProject.sharePassword ? decrypt(currentProject.sharePassword) : null

        if (validatedBody.sharePassword === null || validatedBody.sharePassword === '') {
          if (currentPassword !== null) {
            updateData.sharePassword = null
            passwordWasChanged = true
          }
        } else {
          if (validatedBody.sharePassword !== currentPassword) {
            updateData.sharePassword = encrypt(validatedBody.sharePassword)
            passwordWasChanged = true
          }
        }
      }

      if (validatedBody.authMode !== undefined) {
        if (currentProject.authMode !== validatedBody.authMode) {
          authModeWasChanged = true
        }

        const newAuthMode = validatedBody.authMode
        const newPassword = validatedBody.sharePassword

        if (newPassword === undefined && (newAuthMode === 'PASSWORD' || newAuthMode === 'BOTH')) {
          const currentPassword = currentProject?.sharePassword ? decrypt(currentProject.sharePassword) : null

          if (!currentPassword) {
            return NextResponse.json(
                { error: projectMessages.passwordAuthRequiresPassword || 'Password authentication mode requires a password' },
              { status: 400 }
            )
          }
        } else if ((newAuthMode === 'PASSWORD' || newAuthMode === 'BOTH') && (!newPassword || newPassword === '')) {
          return NextResponse.json(
              { error: projectMessages.passwordAuthRequiresPassword || 'Password authentication mode requires a password' },
            { status: 400 }
          )
        }

        updateData.authMode = validatedBody.authMode
      }

      if (validatedBody.guestMode !== undefined) {
        if (currentProject.guestMode !== validatedBody.guestMode) {
          guestModeWasChanged = true
        }
        updateData.guestMode = validatedBody.guestMode
      }

      if (validatedBody.guestLatestOnly !== undefined) {
        if (currentProject.guestLatestOnly !== validatedBody.guestLatestOnly) {
          guestLatestOnlyWasChanged = true
        }
        updateData.guestLatestOnly = validatedBody.guestLatestOnly
      }
    }

    // Separate validation when only password is being cleared without authMode change
    if (validatedBody.sharePassword !== undefined && validatedBody.authMode === undefined) {
      const currentProject = await prisma.project.findUnique({
        where: { id },
        select: { authMode: true }
      })

      if ((currentProject?.authMode === 'PASSWORD' || currentProject?.authMode === 'BOTH') &&
          (validatedBody.sharePassword === null || validatedBody.sharePassword === '')) {
        return NextResponse.json(
          { error: projectMessages.cannotRemovePasswordWhilePasswordAuth || 'Cannot remove password when using password authentication mode. Switch to "No Authentication" first.' },
          { status: 400 }
        )
      }
    }

    if (validatedBody.dueDate !== undefined) {
      updateData.dueDate = validatedBody.dueDate ? new Date(validatedBody.dueDate) : null
    }
    if (validatedBody.dueReminder !== undefined) {
      updateData.dueReminder = validatedBody.dueReminder
    }

    let previousClientSchedule: string | null = null
    if (validatedBody.clientNotificationSchedule !== undefined) {
      const current = await prisma.project.findUnique({
        where: { id },
        select: { clientNotificationSchedule: true }
      })
      previousClientSchedule = current?.clientNotificationSchedule || null
      updateData.clientNotificationSchedule = validatedBody.clientNotificationSchedule
    }
    if (validatedBody.clientNotificationTime !== undefined) {
      updateData.clientNotificationTime = validatedBody.clientNotificationTime
    }
    if (validatedBody.clientNotificationDay !== undefined) {
      updateData.clientNotificationDay = validatedBody.clientNotificationDay
    }

    // Update the project in database FIRST (before invalidating sessions)
    const project = await prisma.project.update({
      where: { id },
      data: updateData,
    })

    if (validatedBody.restricted !== undefined && authResult.authorizedTeamId) {
      await recordTeamAuditEvent(prisma, {
        teamId: authResult.authorizedTeamId,
        actorUserId: authResult.id,
        action: 'PROJECT_RESTRICTED_CHANGED',
        metadata: { projectId: id, restricted: project.restricted },
      })
    }

    // Flush pending client notifications when schedule changes
    if (previousClientSchedule !== null && validatedBody.clientNotificationSchedule !== previousClientSchedule) {
      logMessage(`[PROJECT] Client notification schedule changed for "${project.title}": ${previousClientSchedule} → ${validatedBody.clientNotificationSchedule}`)
      // Fire-and-forget: don't block the response
      void flushPendingClientNotifications(id).catch((error) => {
        logError('[PROJECT] Failed to flush pending client notifications after schedule change:', error)
      })
    }

    // SECURITY: After password, authMode, guestMode, or guestLatestOnly is updated in DB, invalidate ALL sessions for this project
    // This prevents clients from using old authentication/authorization even though security rules changed
    if (passwordWasChanged || authModeWasChanged || guestModeWasChanged || guestLatestOnlyWasChanged) {
      try {
        // Invalidate JWT-based share sessions
        const shareSessionsInvalidated = await invalidateShareTokensByProject(id)

        const changes: string[] = []
        if (passwordWasChanged) changes.push('password')
        if (authModeWasChanged) changes.push('auth mode')
        if (guestModeWasChanged) changes.push('guest mode')
        if (guestLatestOnlyWasChanged) changes.push('guest latest only')
        const changeReason = changes.join(' and ') + ' changed'

        logMessage(
          `[SECURITY] Project ${changeReason} - invalidated ${shareSessionsInvalidated} share sessions for project ${id}`
        )
      } catch (error) {
        logError('[SECURITY] Failed to invalidate project sessions after security change:', error)
        // Don't fail the request if session invalidation fails - security change is more important
      }

    }

    if (validatedBody.companyName && updateData.companyName) {
      syncCompanyToDirectory(id, updateData.companyName).catch(err => {
        logError('Failed to sync company to client directory:', err)
      })
    }

    // Never answer with the stored ciphertext: PATCH has to describe the project
    // the same way GET does, so the caller sees the clear-text password it is
    // allowed to see plus the `hasSharePassword` flag the settings form reads.
    const { sharePassword: storedSharePassword, ...updatedProject } = project
    return NextResponse.json({
      ...updatedProject,
      sharePassword: storedSharePassword ? decrypt(storedSharePassword) : null,
      hasSharePassword: Boolean(storedSharePassword),
    })
  } catch (error) {
    return NextResponse.json(
      { error: projectMessages.operationFailed || 'Operation failed' },
      { status: 500 }
    )
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const projectMessages = messages?.projects || {}

  // SECURITY: Require admin authentication
  const authResult = await requireApiAdmin(request)
  if (authResult instanceof Response) {
    return authResult
  }

  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 20,
    message: projectMessages.tooManyProjectDeleteRequests || 'Too many project delete requests. Please slow down.',
  }, 'project-delete')
  if (rateLimitResult) return rateLimitResult

  try {
    const { id } = await params
    if (!(await canAdministerProject(prisma, authResult, id))) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    const project = await prisma.project.findUnique({
      where: { id },
      include: {
        // Tombstones included: a video still sitting in the recycle bin belongs to
        // this project, so its files have to be reclaimed with everything else.
        videos: { include: { assets: true } },
        projectUploads: true,
      },
    })

    if (!project) {
      return NextResponse.json({ error: projectMessages.projectNotFoundApi || 'Project not found' }, { status: 404 })
    }

    // Collect every stored file referenced by this project's videos, their
    // assets, and reverse-share uploads. Deleting each explicitly (rather than
    // relying solely on the directory sweep below) ensures files are removed
    // even when the recursive/prefix delete can't run — e.g. S3 without
    // ListBucket, or a flaky network-backed mount.
    const filePaths: (string | null)[] = []
    for (const video of project.videos) {
      filePaths.push(
        video.originalStoragePath,
        video.preview2160Path,
        video.preview1080Path,
        video.preview720Path,
        (video as any).hlsPath,
        video.sourceQualityPath,
        video.cleanPreview2160Path,
        video.cleanPreview1080Path,
        video.cleanPreview720Path,
        video.thumbnailPath,
        ...video.assets.map((asset) => asset.storagePath),
      )
    }
    filePaths.push(...project.projectUploads.map((upload) => upload.storagePath))

    // SECURITY: Invalidate all share sessions for this project before deletion
    try {
      const invalidatedCount = await invalidateShareTokensByProject(id)
      logMessage(`[SECURITY] Project deleted - invalidated ${invalidatedCount} share sessions`)
    } catch (error) {
      logError('[SECURITY] Failed to invalidate sessions during project deletion:', error)
      // Continue with deletion even if session invalidation fails
    }

    const task = await prisma.$transaction(async (tx) => {
      const durableTask = await recordDurableTask(tx, 'DELETE_STORAGE', `delete-project-storage:${id}`, {
        paths: [...new Set(filePaths.filter((path): path is string => Boolean(path)))],
        // Storage keys are team-scoped; a bare `projects/<id>` prefix matches nothing,
        // which used to leave the whole project tree — including the MPS segment
        // directories that no row names — behind in COS forever.
        directories: [teamProjectStorageKey(project.teamId, id)],
      })
      // Audit rows have to outlive the project that produced them, but the rows that
      // survive may not keep personal data. The old CASCADE deleted them outright, which
      // solved the second half by destroying the first half.
      await tx.securityEvent.updateMany({
        where: { projectId: id },
        data: {
          ipAddress: null,
          referer: null,
          videoId: null,
          sessionId: null,
          details: { scrubbed: 'PROJECT_DELETED' },
        },
      })
      await tx.project.delete({ where: { id } })
      return durableTask
    })
    await dispatchDurableTask(task.id)

    return NextResponse.json({
      success: true,
      message: projectMessages.projectDeletedSuccessfully || 'Project and all related files deleted successfully'
    })
  } catch (error) {
    return NextResponse.json(
      { error: projectMessages.operationFailed || 'Operation failed' },
      { status: 500 }
    )
  }
}
