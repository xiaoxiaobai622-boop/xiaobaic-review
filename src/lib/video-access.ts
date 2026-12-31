import crypto from 'crypto'
import { isShareLinkActive, isVideoInShareScope, resolveShareMetadata, sharePolicyFingerprint } from './share-links'
import { NextRequest } from 'next/server'
import { prisma } from './db'
import { logError, logMessage } from './logging'
import { getClientIpAddress, maskEmail } from './utils'
import { maskPhoneDisplay } from './phone-display'
import { getClientSessionTimeoutSeconds } from './settings'
import { getRedis } from './redis'
import { isShareSessionRevoked, isShareLinkRevoked } from './session-invalidation'
import { currentStudioMediaGrant } from './studio-media-grant'

type CachedValue<T> = { value: T; expiresAt: number }
type SecuritySettingsResult = {
  hotlinkProtection: string
  ipRateLimit: number
  sessionRateLimit: number
  shareSessionRateLimit: number
  trackSecurityLogs: boolean
  trackAnalytics: boolean
}

const SECURITY_SETTINGS_CACHE_TTL_MS = 90_000
const securitySettingsCache: CachedValue<SecuritySettingsResult> = {
  value: {
    hotlinkProtection: 'LOG_ONLY',
    ipRateLimit: 1000,
    sessionRateLimit: 600,
    shareSessionRateLimit: 300,
    trackSecurityLogs: true,
    trackAnalytics: true
  },
  expiresAt: 0
}

const MAX_IDLE_TOUCH_DELAY_MS = 10_000
// A minted content token is renewed while it keeps being used, but never past
// this absolute deadline. An origin lease cannot extend a viewer's rights.
export const TOKEN_MAX_LIFETIME_SECONDS = 4 * 60 * 60
// This map can only suppress a redundant EXPIRE. A hit may never
// authorize a request or substitute for a live session and link check.
const nextIdleTouch = new Map<string, number>()
const MAX_IDLE_TOUCH_ENTRIES = 500

function permissionsFingerprint(permissions?: string[]): string {
  return permissions?.length ? permissions.toSorted().join('+') : 'none'
}

type VideoGrantOptions = {
  playbackChain?: string
  studioUserId?: string
  skipCacheCheck?: boolean
  shareId?: string
  policyFingerprint?: string
  permissions?: string[]
  sourceQualityAllowed?: boolean
  assetId?: string
}

export async function getCachedVideoAccessToken(
  videoId: string,
  projectId: string,
  quality: string,
  sessionId: string,
  { permissions, assetId, shareId, policyFingerprint, studioUserId, playbackChain }: VideoGrantOptions = {},
): Promise<string | null> {
  const redis = getRedis()
  const cacheKey = `video_token_cache:${sessionId}:${videoId}:${quality}:${permissionsFingerprint(permissions)}:${assetId ?? 'none'}`
  const cachedToken = await redis.get(cacheKey)

  if (!cachedToken) return null

  const tokenData = await redis.get(`video_access:${cachedToken}`)
  if (!tokenData) return null
  // The lookup slot is shared by NONE viewers. Its contents must never
  // transfer another viewer's continuation proof, in either direction.
  try {
    const live = JSON.parse(tokenData) as VideoAccessToken
    if (!Number.isFinite(live.createdAt) || Date.now() - live.createdAt >= TOKEN_MAX_LIFETIME_SECONDS * 1000 ||
        live.shareId !== shareId || live.studioUserId !== studioUserId || live.policyFingerprint !== policyFingerprint ||
        live.videoId !== videoId || live.projectId !== projectId || live.quality !== quality ||
        live.sessionId !== sessionId || live.assetId !== assetId || live.playbackChain !== playbackChain ||
        permissionsFingerprint(live.permissions) !== permissionsFingerprint(permissions)) return null
    return cachedToken
  } catch { return null }
}

interface VideoAccessToken {
  videoId: string
  projectId: string
  quality: string
  sessionId: string
  ipAddress: string
  createdAt: number
  isAdmin: boolean
  playbackChain?: string
  studioUserId?: string
  // Asset-scoped tokens may read that one asset (inline preview or download);
  // playback tokens must never be able to point at an arbitrary asset id.
  assetId?: string
  // The share link this token was minted through. Revoking that link has to
  // reach the bytes, not only the page, and the project id is too coarse: a
  // project can carry several live links.
  shareId?: string
  policyFingerprint?: string
  // Download is authorized by the link, so the permission must travel with the
  // token that can turn into a download. Playback does not consult this list.
  permissions?: string[]
  // Source-quality bytes are a separate playback capability. Old tokens and
  // preview tokens must not become source-quality streams by changing a URL.
  sourceQualityAllowed?: boolean
}

