import { getTeamEntitlements } from './team-entitlements'
import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma, INCLUDE_DELETED } from '@/lib/db'
import { latestReadyPhotoIds, photoForbidden, photoProjectAccess } from '@/lib/photo-policy'
import { requireProjectAction } from '@/lib/project-authorization'
import { checkTeamStorageQuota } from '@/lib/platform-access'
import { isInvalidFileType, sanitizeDisplayFilename, validatePhotoFile } from '@/lib/file-validation'
import { generatePhotoAccessToken } from '@/lib/photo-access'
import { teamProjectStorageKey } from '@/lib/storage-keys'
import { lockPhotoProject } from '@/lib/photo-mutations'

const uploadSchema = z.object({
  fileName: z.string().min(1).max(255),
  fileSize: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  mimeType: z.string().max(255).optional(),
  albumId: z.string().min(1).nullable().optional(),
  targetName: z.string().trim().min(1).max(255).optional(),
})

export async function listPhotos(request: NextRequest, projectId: string, albumId: string) {
  const auth = await photoProjectAccess(request, projectId)
  if (auth instanceof Response) return auth
  const { access, scope } = auth
  if (albumId !== 'all' && scope.scopeType !== 'PROJECT' && !(scope.scopeType === 'PHOTO_ALBUM' && albumId === scope.scopeId)) {
    return photoForbidden()
  }
  const photos = await prisma.photo.findMany({
    where: { AND: [auth.where, ...(albumId === 'all' ? [] : [{ albumId: albumId === 'root' ? null : albumId }])] },
    orderBy: [{ name: 'asc' }, { version: 'desc' }],
    select: {
      id: true, albumId: true, name: true, fileName: true, originalFileName: true, fileSize: true, fileType: true,
      width: true, height: true, thumbnailPath: true, previewPath: true, version: true, versionLabel: true,
      status: true, uploadProgress: true, processingError: true, uploadedByName: true, approved: true,
      approvedAt: true, reviewStatus: true, createdAt: true, updatedAt: true, uploadCompletedAt: true,
      _count: { select: {
        comments: { where: access.isAdmin ? {} : { visibility: 'PUBLIC' } },
        assets: { where: { uploadCompletedAt: { not: null }, commentId: null, uploadedBySessionId: null } },
      } },
    },
  })
  const latest = auth.project.restrictCommentsToLatestVersion ? new Set(await latestReadyPhotoIds(projectId, auth.where)) : null
  const entitlements = await getTeamEntitlements(auth.project.teamId)
  const contentToken = await generatePhotoAccessToken(auth, request)
  return NextResponse.json({
    contentToken,
    scope,
    canUseInternalComments: access.isAdmin && entitlements.canUseInternalComments,
    canDownload: entitlements.canDownloadAssets && !access.isGuest && auth.project.allowPhotoDownload && (access.isAdmin || access.permissions?.includes('download')),
    canComment: !access.isGuest && (access.isAdmin || (!auth.project.hideFeedback && access.permissions?.includes('comment'))),
    canApprove: !access.isGuest && (access.isAdmin || (auth.project.clientCanApprove && access.permissions?.includes('approve'))),
    canAttach: !access.isGuest && (access.isAdmin || (auth.project.allowClientAssetUpload && !auth.project.hideFeedback && access.permissions?.includes('attach') && access.permissions.includes('comment'))),
    restrictCommentsToLatestVersion: auth.project.restrictCommentsToLatestVersion,
    groupCount: new Set(photos.filter(photo => photo.status !== 'ROLLED_BACK').map(photo => photo.name)).size,
    photos: photos.map(({ thumbnailPath, previewPath, fileSize, _count, ...photo }) => ({
      ...photo,
      fileName: photo.originalFileName || photo.fileName,
      uploadedByName: access.isAdmin ? photo.uploadedByName : null,
      processingError: access.isAdmin ? photo.processingError : null,
      fileSize: fileSize.toString(),
      isLatestReadyVersion: !latest || latest.has(photo.id),
      hasThumbnail: !!thumbnailPath,
      hasPreview: !!previewPath,
      isInvalid: isInvalidFileType(photo.fileType),
      commentCount: !access.isAdmin && auth.project.hideFeedback ? 0 : _count.comments,
      assetCount: _count.assets,
    })),
  })
}

