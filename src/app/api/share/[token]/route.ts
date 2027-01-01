import { displayBrand } from '@/lib/marketing/brand'
import { photoScopeWhere } from '@/lib/photo-policy'
import { isLocal1080AllowedForDimensions } from '@/lib/playback-quality'
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'node:crypto'
import { prisma } from '@/lib/db'
import { isSmtpConfigured, getRateLimitSettings, getShareTokenTtlSeconds, isSourceQualityPlaybackEnabled } from '@/lib/settings'
import { getCurrentUserFromRequest, getShareAuth, signShareToken } from '@/lib/auth'
import { getPrimaryRecipient, getProjectRecipients } from '@/lib/recipients'
import { verifyProjectAccess, fetchProjectWithVideos } from '@/lib/project-access'
import { rateLimit } from '@/lib/rate-limit'
import { trackSharePageAccess, readAnalyticsConsent, recordExternalPageOpen } from '@/lib/share-access-tracking'
import { getRedis } from '@/lib/redis'
import { getClientIpAddress } from '@/lib/utils'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { getReviewCapabilities, type ReviewViewerInput } from '@/lib/review-capabilities'
import { resolveShareMetadata, isShareLinkActive, incrementShareLinkView, scopeVideoIds, linkPermissions, noneAccessSessionId, shareAllowsProjectPhotos, shareAllowsUploads, shareAuthFingerprint, sharePolicyFingerprint, isPhotoGuestShare } from '@/lib/share-links'
import { SHARE_ERROR_CODES } from '@/lib/share-error-codes'
import { logShareDenial, requestEndpoint } from '@/lib/share-auth'
import { isShareSessionRevoked } from '@/lib/session-invalidation'
import { hasProgressivePlayback, canPlaySourceQuality, previewMenuTiers } from '@/lib/video-playback'
import { getTeamEntitlements } from '@/lib/team-entitlements'
export const runtime = 'nodejs'