// Check on every application request, even when a mint lookup is warm.
// Earlier unbound visitor URLs must be minted again with the current policy.
export async function currentMediaGrant(data: {
  projectId: string; sessionId: string; isAdmin: boolean; shareId?: string; policyFingerprint?: string
  studioUserId?: string; quality?: string; videoId?: string
}) {
  if (!data.shareId) {
    const action = !data.quality || data.quality === 'original' ? 'download' : 'view'
    return data.isAdmin === true && currentStudioMediaGrant(data, data.projectId, action)
  }
  if (!data.policyFingerprint) return false
  const [{ project, policy }, revoked, sessionRevoked] = await Promise.all([
    resolveShareMetadata(data.shareId),
    isShareLinkRevoked(data.shareId),
    isShareSessionRevoked(data.sessionId),
  ])
  if (revoked || sessionRevoked || !project || project.id !== data.projectId || !policy ||
      !isShareLinkActive(policy) || sharePolicyFingerprint(policy, project) !== data.policyFingerprint) return false
  if (policy.scopeType === 'PROJECT') return true
  // Moving a video out of a shared folder or renaming a version does not
  // change the link itself. Recheck actual membership on byte and ZIP reads.
  if (!data.videoId) return false
  const video = await prisma.video.findFirst({
    where: { id: data.videoId, projectId: project.id, status: { not: 'ROLLED_BACK' } },
    select: { id: true, name: true, folderId: true },
  })
  return !!video && isVideoInShareScope(policy, project.id, video)
}

/**
 * Generate a time-limited video access token with session binding
 * Tokens are cached per session to prevent token proliferation
 */
export async function generateVideoAccessToken(
  videoId: string,
  projectId: string,
  quality: string,
  request: NextRequest,
  sessionId: string,
  options?: VideoGrantOptions,
): Promise<string> {
  const redis = getRedis()

  if (!options?.skipCacheCheck) {
    const cachedToken = await getCachedVideoAccessToken(videoId, projectId, quality, sessionId, options)
    if (cachedToken) {
      return cachedToken
    }
  }

  const token = crypto.randomBytes(16).toString('base64url')
  const ipAddress = getClientIpAddress(request)

  const tokenData: VideoAccessToken = {
    videoId,
    projectId,
    quality,
    sessionId,
    ipAddress,
    createdAt: Date.now(),
    isAdmin: !options?.shareId && !!options?.studioUserId,
    studioUserId: options?.studioUserId,
    policyFingerprint: options?.policyFingerprint,
    assetId: options?.assetId,
    shareId: options?.shareId,
    playbackChain: options?.playbackChain,
    permissions: options?.permissions,
    sourceQualityAllowed: options?.sourceQualityAllowed === true,
  }

  const ttlSeconds = await getClientSessionTimeoutSeconds()

  await redis.setex(
    `video_access:${token}`,
    ttlSeconds,
    JSON.stringify(tokenData)
  )

  await redis.setex(
    `video_token_cache:${sessionId}:${videoId}:${quality}:${permissionsFingerprint(options?.permissions)}:${options?.assetId ?? 'none'}`,
    ttlSeconds,
    token
  )

  return token
}

/**
 * Verify video access token and validate session binding
 */