export async function createPhoto(request: NextRequest, projectId: string, fixedAlbumId?: string) {
  const access = await requireProjectAction(request, projectId, 'edit')
  if (access instanceof Response) return access
  const parsed = uploadSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid upload metadata' }, { status: 400 })
  const { fileName, fileSize, mimeType, targetName } = parsed.data
  const albumId = fixedAlbumId ?? parsed.data.albumId ?? null
  const type = mimeType || 'application/octet-stream'
  const validation = validatePhotoFile(fileName, type)
  if (!validation.valid) return NextResponse.json({ error: validation.error }, { status: 400 })
  const { teamId } = access.project
  const [project, settings, teamSettings] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId }, select: { status: true } }),
    prisma.settings.findUnique({ where: { id: 'default' }, select: { maxUploadSizeGB: true } }),
    prisma.teamSettings.findUnique({ where: { teamId }, select: { maxUploadSizeGB: true } }),
  ])
  if (project?.status === 'APPROVED') return NextResponse.json({ error: 'Project is approved' }, { status: 409 })
  if (fileSize > Math.min(settings?.maxUploadSizeGB ?? 1, teamSettings?.maxUploadSizeGB ?? Infinity) * 1024 ** 3) return NextResponse.json({ error: 'File exceeds upload limit' }, { status: 413 })
  if (!(await checkTeamStorageQuota(teamId, fileSize)).allowed) return NextResponse.json({ error: 'Storage quota exceeded' }, { status: 403 })
  const originalFileName = sanitizeDisplayFilename(fileName)
  const baseName = originalFileName.replace(/\.[^.]+$/, '') || originalFileName
  const sanitizedFileName = validation.sanitizedFilename || 'photo'
  return prisma.$transaction(async tx => {
    await lockPhotoProject(tx, projectId)
    const settings = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { status: true, enableRevisions: true, maxRevisions: true } })
    if (settings.status === 'APPROVED') return NextResponse.json({ error: 'Project is approved' }, { status: 409 })
    if (albumId && !await tx.photoAlbum.findFirst({ where: { id: albumId, projectId } })) return photoForbidden()
    let name = targetName ?? baseName
    const active = await tx.photo.findMany({
      where: { name, projectId, status: { not: 'ROLLED_BACK' } },
      select: { albumId: true },
      orderBy: { version: 'desc' },
    })
    if (targetName && active.length === 0) return NextResponse.json({ error: 'Version group not found' }, { status: 404 })
    let version = 1
    if (active.length && settings.enableRevisions) {
      if (settings.maxRevisions > 0 && active.length >= settings.maxRevisions) {
        return NextResponse.json({ error: 'Revision limit reached' }, { status: 409 })
      }
      const newest = await tx.photo.findFirst({ where: { projectId, name, deletedAt: INCLUDE_DELETED }, orderBy: { version: 'desc' } })
      version = (newest?.version ?? 0) + 1
    } else {
      if (targetName) return NextResponse.json({ error: 'Revisions are disabled' }, { status: 409 })
      for (let suffix = 2; await tx.photo.count({ where: { projectId, name, deletedAt: INCLUDE_DELETED } }); suffix++) name = `${baseName} (${suffix})`
    }
    const destination = version > 1 ? active[0].albumId : albumId
    const photo = await tx.photo.create({
      data: {
        projectId, albumId: destination, name, version, versionLabel: `v${version}`,
        fileName: sanitizedFileName, originalFileName, fileSize: BigInt(fileSize), fileType: type,
        storagePath: teamProjectStorageKey(teamId, projectId, 'photos', destination ?? '_root', `${randomUUID()}-${sanitizedFileName}`),
        uploadedBy: access.user.id, uploadedByName: access.user.name || access.user.email,
      },
    })
    return NextResponse.json({ photoId: photo.id }, { status: 201 })
  })
}