export const dynamic = 'force-dynamic'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const { token } = await params
    const locale = await getConfiguredLocale().catch(() => 'en')
    const messages = await loadLocaleMessages(locale).catch(() => null)
    const shareMessages = messages?.share
    const { shareSessionRateLimit } = await getRateLimitSettings()
    const shareTtlSeconds = await getShareTokenTtlSeconds()

    const rateLimitResult = await rateLimit(request, {
      windowMs: 15 * 60 * 1000,
      maxRequests: shareSessionRateLimit || 300,
      message: shareMessages?.tooManyRequestsGeneric || 'Too many requests. Please try again later.'
    }, `share-access:${token}`)
    if (rateLimitResult) return rateLimitResult

    // This endpoint performs the one full project/video query needed for the
    // response below. Resolve authorization metadata separately so the same
    // request does not first hydrate every video and folder twice.
    const resolved = await resolveShareMetadata(token)
    const resolvedProject = resolved.project
    const shareLink = resolved.link
    const policy = resolved.policy
    if (policy && !isShareLinkActive(policy)) {
      return NextResponse.json({
        error: 'This share link is no longer active',
        code: SHARE_ERROR_CODES.LINK_INACTIVE,
      }, { status: 410 })
    }
    const projectMeta = resolvedProject && policy ? {
      id: resolvedProject.id,
      guestMode: isPhotoGuestShare(policy, resolvedProject),
      guestLatestOnly: resolvedProject.guestLatestOnly,
      guestShowPhotos: resolvedProject.guestShowPhotos,
      sharePassword: policy.sharePassword || resolvedProject.sharePassword,
      authMode: policy.authMode || resolvedProject.authMode,
    } : null

    if (!projectMeta) {
      // SECURITY: Return same response shape as auth-required projects
      // to prevent project enumeration via status code differences
      return NextResponse.json({
        error: shareMessages?.authenticationRequired || 'Authentication required',
        code: SHARE_ERROR_CODES.AUTH_REQUIRED,
        authMode: 'PASSWORD',
        guestMode: false,
      }, { status: 401 })
    }

    const shareAuth = await getShareAuth(request)
    const shareContext = shareAuth.payload
    if (shareAuth.failure) {
      const currentUser = await getCurrentUserFromRequest(request)
      if (currentUser?.role !== 'ADMIN') {
        const isAuthGate = shareAuth.failure.code === SHARE_ERROR_CODES.AUTH_REQUIRED
        return NextResponse.json({
          error: shareAuth.failure.message,
          code: shareAuth.failure.code,
          ...(isAuthGate ? {
            requiresPassword: true,
            authMode: projectMeta.authMode || 'PASSWORD',
            guestMode: projectMeta.guestMode || false,
          } : {}),
        }, { status: 401 })
      }
    }
    if (shareLink && shareContext && shareContext.shareId !== token) {
      logShareDenial({ shareToken: shareContext.shareId, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.SCOPE_DENIED })
      return NextResponse.json({
        error: shareMessages?.accessDenied || 'Access denied',
        code: SHARE_ERROR_CODES.SCOPE_DENIED,
      }, { status: 403 })
    }
    const isGuest = !!shareContext?.guest

    const project = await fetchProjectWithVideos(
      resolvedProject?.slug || token,
      isGuest,
      projectMeta.guestLatestOnly || false,
      projectMeta.id
    )

    if (!project) {
      logShareDenial({ shareToken: token, endpoint: requestEndpoint(request), reason: SHARE_ERROR_CODES.LINK_MISSING })
      return NextResponse.json({ error: shareMessages?.accessDenied || 'Access denied', code: SHARE_ERROR_CODES.LINK_MISSING }, { status: 403 })
    }

    const scopedIds = scopeVideoIds(policy, project.videos)
    if (scopedIds) project.videos = project.videos.filter((video: any) => scopedIds.has(video.id))

    const accessCheck = await verifyProjectAccess(request, projectMeta.id, projectMeta.sharePassword, projectMeta.authMode)

    if (!accessCheck.authorized) {
      return NextResponse.json({
        error: shareMessages?.authenticationRequired || 'Authentication required',
        code: accessCheck.shareFailure?.code || SHARE_ERROR_CODES.AUTH_REQUIRED,
        requiresPassword: true,
        // The gate belongs to this share link, not to the project's own default.
        // Using project.authMode here turned a PASSWORD link on a NONE project
        // into a 401 that told the client "NONE", so no password form rendered.
        authMode: projectMeta.authMode || 'PASSWORD',
        guestMode: projectMeta.guestMode || false
      }, { status: 401 })
    }

    const { isAdmin } = accessCheck
    if (projectMeta.guestMode && !isAdmin && !isGuest) {
      return NextResponse.json({
        error: shareMessages?.guestEntryRequired || 'Guest entry required',
        code: SHARE_ERROR_CODES.AUTH_REQUIRED,
        requiresPassword: false,
        authMode: projectMeta.authMode,
        guestMode: true,
      }, { status: 401 })
    }
    const permissions = isGuest && !isAdmin ? ['view'] : linkPermissions(policy)

    // Capability layer: one rule set shared with the studio review page. The link
    // only narrows data/permissions; it never grants internal management.
    const capabilityUser = await getCurrentUserFromRequest(request)
    const capabilityProject = await prisma.project.findUnique({
      where: { id: projectMeta.id },
      select: { teamId: true, createdById: true, hideFeedback: true, clientCanApprove: true },
    })
    const capabilityMembership = capabilityUser && capabilityProject
      ? await prisma.teamMember.findFirst({
          where: { teamId: capabilityProject.teamId, userId: capabilityUser.id, status: 'ACTIVE' },
          select: { role: true },
        })
      : null
    const capabilityViewer: ReviewViewerInput | null = capabilityUser && capabilityProject
      ? {
          hasTeamAccess: accessCheck.isAdmin,
          teamRole: capabilityMembership?.role === 'OWNER' || capabilityMembership?.role === 'ADMIN' || capabilityMembership?.role === 'MEMBER'
            ? capabilityMembership.role
            : null,
          isProjectCreator: capabilityProject.createdById === capabilityUser.id,
        }
      : null
    const teamEntitlements = capabilityProject
      ? await getTeamEntitlements(capabilityProject.teamId)
      : null
    const rawCapabilities = getReviewCapabilities({
      viewer: capabilityViewer,
      project: {
        hideFeedback: Boolean(capabilityProject?.hideFeedback),
        clientCanApprove: !isGuest && Boolean(capabilityProject?.clientCanApprove),
      },
      link: {
        permissions,
        visibleVersionCount: project.videos.length,
        isExternalViewer: Boolean(shareContext),
      },
    })
    const capabilities = {
      ...rawCapabilities,
      canDownloadOriginal: rawCapabilities.canDownloadOriginal && (teamEntitlements?.canDownloadAssets ?? false),
    }

    // Counted only once every gate above has let this visitor through: a request
    // that ends in 401 showed nobody anything, and counting it would halve a
    // link's view budget on guest-mode projects. An already exhausted link is
    // still refused by the activity check at the top of this handler.
    let viewsUsed: number | null = null
    // A visitor who leaves the page open refreshes the video catalog on a timer.
    // That is one continued visit, not another visitor, so it must not eat the
    // link's view budget.
    const isCatalogRefresh = request.headers.get('x-share-refresh') === 'catalog'
    if (shareLink && !isAdmin && !isCatalogRefresh) {
      viewsUsed = await incrementShareLinkView(shareLink.id)
      if (viewsUsed === null) {
        return NextResponse.json({
          error: 'This share link has reached its viewing limit',
          code: SHARE_ERROR_CODES.LINK_INACTIVE,
        }, { status: 410 })
      }
    }

    if (projectMeta.authMode === 'NONE' && !isAdmin) {
      const sessionId = isGuest && shareContext?.sessionId
        ? shareContext.sessionId
        : noneAccessSessionId(projectMeta.id, token, getClientIpAddress(request))
      const redis = getRedis()
      const dedupeKey = `share_access:${sessionId}`
      if (!(await redis.get(dedupeKey))) {
        await trackSharePageAccess({
          projectId: projectMeta.id,
          accessMethod: isGuest ? 'GUEST' : 'NONE',
          sessionId,
          request,
          analyticsConsent: readAnalyticsConsent(request),
          shareLinkId: shareLink?.id ?? null,
        })
        await redis.set(dedupeKey, '1', 'EX', 30 * 60)
      }
    }

    const sourceQualityEnabled = await isSourceQualityPlaybackEnabled()
    const videosSanitizedBase = project.videos.map((video: any) => ({
      id: video.id,
      name: video.name,
      version: video.version,
      versionLabel: video.versionLabel,
      originalFileName: video.originalFileName,
      originalFileSize: video.originalFileSize.toString(),
      duration: video.duration,
      width: video.width,
      height: video.height,
      fps: video.fps,
      codec: video.codec,
      status: video.status,
      hasSourceQuality: Boolean(
        sourceQualityEnabled &&
        (teamEntitlements?.canPlaySourceQuality ?? false) &&
        canPlaySourceQuality(video as any) &&
        (isAdmin || (linkPermissions(policy).includes('download') && video.approved && !isGuest))
      ),
      sourceQualityUnavailableReason: !sourceQualityEnabled || !(teamEntitlements?.canPlaySourceQuality ?? false) || canPlaySourceQuality(video as any) || video.status !== 'READY'
        ? null
        : 'source_quality_unsupported',
      approved: video.approved,
      approvedAt: video.approvedAt,
      reviewStatus: video.reviewStatus,
      // Consumers compare a revision marker, never a private storage path or attachment name.
      thumbnailPath: video.thumbnailPath
        ? crypto.createHash('sha256').update(JSON.stringify([video.id, video.thumbnailPath])).digest('hex')
        : null,
      folderId: video.folderId,
      // Expose playback capabilities without exposing storage paths. This
      // prevents the client from requesting an HLS token for MP4-only videos
      // or using a guaranteed-503 MP4 fallback for MPS HLS-only videos.
      hasHls: Boolean((video as any).hlsPath),
      // Must match the content endpoint: an HLS-only video with no preview is
      // a 415, not a progressive fallback (even when the original exists).
      hasProgressivePlayback: hasProgressivePlayback(video as any),
      previewTiers: previewMenuTiers(video),
      // Expose only the states that can become playable; NONE (legacy uploads)
      // and ERROR stay hidden so the share player does not grow a dead menu.
      local1080Status: teamEntitlements?.canPlay1080p && isLocal1080AllowedForDimensions(video.width, video.height)
          ? (video.preview1080Path || (video.approved && video.cleanPreview1080Path) ? 'READY' : video.local1080Status === 'READY' ? 'ERROR' : video.local1080Status ?? 'NONE')
          : 'NONE',
      createdAt: video.createdAt instanceof Date ? video.createdAt.toISOString() : video.createdAt ?? null,
      updatedAt: video.updatedAt instanceof Date ? video.updatedAt.toISOString() : video.updatedAt ?? null,
      hasAssets: (video._count?.assets ?? 0) > 0,
      // Explicitly omit: projectId, originalStoragePath, preview720Path, preview1080Path,
      // cleanPreview720Path, cleanPreview1080Path, processingError, processingProgress,
      // uploadProgress
      streamUrl720p: '',
      streamUrl1080p: '',
      downloadUrl: null,
      thumbnailUrl: null,
    }))

    const videosByName = Object.groupBy(videosSanitizedBase, (video: any) => video.name) as Record<string, any[]>

    Object.keys(videosByName).forEach(name => {
      videosByName[name].sort((a: any, b: any) => b.version - a.version)
    })

    // Approval is a state badge, not a sort priority. Keep the natural
    // project/video order so an approved video does not jump to the end.
    const sortedVideosByName: Record<string, any[]> = videosByName

    const photosVisible = shareAllowsProjectPhotos(policy) && (!isGuest || project.guestShowPhotos)
    const [smtpConfigured, globalSettings, primaryRecipient, photoAlbumCount, projectTeam] = await Promise.all([
      isSmtpConfigured(),
      prisma.settings.findUnique({
        where: { id: 'default' },
        select: {
          companyName: true,
          defaultPreviewResolution: true,
          maxCommentAttachments: true,
          maxReverseShareFiles: true,
          privacyDisclosureEnabled: true,
          privacyDisclosureText: true,
        },
      }),
      getPrimaryRecipient(project.id),
      photosVisible ? photoScopeWhere(project.id, policy ?? { scopeType: 'PROJECT', scopeId: null }).then(where => prisma.photo.count({
        where: { AND: [where, { uploadCompletedAt: { not: null }, status: { not: 'ROLLED_BACK' } }] },
      })) : Promise.resolve(0),
      capabilityProject
        ? prisma.team.findUnique({
            where: { id: capabilityProject.teamId },
            select: { id: true, name: true, avatarUrl: true },
          })
        : Promise.resolve(null),
    ])

    let allRecipients: Array<{id: string, name: string | null, email: string | null}> = []
    // The visitor page needs the work, not the address book. A share link can be
    // held by someone with no identity at all, so the roster and the client's
    // email go only to someone the server recognizes: a team account, or a
    // recipient who cleared this link's own authentication.
    const visitorIsMember = isAdmin || !!shareContext?.recipientId
    if (!isGuest && visitorIsMember) {
      const recipients = await getProjectRecipients(project.id)
      allRecipients = recipients
        .filter(r => r.id)
        .map(r => ({
          id: r.id!,
          name: r.name,
          email: r.email
        }))
    }

    const sanitizedVideos = isGuest ? videosSanitizedBase.map(video => ({
      id: video.id,
      name: video.name,
      version: video.version,
      versionLabel: video.versionLabel,
      duration: video.duration,
      width: video.width,
      height: video.height,
      fps: video.fps,
      status: video.status,
      streamUrl720p: video.streamUrl720p,
      streamUrl1080p: video.streamUrl1080p,
      downloadUrl: video.downloadUrl,
      thumbnailUrl: video.thumbnailUrl,
      thumbnailPath: video.thumbnailPath,
      folderId: video.folderId,
      local1080Status: video.local1080Status,
      hasSourceQuality: video.hasSourceQuality,
      hasHls: video.hasHls,
      hasProgressivePlayback: video.hasProgressivePlayback,
      previewTiers: video.previewTiers,
      sourceQualityUnavailableReason: video.sourceQualityUnavailableReason,
    })) : videosSanitizedBase

    const sanitizedVideosByName = isGuest ? Object.keys(sortedVideosByName).reduce((acc: any, name: string) => {
      acc[name] = sortedVideosByName[name].map(video => ({
        id: video.id,
        name: video.name,
        version: video.version,
        versionLabel: video.versionLabel,
        duration: video.duration,
        width: video.width,
        height: video.height,
        fps: video.fps,
        status: video.status,
        streamUrl720p: video.streamUrl720p,
        streamUrl1080p: video.streamUrl1080p,
        downloadUrl: video.downloadUrl,
        thumbnailUrl: video.thumbnailUrl,
        thumbnailPath: video.thumbnailPath,
        folderId: video.folderId,
        hasSourceQuality: video.hasSourceQuality,
        sourceQualityUnavailableReason: video.sourceQualityUnavailableReason,
        ...((video as any).local1080Status ? { local1080Status: (video as any).local1080Status } : {}),
        // These records have already been stripped of all storage paths.
        hasHls: video.hasHls,
        hasProgressivePlayback: video.hasProgressivePlayback,
        previewTiers: video.previewTiers,
        createdAt: video.createdAt,
        updatedAt: video.updatedAt,
      }))
      return acc
    }, {}) : sortedVideosByName

    // Extract authenticated recipient ID from share token (for OTP-authenticated users)
    const authenticatedRecipientId = shareContext?.recipientId || null
    const clientFallback = shareMessages?.clientFallback || 'Client'
    const storedClientName = project.companyName || primaryRecipient?.name
    const clientName = storedClientName?.trim().toLowerCase() === 'client'
      ? clientFallback
      : storedClientName || clientFallback

    const projectData = {
      // Guests need the project id only when photo albums are visible to them
      // (the albums API is keyed by project id); otherwise keep it omitted.
      ...(isGuest && photoAlbumCount === 0 ? {} : { id: project.id }),

      title: project.title,
      description: project.description,
      team: projectTeam,

      ...(isGuest ? {} : { status: project.status }),

      guestMode: projectMeta.guestMode,
      isGuest: isGuest,

      ...(isGuest ? {} : {
        clientName,
        companyName: project.companyName || null,
        ...(visitorIsMember ? {
          clientEmail: primaryRecipient?.email || null,
          recipients: allRecipients,
          authenticatedRecipientId,
        } : {}),
      }),

      // Not sensitive; used by share UI to format comment timestamp badges
      timestampDisplay: project.timestampDisplay,

      ...(isGuest ? {} : {
        enableRevisions: project.enableRevisions,
        maxRevisions: project.maxRevisions,
        restrictCommentsToLatestVersion: project.restrictCommentsToLatestVersion,
        hideFeedback: project.hideFeedback,
        previewResolution: project.previewResolution,
        watermarkEnabled: project.watermarkEnabled,
        usePreviewForApprovedPlayback: project.usePreviewForApprovedPlayback,
      }),

      allowAssetDownload: permissions.includes('download') && (teamEntitlements?.canDownloadAssets ?? false),
      allowPhotoDownload: photosVisible && project.allowPhotoDownload && permissions.includes('download') && (teamEntitlements?.canDownloadAssets ?? false),
      reviewOptions: {
        canPlay1080p: teamEntitlements?.canPlay1080p ?? false,
        canPlaySourceQuality: teamEntitlements?.canPlaySourceQuality ?? false,
        canUseInternalComments: capabilities.canSetCommentVisibility && (teamEntitlements?.canUseInternalComments ?? false),
      },
      photoScope: policy?.scopeType,
      hasPhotos: photoAlbumCount > 0,
      allowReverseShare: !!teamEntitlements?.canCollectExternalFiles && shareAllowsUploads(policy, resolvedProject),
      clientCanApprove: !isGuest && project.clientCanApprove,
      showClientTutorial: false,

      videos: sanitizedVideos,
      videosByName: sanitizedVideosByName,

      ...(isGuest ? {} : { smtpConfigured }),

      settings: {
        companyName: globalSettings?.companyName ? displayBrand(globalSettings.companyName) : 'Studio',
        defaultPreviewResolution: globalSettings?.defaultPreviewResolution || '720p',
        maxCommentAttachments: globalSettings?.maxCommentAttachments ?? 10,
        maxReverseShareFiles: globalSettings?.maxReverseShareFiles ?? 10,
        privacyDisclosureEnabled: globalSettings?.privacyDisclosureEnabled ?? false,
        privacyDisclosureText: globalSettings?.privacyDisclosureText || null,
      },
      shareType: shareLink?.type || 'REVIEW',
      sharePermissions: permissions,
      sourceQualityEnabled,
      // The visitor page has to answer "几时到期／还能看几次". 项目自己的地址没有在
      // 设置页里给出这两个栏位，所以那一行始终读回 null。
      shareExpiresAt: policy?.expiresAt ? new Date(policy.expiresAt).toISOString() : null,
      shareViewsRemaining: policy?.maxViews == null ? null : Math.max(0, policy.maxViews - (viewsUsed ?? policy.viewCount)),
    }

    if (shareLink?.type === 'COLLECT') {
      projectData.videos = []
      projectData.videosByName = {}
      projectData.allowAssetDownload = false
      projectData.allowPhotoDownload = false
      projectData.clientCanApprove = false
    }

    const responseBody: any = projectData
    responseBody.viewer = { role: capabilities.role, capabilities }

    // Issue a short-lived viewer token whenever this request has none. Team
    // accounts reach this route with only a session cookie, and verifyProjectAccess
    // reports them as isAdmin, so gating on that left them with no token to mint
    // streams with and the player waiting forever. The link's own permissions
    // still cap what the issued token can do.
    if (!shareContext) {
      // CRITICAL: For NONE authMode the sessionId is deterministic and carries
      // this address, so it matches the one SharePageAccess tracking wrote.
      let sessionId = accessCheck.shareTokenSessionId || `share:${project.id}:${token}`

      if (projectMeta.authMode === 'NONE') {
        const noneSessionId = noneAccessSessionId(projectMeta.id, token, getClientIpAddress(request))
        // A pre-fix renewal may have revoked this deterministic session. Reusing
        // it would hand out a token that every route rejects; fall back to a
        // random viewer session while keeping access tracking on the dedupe id.
        sessionId = await isShareSessionRevoked(noneSessionId)
          ? crypto.randomBytes(16).toString('base64url')
          : noneSessionId
      }

      const shareToken = signShareToken({
        shareId: token,
        projectId: project.id,
        permissions: linkPermissions(policy),
        guest: false,
        sessionId,
        authMode: projectMeta.authMode,
        policyFingerprint: sharePolicyFingerprint(policy, resolvedProject) ?? undefined,
        authFingerprint: shareAuthFingerprint(policy) ?? undefined,
        ttlSeconds: shareTtlSeconds,
      })
      responseBody.shareToken = shareToken
    }

    const response = NextResponse.json(responseBody)
    // A restricted member may be viewing through the public link without
    // project access. Team membership still excludes them from external visits.
    if (!isAdmin && !capabilityMembership && !isCatalogRefresh && request.method === 'GET') {
      void recordExternalPageOpen(project.id, request.headers.get('x-share-page-open'))
    }
    return response
  } catch (error) {
    return NextResponse.json({
      error: (await loadLocaleMessages(await getConfiguredLocale().catch(() => 'en')).catch(() => null))?.share?.unableToProcessRequest || 'Unable to process request'
    }, { status: 500 })
  }
}