export async function verifyVideoAccessToken(
  token: string,
  request: NextRequest,
  sessionId: string,
  rawTokenData?: string | null,
  refreshOnEveryRead = false,
  touch = true,
): Promise<VideoAccessToken | null> {
  const redis = getRedis()
  const now = Date.now()

  const key = `video_access:${token}`
  // The content endpoint already fetched this value to obtain the bound
  // session id. Reuse it when supplied, while keeping the Redis lookup for
  // callers that do not have a prefetched value.
  const data = rawTokenData === undefined ? await redis.get(key) : rawTokenData

  if (!data) {
    return null
  }

  let tokenData: VideoAccessToken
  try {
    tokenData = JSON.parse(data)

    if (!tokenData.videoId || !tokenData.projectId || !tokenData.sessionId) {
      logMessage(`[SECURITY] Invalid token data structure (tokenPrefix=${token.substring(0, 10)})`)
      return null
    }
  } catch (error) {
    logError(`[SECURITY] Failed to parse video access token data (tokenPrefix=${token.substring(0, 10)})`, error)
    return null
  }

  if (!Number.isFinite(tokenData.createdAt) ||
      now - tokenData.createdAt >= TOKEN_MAX_LIFETIME_SECONDS * 1000) return null

  if (tokenData.sessionId !== sessionId) {
    await logSecurityEvent({
      type: 'TOKEN_SESSION_MISMATCH',
      severity: 'WARNING',
      projectId: tokenData.projectId,
      videoId: tokenData.videoId,
      sessionId,
      ipAddress: getClientIpAddress(request),
      details: { expectedSession: tokenData.sessionId }
    })

    return null
  }

  if (!await currentMediaGrant(tokenData)) return null

  // A revoked studio session can retain its media token, and an account
  // sign-out can leave the link itself active. Always check both above.
  // Only coalesce idle writes on the legacy path. A controlled player
  // receives an exact lease receipt after its explicit renewal.
  if (touch && (refreshOnEveryRead || now >= (nextIdleTouch.get(token) ?? 0))) {
    const seconds = await renewVideoAccessToken(token, tokenData)
    if (!seconds) return null
    if (!refreshOnEveryRead) {
      if (nextIdleTouch.size >= MAX_IDLE_TOUCH_ENTRIES) nextIdleTouch.clear()
      nextIdleTouch.set(token, now + Math.min(MAX_IDLE_TOUCH_DELAY_MS, seconds * 500))
    }
  }

  return tokenData
}

/**
 * Renew a content token that is still in active use. Without this the 15 minute
 * session TTL kills a URL the player legitimately holds, and /api/content starts
 * answering 403 for a viewer who is simply still watching.
 */
async function renewVideoAccessToken(
  token: string,
  tokenData: VideoAccessToken
): Promise<number> {
  const redis = getRedis()
  const secondsUsed = Math.floor((Date.now() - tokenData.createdAt) / 1000)
  const remaining = TOKEN_MAX_LIFETIME_SECONDS - secondsUsed
  if (remaining <= 0) return 0
  const lifetime = Math.min(await getClientSessionTimeoutSeconds(), remaining)
  // Only touch the actual token, never the lookup slot (which may already
  // name a replacement token). EXPIRE cannot recreate a removed key.
  return await redis.expire('video_access:' + token, lifetime) === 1 ? lifetime : 0
}

// Label-wise comparison, so `vidx.cn.evil.com` is no longer treated as our own
// host the way a plain substring test would.
function isSameOrSubdomain(host: string, domain: string): boolean {
  if (!host || !domain) return false
  return host === domain || host.endsWith('.' + domain)
}

// HOTLINK_ALLOWED_REFERER_HOSTS=servicewechat.com,m.baidu.com
let allowedRefererHostsCache: string[] | null = null
function getAllowedRefererHosts(): string[] {
  if (allowedRefererHostsCache === null) {
    allowedRefererHostsCache = (process.env.HOTLINK_ALLOWED_REFERER_HOSTS || '')
      .split(/[,\s]+/)
      .map(entry => entry.trim().toLowerCase())
      .filter(Boolean)
  }
  return allowedRefererHostsCache
}

/**
 * Detect potential hotlinking attempts using referer analysis and session validation
 *
 * A Referer is client-controlled, so this is deliberately not an access control:
 * the signed content token in front of it is. What it does decide is which
 * *ordinary* referrers our own players use, so BLOCK_STRICT can be turned on
 * without locking out real viewers.
 */
