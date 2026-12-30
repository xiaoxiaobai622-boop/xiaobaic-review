import crypto from 'crypto'
import { NextRequest } from 'next/server'
import { prisma } from './db'
import { getClientIpAddress } from './utils'
import { getClientSessionTimeoutSeconds } from './settings'
import { getRedis } from './redis'
import { getSecuritySettings } from './video-access'
import { logError } from './logging'
import { isShareLinkActive, resolveShareMetadata, sharePolicyFingerprint } from './share-links'
import { isShareSessionRevoked, isShareLinkRevoked } from './session-invalidation'
import { currentStudioMediaGrant } from './studio-media-grant'
import { latestReadyPhotoIds, photoScopeWhere, type PhotoScope, type photoProjectAccess } from './photo-policy'
import type { Prisma } from '@prisma/client'
import { LIVE_PROJECT } from './project-recycle-policy'

export interface PhotoAccessToken extends PhotoScope {
  projectId: string
  studioUserId?: string
  sessionId: string
  ipAddress: string
  isAdmin: boolean
  isGuest: boolean
  guestLatestOnly: boolean
  permissions: string[]
  shareId?: string
  policyFingerprint?: string | null
}

type PhotoAuthorization = Exclude<Awaited<ReturnType<typeof photoProjectAccess>>, Response>

export async function generatePhotoAccessToken(auth: PhotoAuthorization, request: NextRequest) {
  const redis = getRedis()
  const metadata = auth.context ? await resolveShareMetadata(auth.context.shareId) : null
  const data: PhotoAccessToken = {
    ...auth.scope,
    projectId: auth.project.id,
    sessionId: auth.access.shareTokenSessionId ?? auth.project.id,
    ipAddress: getClientIpAddress(request),
    isAdmin: auth.access.isAdmin,
    studioUserId: auth.access.isAdmin ? auth.access.studioUserId : undefined,
    isGuest: Boolean(auth.access.isGuest),
    guestLatestOnly: auth.guestLatestOnly,
    permissions: auth.access.permissions ?? [],
    shareId: auth.context?.shareId,
    policyFingerprint: sharePolicyFingerprint(metadata?.policy ?? null, metadata?.project ?? null),
  }
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(data)).digest('base64url')
  const cacheKey = `photo_token_cache:${fingerprint}`
  const cached = await redis.get(cacheKey)
  if (cached && await redis.exists(`photo_access:${cached}`)) return cached

  const token = crypto.randomBytes(24).toString('base64url')
  const ttl = await getClientSessionTimeoutSeconds()
  await redis.multi().setex(`photo_access:${token}`, ttl, JSON.stringify(data)).setex(cacheKey, ttl, token).exec()
  return token
}

export async function photoTokenWhere(data: PhotoAccessToken, action: 'view' | 'download' = 'view'): Promise<Prisma.PhotoWhereInput | null> {
  if (data.shareId) {
    if (await isShareSessionRevoked(data.sessionId) || await isShareLinkRevoked(data.shareId)) return null
    const { project, policy } = await resolveShareMetadata(data.shareId)
    if (project?.id !== data.projectId || !policy || !isShareLinkActive(policy) ||
      sharePolicyFingerprint(policy, project) !== data.policyFingerprint ||
      (data.isGuest && !project.guestShowPhotos)) return null
  } else if (!data.isAdmin || !await currentStudioMediaGrant(data, data.projectId, action)) {
    return null
  }

  const scope = { AND: [await photoScopeWhere(data.projectId, data), { project: LIVE_PROJECT }] }
  if (data.guestLatestOnly) {
    const ids = await latestReadyPhotoIds(data.projectId, scope)
    return { AND: [scope, { id: { in: ids } }] }
  }
  return { AND: [scope, { uploadCompletedAt: { not: null } }, ...(data.isAdmin ? [] : [{ status: { not: 'ROLLED_BACK' as const } }])] }
}

export async function verifyPhotoAccessToken(token: string, request: NextRequest) {
  const raw = await getRedis().get(`photo_access:${token}`)
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as PhotoAccessToken
    return data.ipAddress === getClientIpAddress(request) ? data : null
  } catch (error) {
    logError('[PHOTO CONTENT] Invalid content token payload', error)
    return null
  }
}

/**
 * Record a photo download event (mirrors trackVideoAccess: respects the
 * analytics toggle and skips admin activity).
 */
export async function trackPhotoDownload(params: {
  projectId: string
  albumId?: string // undefined for whole-project zips
  photoIds: string[]
  isAdmin?: boolean
}) {
  const { projectId, albumId, photoIds, isAdmin } = params

  const settings = await getSecuritySettings()
  if (!settings.trackAnalytics) {
    return
  }

  // Avoid inflating metrics with admin activity
  if (isAdmin) {
    return
  }

  await prisma.videoAnalytics.create({
    data: {
      projectId,
      eventType: 'DOWNLOAD_COMPLETE',
      albumId,
      photoIds: JSON.stringify(photoIds),
    },
  })
}
