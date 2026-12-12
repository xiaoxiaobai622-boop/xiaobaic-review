import type { Prisma } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { getShareContext } from './auth'
import { INCLUDE_DELETED, prisma } from './db'
import { verifyProjectAccess } from './project-access'
import { isShareLinkActive, resolveShareMetadata, shareAllowsProjectPhotos } from './share-links'

export type PhotoScope = { scopeType: string; scopeId: string | null }

export function photoForbidden() {
  return NextResponse.json({ error: 'Access denied' }, { status: 403 })
}

export async function photoScopeWhere(projectId: string, scope: PhotoScope): Promise<Prisma.PhotoWhereInput> {
  const live: Prisma.PhotoWhereInput = {
    projectId,
    deletedAt: null,
    OR: [{ albumId: null }, { album: { deletedAt: null, projectId } }],
  }
  if (scope.scopeType === 'PROJECT') return live
  if (scope.scopeType === 'PHOTO_ALBUM' && scope.scopeId) return { ...live, albumId: scope.scopeId }
  if (scope.scopeType === 'PHOTO_VERSION' && scope.scopeId) return { ...live, id: scope.scopeId }
  if (scope.scopeType === 'PHOTO' && scope.scopeId) {
    // The representative can be a rolled-back or individually deleted version.
    // Keep the group address valid while any live versions remain.
    const target = await prisma.photo.findFirst({
      where: { id: scope.scopeId, projectId, deletedAt: INCLUDE_DELETED },
      select: { name: true },
    })
    if (target) return { ...live, name: target.name }
  }
  return { ...live, id: { in: [] } }
}

/** The guest restriction is relative to the full version group, then intersected with the share. */
export async function latestReadyPhotoIds(projectId: string, scope?: Prisma.PhotoWhereInput) {
  const names = scope ? (await prisma.photo.findMany({
    where: scope, distinct: ['name'], select: { name: true },
  })).map(photo => photo.name) : null
  if (names?.length === 0) return []
  const latest = await prisma.photo.findMany({
    where: {
      projectId, status: 'READY', uploadCompletedAt: { not: null },
      OR: [{ albumId: null }, { album: { deletedAt: null, projectId } }],
      ...(names ? { name: { in: names } } : {}),
    },
    distinct: ['name'],
    orderBy: [{ name: 'asc' }, { version: 'desc' }],
    select: { id: true },
  })
  return latest.map(photo => photo.id)
}

export async function photoProjectAccess(request: NextRequest, projectId: string, permission = 'view') {
  const project = await prisma.project.findUnique({ where: { id: projectId } })
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 })
  let access = await verifyProjectAccess(request, projectId, project.sharePassword, project.authMode, {
    requiredPermission: permission,
    allowGuest: permission === 'view' && project.guestShowPhotos,
  })
  if (!access.authorized) return access.errorResponse?.status === 401 ? access.errorResponse : photoForbidden()
  const explicitShare = request.headers.has('x-share-token')
  const context = access.isAdmin && !explicitShare ? null : await getShareContext(request)
  if ((!access.isAdmin || explicitShare) && !context) return photoForbidden()
  const resolved = context ? await resolveShareMetadata(context.shareId) : null
  const policy = resolved?.policy
  if (context) {
    if (!policy || !isShareLinkActive(policy) || context.projectId !== projectId || resolved?.project?.id !== projectId ||
      !shareAllowsProjectPhotos(policy) || !context.permissions.includes(permission) ||
      (context.guest && (permission !== 'view' || !project.guestShowPhotos))) return photoForbidden()
    access = { ...access, isAdmin: false, isGuest: context.guest, permissions: context.permissions, shareTokenSessionId: context.sessionId }
  }
  const scope = { scopeType: policy?.scopeType ?? 'PROJECT', scopeId: policy?.scopeId ?? null }
  const where = await photoScopeWhere(projectId, scope)
  const visible: Prisma.PhotoWhereInput = access.isAdmin ? where : {
    AND: [where, { uploadCompletedAt: { not: null }, status: { notIn: ['ROLLED_BACK', 'UPLOADING'] } }],
  }
  const guestLatestOnly = Boolean(access.isGuest && project.guestLatestOnly)
  if (guestLatestOnly) {
    const ids = await latestReadyPhotoIds(projectId, where)
    visible.AND = [where, { id: { in: ids } }]
  }
  return { project, access, context, scope, where: visible, guestLatestOnly }
}

export async function photoAccess(request: NextRequest, photoId: string, permission = 'view') {
  const photo = await prisma.photo.findUnique({ where: { id: photoId } })
  if (!photo) return photoForbidden()
  const auth = await photoProjectAccess(request, photo.projectId, permission)
  if (auth instanceof Response) return auth
  const allowed = await prisma.photo.count({ where: { AND: [auth.where, { id: photoId }] } })
  return allowed ? { ...auth, photo } : photoForbidden()
}