export async function detectHotlinking(
  request: NextRequest,
  sessionId: string,
  videoId: string,
  projectId: string
): Promise<{ isHotlinking: boolean; reason?: string; severity?: string }> {
  const redis = getRedis()
  
  const referer = request.headers.get('referer') || request.headers.get('origin')
  const host = request.headers.get('host')

  if (referer && host) {
    try {
      const refererUrl = new URL(referer)
      const refererHost = refererUrl.hostname.toLowerCase()
      const requestHost = host.toLowerCase().split(':')[0]

      if (!isSameOrSubdomain(refererHost, requestHost) && !isSameOrSubdomain(requestHost, refererHost)) {
        const blockedDomains = await getBlockedDomains()
        if (blockedDomains.some(domain => refererHost.includes(domain))) {
          return {
            isHotlinking: true,
            reason: `Blocked domain: ${refererHost}`,
            severity: 'CRITICAL'
          }
        }

        if (getAllowedRefererHosts().some(allowed => isSameOrSubdomain(refererHost, allowed))) {
          return { isHotlinking: false }
        }

        await logSecurityEvent({
          type: 'HOTLINK_DETECTED',
          severity: 'WARNING',
          projectId,
          videoId,
          sessionId,
          ipAddress: getClientIpAddress(request),
          referer,
          details: { refererHost }
        })

        return {
          isHotlinking: true,
          reason: `External referer: ${refererHost}`,
          severity: 'WARNING'
        }
      }
    } catch (error) {}
  }

  // Expiring the cumulative INCR on every request turns 5 minutes into
  // the lifetime of a stream. Keep exactly the most recent 3001 timestamps.
  // Use Redis time and one atomic operation across processes. A new key
  // avoids mixing sorted sets and legacy integers during a rolling upgrade.
  const freqKey = `video_freq_window:${sessionId}:${videoId}`
  const count = Number(await redis.eval(`
    local t = redis.call('TIME')
    local now = t[1] * 1000000 + t[2]
    redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - 300000000)
    redis.call('ZADD', KEYS[1], now, ARGV[1])
    redis.call('ZREMRANGEBYRANK', KEYS[1], 0, -3002)
    redis.call('EXPIRE', KEYS[1], 301)
    return redis.call('ZCARD', KEYS[1])
  `, 1, freqKey, crypto.randomBytes(12).toString('hex')))

  if (count > 3000) {
    const blocked = freqKey + ':blocked'
    const overflow = await redis.incr(blocked)
    if (overflow === 1) await redis.expire(blocked, 300)
    if (overflow % 500 === 0) {
      await logSecurityEvent({
        type: 'SUSPICIOUS_ACTIVITY',
        severity: 'WARNING',
        projectId,
        videoId,
        sessionId,
        ipAddress: getClientIpAddress(request),
        details: { requestCount: count, window: '5min' }
      })
    }

    return {
      isHotlinking: true,
      reason: `High frequency: ${count} requests in 5 min`,
      severity: 'WARNING'
    }
  }

  const ipAddress = getClientIpAddress(request)

  const blockedIPs = await getBlockedIPs()
  if (blockedIPs.includes(ipAddress)) {
    await logSecurityEvent({
      type: 'BLOCKED_IP_ATTEMPT',
      severity: 'CRITICAL',
      projectId,
      videoId,
      sessionId,
      ipAddress,
      details: { reason: 'IP in blocklist' }
    })

    return {
      isHotlinking: true,
      reason: `Blocked IP: ${ipAddress}`,
      severity: 'CRITICAL'
    }
  }

  return { isHotlinking: false }
}

export async function trackVideoAccess(params: {
  videoId: string
  projectId: string
  sessionId: string
  tokenId?: string
  request: NextRequest
  quality: string
  bandwidth?: number
  eventType: 'PAGE_VISIT' | 'DOWNLOAD_COMPLETE'
  assetId?: string // Single asset download
  assetIds?: string[] // Multiple assets downloaded as ZIP
  isAdmin?: boolean
}) {
  const { videoId, projectId, eventType, assetId, assetIds, isAdmin } = params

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
      videoId,
      projectId,
      eventType,
      assetId,
      assetIds: assetIds ? JSON.stringify(assetIds) : undefined,
    }
  })
}

// Login accepts email, username or phone in the same field. Treat digit-heavy
// identifiers as phone numbers even when callers use an email field.
export function maskSecurityIdentifier(value: string) {
  if (/^\d{3}\*+\d{4}$/.test(value)) return value
  const digits = value.replace(/\D/g, '')
  if (digits.length >= 8) return maskPhoneDisplay(digits) ?? '****'
  return value.includes('@') ? maskEmail(value) : '****'
}

function maskSecurityDetails(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskSecurityDetails)
  if (!value || typeof value !== 'object') {
    return typeof value === 'string' && value.includes('@') ? maskSecurityIdentifier(value) : value
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    if (/password|secret|credential|authorization|token|code|cookie|signature/i.test(key)) return [key, '[redacted]']
    if (typeof item === 'string' && /^(email|phone|phoneNumber|mobile|identifier|username)$/i.test(key)) {
      return [key, maskSecurityIdentifier(item)]
    }
    return [key, maskSecurityDetails(item)]
  }))
}

export async function logSecurityEvent(params: {
  type: string
  severity: string
  projectId?: string
  userId?: string
  videoId?: string
  sessionId?: string
  ipAddress?: string
  referer?: string
  details?: any
  wasBlocked?: boolean
}) {
  try {
    const settings = await getSecuritySettings()

    if (!settings.trackSecurityLogs) {
      return
    }

    // Most call sites name the actor only inside `details`, so the column is filled from
    // either place instead of rewriting all of them.
    const actorId = params.userId
      || (params.details && typeof params.details.userId === 'string' ? params.details.userId : undefined)

    const details = maskSecurityDetails(params.details) as import('@prisma/client').Prisma.InputJsonValue | undefined
    await prisma.securityEvent.create({
      data: {
        type: params.type,
        severity: params.severity,
        projectId: params.projectId,
        userId: actorId,
        videoId: params.videoId,
        sessionId: params.sessionId,
        ipAddress: params.ipAddress,
        referer: params.referer,
        details,
        wasBlocked: params.wasBlocked || false,
      }
    })

    const redis = getRedis()
    await redis.lpush('security:events:recent', JSON.stringify({
      ...params,
      details,
      timestamp: new Date().toISOString()
    }))
    await redis.ltrim('security:events:recent', 0, 999)
  } catch {
    logError('[SECURITY_EVENT] Failed to log')
  }
}

export async function getSecuritySettings() {
  const now = Date.now()

  if (securitySettingsCache.expiresAt > now) {
    return securitySettingsCache.value
  }

  const redis = getRedis()
  const REDIS_KEY = 'app:security_settings'
  const cached = await redis.get(REDIS_KEY)

  if (cached) {
    const parsed = JSON.parse(cached)
    securitySettingsCache.value = parsed
    securitySettingsCache.expiresAt = now + SECURITY_SETTINGS_CACHE_TTL_MS
    return parsed
  }

  const settings = await prisma.securitySettings.findUnique({
    where: { id: 'default' },
    select: {
      hotlinkProtection: true,
      ipRateLimit: true,
      sessionRateLimit: true,
      shareSessionRateLimit: true,
      trackSecurityLogs: true,
      trackAnalytics: true
    }
  })

  const value: SecuritySettingsResult = {
    hotlinkProtection: settings?.hotlinkProtection || 'LOG_ONLY',
    ipRateLimit: settings?.ipRateLimit || 1000,
    sessionRateLimit: settings?.sessionRateLimit || 600,
    shareSessionRateLimit: settings?.shareSessionRateLimit || 300,
    trackSecurityLogs: settings?.trackSecurityLogs ?? true,
    trackAnalytics: settings?.trackAnalytics ?? true
  }

  securitySettingsCache.value = value
  securitySettingsCache.expiresAt = now + SECURITY_SETTINGS_CACHE_TTL_MS

  await redis.setex(REDIS_KEY, 300, JSON.stringify(value))

  return value
}

export async function invalidateSecuritySettingsCache(): Promise<void> {
  securitySettingsCache.expiresAt = 0

  const redis = getRedis()
  await redis.del('app:security_settings')
}

const BLOCKLIST_CACHE_TTL = 300 // 5 minutes
const BLOCKLIST_CACHE_KEY_IPS = 'security:blocklist:ips'
const BLOCKLIST_CACHE_KEY_DOMAINS = 'security:blocklist:domains'

/**
 * Get blocked IPs with Redis caching
 */
async function getBlockedIPs(): Promise<string[]> {
  const redis = getRedis()

  const cached = await redis.get(BLOCKLIST_CACHE_KEY_IPS)
  if (cached) {
    try {
      return JSON.parse(cached)
    } catch (error) {
      logError('[BLOCKLIST] Failed to parse cached IPs:', error)
    }
  }

  const blockedIPs = await prisma.blockedIP.findMany({
    select: { ipAddress: true }
  })

  const ipList = blockedIPs.map(entry => entry.ipAddress)

  await redis.setex(BLOCKLIST_CACHE_KEY_IPS, BLOCKLIST_CACHE_TTL, JSON.stringify(ipList))

  return ipList
}

/**
 * Get blocked domains with Redis caching
 */
async function getBlockedDomains(): Promise<string[]> {
  const redis = getRedis()

  const cached = await redis.get(BLOCKLIST_CACHE_KEY_DOMAINS)
  if (cached) {
    try {
      return JSON.parse(cached)
    } catch (error) {
      logError('[BLOCKLIST] Failed to parse cached domains:', error)
    }
  }

  const blockedDomains = await prisma.blockedDomain.findMany({
    select: { domain: true }
  })

  const domainList = blockedDomains.map(entry => entry.domain)

  await redis.setex(BLOCKLIST_CACHE_KEY_DOMAINS, BLOCKLIST_CACHE_TTL, JSON.stringify(domainList))

  return domainList
}

/**
 * Invalidate blocklist caches
 * Call this after adding/removing blocked IPs or domains
 */
export async function invalidateBlocklistCache(): Promise<void> {
  const redis = getRedis()
  await redis.del(BLOCKLIST_CACHE_KEY_IPS, BLOCKLIST_CACHE_KEY_DOMAINS)
}
