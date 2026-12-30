import type { ProjectRole } from '@prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import jwt from 'jsonwebtoken'
import crypto from 'crypto'
import { prisma } from './db'
import { verifyPassword } from './encryption'
import { revokeToken, isTokenRevoked, isUserTokensRevoked } from './token-revocation'
import {
  isAdminSessionRevoked,
  registerAdminSession,
  recordAdminSessionActivity,
  revokeAdminSession,
  touchAdminSession,
} from './studio-session-registry'
import {
  isPlatformSessionRevoked,
  registerPlatformSession,
  revokePlatformSession,
  touchPlatformSession,
} from './platform-session-registry'
import { getRedis } from './redis'
import { isShareSessionRevoked, isShareLinkRevoked } from './session-invalidation'
import { logError, logWarn } from './logging'
import { getRequestedTeamId } from './team-access'
import { getAdminSessionTimeoutSeconds } from './settings'
import { WECHAT_SESSION_COOKIE, verifyWechatSession } from './wechat-auth'
import { IMPOSSIBLE_PHONE_HASH, hashPhone } from './phone-field'
import { resolveShareMetadata, sharePolicyFingerprint } from './share-links'
import { SHARE_ERROR_CODES, type ShareErrorCode } from './share-error-codes'

export interface AuthUser {
  id: string
  email: string
  phone?: string | null
  name: string | null
  avatarUrl?: string | null
  onboardingCompleted?: boolean
  role: string
  isPlatformAdmin?: boolean
  projectAccessScope?: string
  defaultProjectRole?: ProjectRole
  sessionId?: string
  authorizedTeamId?: string
  teamRole?: 'OWNER' | 'ADMIN' | 'MEMBER'
}

interface AdminAccessPayload extends jwt.JwtPayload {
  type: 'admin_access'
  userId: string
  email: string
  role: string
  sessionId: string
}

interface AdminRefreshPayload extends jwt.JwtPayload {
  type: 'admin_refresh'
  userId: string
  email: string
  role: string
  sessionId: string
  rotationId: string
}

interface PlatformAccessPayload extends jwt.JwtPayload {
  type: 'platform_access'
  userId: string
  email: string
  role: string
  sessionId: string
}

interface PlatformRefreshPayload extends jwt.JwtPayload {
  type: 'platform_refresh'
  userId: string
  email: string
  role: string
  sessionId: string
  rotationId: string
}

export interface SharePayload extends jwt.JwtPayload {
  type: 'share'
  // Random to each initial bearer, even on NONE links whose accounting
  // session can be shared by independent browsers behind the same address.
  playbackChain?: string
  shareId: string
  projectId: string
  permissions: string[]
  sessionId: string
  guest: boolean
  recipientId?: string
  authMode?: string
  adminOverride?: boolean
  policyFingerprint?: string
  authFingerprint?: string
}

export interface ShareTokenFailure {
  code: ShareErrorCode
  message: string
}

export type ShareTokenResult =
  | { payload: SharePayload; failure: null }
  | { payload: null; failure: ShareTokenFailure }

export interface ShareAuthState {
  presented: boolean
  payload: SharePayload | null
  failure: ShareTokenFailure | null
}

function safeParseInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback
  const parsed = parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

const ADMIN_ACCESS_SECRET = process.env.JWT_SECRET
const ADMIN_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET
const SHARE_TOKEN_SECRET = process.env.SHARE_TOKEN_SECRET
const PLATFORM_ACCESS_SECRET = process.env.PLATFORM_JWT_SECRET || process.env.JWT_SECRET
const PLATFORM_REFRESH_SECRET = process.env.PLATFORM_REFRESH_SECRET || process.env.JWT_REFRESH_SECRET

const ACCESS_TOKEN_DURATION = safeParseInt(process.env.ADMIN_ACCESS_TTL_SECONDS, 60 * 60) // 1 hour
const REFRESH_TOKEN_DURATION = safeParseInt(process.env.ADMIN_REFRESH_TTL_SECONDS, 30 * 24 * 60 * 60) // 30 days
const SHARE_TOKEN_DURATION = safeParseInt(process.env.SHARE_TOKEN_TTL_SECONDS, 45 * 60) // 45 minutes
const PLATFORM_ACCESS_TOKEN_DURATION = safeParseInt(process.env.PLATFORM_ACCESS_TTL_SECONDS, 2 * 60 * 60)
const PLATFORM_REFRESH_TOKEN_DURATION = safeParseInt(process.env.PLATFORM_REFRESH_TTL_SECONDS, 12 * 60 * 60)
const DUMMY_BCRYPT_HASH = '$2a$14$aoLibk0GEJrzo6fSqPoQIONMGynUKWEoQhkCrFcEapn6I.WzXXdki'

/**
 * The single shape the auth layer accepts for a signed-in user. Every account
 * read must select exactly these fields: `isPlatformAdmin` gates the platform
 * routes and `projectAccessScope` gates project filtering, so a read that drops
 * either one silently downgrades or upgrades the caller.
 */
const AUTH_USER_SELECT = {
  id: true,
  email: true,
  phone: true,
  name: true,
  avatarUrl: true,
  onboardingCompleted: true,
  role: true,
  isPlatformAdmin: true,
  projectAccessScope: true,
} as const

if (process.env.SKIP_ENV_VALIDATION !== '1') {
  const missing: string[] = []
  if (!ADMIN_ACCESS_SECRET) missing.push('JWT_SECRET')
  if (!ADMIN_REFRESH_SECRET) missing.push('JWT_REFRESH_SECRET')
  if (!SHARE_TOKEN_SECRET) missing.push('SHARE_TOKEN_SECRET')
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}. Generate with: openssl rand -base64 32`)
  }
}

function signAdminAccess(user: AuthUser, sessionId: string, ttlSeconds?: number): string {
  if (!ADMIN_ACCESS_SECRET) throw new Error('JWT_SECRET missing')
  const payload: AdminAccessPayload = {
    userId: user.id,
    email: user.email,
    role: user.role,
    sessionId,
    type: 'admin_access',
  }
  return jwt.sign(payload, ADMIN_ACCESS_SECRET, { expiresIn: ttlSeconds || ACCESS_TOKEN_DURATION, algorithm: 'HS256' })
}

function signAdminRefresh(user: AuthUser, sessionId: string, rotationId: string): string {
  if (!ADMIN_REFRESH_SECRET) throw new Error('JWT_REFRESH_SECRET missing')
  const payload: AdminRefreshPayload = {
    userId: user.id,
    email: user.email,
    role: user.role,
    sessionId,
    rotationId,
    type: 'admin_refresh',
  }
  return jwt.sign(payload, ADMIN_REFRESH_SECRET, { expiresIn: REFRESH_TOKEN_DURATION, algorithm: 'HS256' })
}

export function signShareToken(params: {
  playbackChain?: string
  shareId: string
  projectId: string
  permissions: string[]
  guest: boolean
  sessionId?: string
  recipientId?: string
  authMode?: string
  adminOverride?: boolean
  policyFingerprint?: string
  authFingerprint?: string
  ttlSeconds?: number
}): string {
  if (!SHARE_TOKEN_SECRET) throw new Error('SHARE_TOKEN_SECRET missing')
  const sessionId = params.sessionId || crypto.randomBytes(16).toString('base64url')
  const payload: SharePayload = {
    type: 'share',
    playbackChain: params.playbackChain ?? crypto.randomBytes(24).toString('base64url'),
    shareId: params.shareId,
    projectId: params.projectId,
    permissions: params.permissions,
    guest: params.guest,
    sessionId,
    recipientId: params.recipientId,
    authMode: params.authMode,
    adminOverride: params.adminOverride,
    policyFingerprint: params.policyFingerprint,
    authFingerprint: params.authFingerprint,
  }
  return jwt.sign(payload, SHARE_TOKEN_SECRET, {
    expiresIn: params.ttlSeconds || SHARE_TOKEN_DURATION,
    algorithm: 'HS256',
  })
}

export async function verifyAdminAccessToken(token: string): Promise<AdminAccessPayload | null> {
  try {
    if (!ADMIN_ACCESS_SECRET) return null
    const decoded = jwt.verify(token, ADMIN_ACCESS_SECRET, { algorithms: ['HS256'] }) as AdminAccessPayload
    if (decoded.type !== 'admin_access') return null
    if (await isTokenRevoked(token)) return null
    if (await isUserTokensRevoked(decoded.userId, decoded.iat)) return null
    if (await isAdminSessionRevoked(decoded.sessionId)) return null
    // Idle is checked here as well, not only when tokens rotate: an access token lives an
    // hour, so a session that went quiet would otherwise keep serving requests for that
    // hour after the configured timeout had passed.
    if (await recordAdminSessionActivity(decoded.sessionId, decoded.userId, await getAdminSessionTimeoutSeconds()) === 'idle') {
      await revokeAdminSession(decoded.sessionId)
      return null
    }
    return decoded
  } catch {
    return null
  }
}

function shareFailure(code: ShareErrorCode, message: string): ShareTokenResult {
  return { payload: null, failure: { code, message } }
}

/**
 * The detailed form every share endpoint needs: an expired bearer is a 401
 * token problem, never a 403 permission problem, and a policy edit retires
 * bearers minted before it.
 */
export async function verifyShareTokenResult(token: string): Promise<ShareTokenResult> {
  let decoded: SharePayload
  try {
    if (!SHARE_TOKEN_SECRET) return shareFailure(SHARE_ERROR_CODES.TOKEN_INVALID, 'Share session is invalid')
    decoded = jwt.verify(token, SHARE_TOKEN_SECRET, { algorithms: ['HS256'] }) as SharePayload
  } catch (error) {
    if ((error as { name?: string })?.name === 'TokenExpiredError') {
      return shareFailure(SHARE_ERROR_CODES.TOKEN_EXPIRED, 'Share session has expired')
    }
    return shareFailure(SHARE_ERROR_CODES.TOKEN_INVALID, 'Share session is invalid')
  }

  if (decoded.type !== 'share') {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_INVALID, 'Share session is invalid')
  }
  if (await isTokenRevoked(token)) {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_REVOKED, 'Share session has been revoked')
  }

  // Check if session is revoked (auth mode changes, etc.)
  if (decoded.sessionId && await isShareSessionRevoked(decoded.sessionId)) {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_REVOKED, 'Share session has been revoked')
  }

  // A revoked or deleted link drops its viewer bearer even while the JWT
  // itself is still inside its TTL.
  if (decoded.shareId && await isShareLinkRevoked(decoded.shareId)) {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_REVOKED, 'Share link has been revoked')
  }

  if (decoded.policyFingerprint && decoded.shareId) {
    const resolved = await resolveShareMetadata(decoded.shareId)
    if (!resolved.policy) {
      return shareFailure(SHARE_ERROR_CODES.LINK_MISSING, 'Share link no longer exists')
    }
    if (sharePolicyFingerprint(resolved.policy, resolved.project) !== decoded.policyFingerprint) {
      return shareFailure(SHARE_ERROR_CODES.POLICY_CHANGED, 'Share permissions have changed')
    }
  }

  return { payload: decoded, failure: null }
}

export async function verifyShareToken(token: string): Promise<SharePayload | null> {
  return (await verifyShareTokenResult(token)).payload
}

/**
 * Renewal deliberately ignores the bearer's clock and its policy fingerprint:
 * the whole point is to trade a dead bearer for one minted under the current
 * policy. Revocation and auth changes are still terminal.
 */
export async function verifyShareTokenForRenewal(token: string): Promise<ShareTokenResult> {
  let decoded: SharePayload
  try {
    if (!SHARE_TOKEN_SECRET) return shareFailure(SHARE_ERROR_CODES.TOKEN_INVALID, 'Share session is invalid')
    decoded = jwt.verify(token, SHARE_TOKEN_SECRET, { algorithms: ['HS256'], ignoreExpiration: true }) as SharePayload
  } catch {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_INVALID, 'Share session is invalid')
  }

  if (decoded.type !== 'share') {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_INVALID, 'Share session is invalid')
  }
  if (await isTokenRevoked(token)) {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_REVOKED, 'Share session has been revoked')
  }
  if (decoded.sessionId && await isShareSessionRevoked(decoded.sessionId)) {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_REVOKED, 'Share session has been revoked')
  }
  if (decoded.shareId && await isShareLinkRevoked(decoded.shareId)) {
    return shareFailure(SHARE_ERROR_CODES.TOKEN_REVOKED, 'Share link has been revoked')
  }

  return { payload: decoded, failure: null }
}

/** Decode only to route a renewal or to label a log line; never an auth decision. */
export function peekShareToken(token: string): SharePayload | null {
  try {
    const decoded = jwt.decode(token) as SharePayload | null
    return decoded?.type === 'share' ? decoded : null
  } catch {
    return null
  }
}

export function getPresentedShareTokenId(request: NextRequest): string | null {
  const raw = parseBearerToken(request, 'x-share-token') || parseBearerToken(request)
  return raw ? peekShareToken(raw)?.shareId ?? null : null
}

/**
 * A share bearer may travel in its own header (dual-auth routes) or as the
 * Authorization bearer (visitor-only routes). An account token in Authorization
 * is not a broken share token and must not be reported as one.
 */
export async function getShareAuth(request: NextRequest): Promise<ShareAuthState> {
  const explicit = parseBearerToken(request, 'x-share-token')
  let token = explicit

  if (!token) {
    const bearer = parseBearerToken(request)
    if (bearer && peekShareToken(bearer)) token = bearer
  }

  if (!token) return { presented: false, payload: null, failure: null }

  const result = await verifyShareTokenResult(token)
  return { presented: true, payload: result.payload, failure: result.failure }
}

export function parseBearerToken(request: NextRequest, headerName: string = 'authorization'): string | null {
  const header = request.headers.get(headerName)
  if (!header) return null
  const [scheme, value] = header.split(' ')
  if (!value || scheme.toLowerCase() !== 'bearer') return null
  return value.trim()
}

export async function issueAdminTokens(user: AuthUser, fingerprintHash?: string) {
  const sessionId = crypto.randomUUID()
  const rotationId = crypto.randomUUID()
  const accessToken = signAdminAccess(user, sessionId, ACCESS_TOKEN_DURATION)
  const refreshToken = signAdminRefresh(user, sessionId, rotationId)

  await registerAdminSession(user.id, sessionId, fingerprintHash)

  if (fingerprintHash) {
    await storeTokenFingerprint(user.id, refreshToken, fingerprintHash)
  }

  return {
    accessToken,
    refreshToken,
    accessExpiresAt: Date.now() + ACCESS_TOKEN_DURATION * 1000,
    refreshExpiresAt: Date.now() + REFRESH_TOKEN_DURATION * 1000,
    sessionId,
  }
}

export async function refreshAdminTokens(params: {
  refreshToken: string
  fingerprintHash?: string
}) {
  const { refreshToken, fingerprintHash } = params

  // Verify signature first (without revocation check) so we can detect token reuse.
  // Replaying a previously-rotated refresh token is the canonical signal of theft —
  // it means an attacker captured the token before rotation and is now racing the legit user.
  let payload: AdminRefreshPayload
  try {
    if (!ADMIN_REFRESH_SECRET) return null
    const decoded = jwt.verify(refreshToken, ADMIN_REFRESH_SECRET, { algorithms: ['HS256'] }) as AdminRefreshPayload
    if (decoded.type !== 'admin_refresh') return null
    payload = decoded
  } catch {
    return null
  }

  // A rotated token being presented again indicates reuse. Revoke only this
  // device session so another signed-in computer is not logged out as collateral.
  if (await isTokenRevoked(refreshToken)) {
    await revokeAdminSession(payload.sessionId)
    return null
  }

  // User-level revocation (e.g. password reset, family already killed).
  if (await isUserTokensRevoked(payload.userId, payload.iat)) return null
  if (await isAdminSessionRevoked(payload.sessionId)) return null

  // The configured admin session timeout was only ever handed to the browser, so a
  // refresh token stayed usable for its full 30 days however long the account had been
  // silent. Idle is now decided here, on the server, before any token is re-issued.
  const idleSeconds = await getAdminSessionTimeoutSeconds()
  if (await recordAdminSessionActivity(payload.sessionId, payload.userId, idleSeconds) === 'idle') {
    await revokeAdminSession(payload.sessionId)
    return null
  }

  if (fingerprintHash) {
    const storedFingerprint = await getTokenFingerprint(payload.userId, refreshToken)
    if (storedFingerprint && storedFingerprint !== fingerprintHash) {
      await revokeToken(refreshToken, remainingTtl(refreshToken, ADMIN_REFRESH_SECRET))
      await revokeAdminSession(payload.sessionId)
      return null
    }
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, email: true, name: true, avatarUrl: true, onboardingCompleted: true, role: true },
  })
  if (!user) {
    await revokeToken(refreshToken, remainingTtl(refreshToken, ADMIN_REFRESH_SECRET))
    return null
  }

  const rotationId = crypto.randomUUID()
  const accessToken = signAdminAccess(user, payload.sessionId, ACCESS_TOKEN_DURATION)
  const newRefreshToken = signAdminRefresh(user, payload.sessionId, rotationId)

  // Revoke old refresh token on rotation
  await revokeToken(refreshToken, remainingTtl(refreshToken, ADMIN_REFRESH_SECRET))
  if (fingerprintHash) {
    await storeTokenFingerprint(user.id, newRefreshToken, fingerprintHash)
  }
  await touchAdminSession(payload.sessionId)

  return {
    accessToken,
    refreshToken: newRefreshToken,
    accessExpiresAt: Date.now() + ACCESS_TOKEN_DURATION * 1000,
    refreshExpiresAt: Date.now() + REFRESH_TOKEN_DURATION * 1000,
    sessionId: payload.sessionId,
  }
}

function signPlatformAccess(user: AuthUser, sessionId: string, ttlSeconds?: number) {
  if (!PLATFORM_ACCESS_SECRET) throw new Error('PLATFORM_JWT_SECRET missing')
  const payload: PlatformAccessPayload = {
    type: 'platform_access',
    userId: user.id,
    email: user.email,
    role: user.role,
    sessionId,
  }
  return jwt.sign(payload, PLATFORM_ACCESS_SECRET, {
    expiresIn: ttlSeconds || PLATFORM_ACCESS_TOKEN_DURATION,
    algorithm: 'HS256',
  })
}

function signPlatformRefresh(user: AuthUser, sessionId: string, rotationId: string) {
  if (!PLATFORM_REFRESH_SECRET) throw new Error('PLATFORM_REFRESH_SECRET missing')
  const payload: PlatformRefreshPayload = {
    type: 'platform_refresh',
    userId: user.id,
    email: user.email,
    role: user.role,
    sessionId,
    rotationId,
  }
  return jwt.sign(payload, PLATFORM_REFRESH_SECRET, {
    expiresIn: PLATFORM_REFRESH_TOKEN_DURATION,
    algorithm: 'HS256',
  })
}

export async function verifyPlatformAccessToken(token: string): Promise<PlatformAccessPayload | null> {
  try {
    if (!PLATFORM_ACCESS_SECRET) return null
    const decoded = jwt.verify(token, PLATFORM_ACCESS_SECRET, { algorithms: ['HS256'] }) as PlatformAccessPayload
    if (decoded.type !== 'platform_access') return null
    if (await isTokenRevoked(token)) return null
    if (await isUserTokensRevoked(decoded.userId, decoded.iat)) return null
    if (await isPlatformSessionRevoked(decoded.sessionId)) return null
    return decoded
  } catch {
    return null
  }
}

export async function issuePlatformTokens(user: AuthUser, fingerprintHash?: string) {
  const sessionId = crypto.randomUUID()
  const rotationId = crypto.randomUUID()
  const accessToken = signPlatformAccess(user, sessionId)
  const refreshToken = signPlatformRefresh(user, sessionId, rotationId)

  await registerPlatformSession(user.id, sessionId, fingerprintHash)

  return {
    accessToken,
    refreshToken,
    accessExpiresAt: Date.now() + PLATFORM_ACCESS_TOKEN_DURATION * 1000,
    refreshExpiresAt: Date.now() + PLATFORM_REFRESH_TOKEN_DURATION * 1000,
    sessionId,
  }
}

export async function refreshPlatformTokens(params: {
  refreshToken: string
  fingerprintHash?: string
}) {
  const { refreshToken, fingerprintHash } = params
  let payload: PlatformRefreshPayload
  try {
    if (!PLATFORM_REFRESH_SECRET) return null
    const decoded = jwt.verify(refreshToken, PLATFORM_REFRESH_SECRET, { algorithms: ['HS256'] }) as PlatformRefreshPayload
    if (decoded.type !== 'platform_refresh') return null
    payload = decoded
  } catch {
    return null
  }

  if (await isTokenRevoked(refreshToken)) {
    await revokePlatformSession(payload.sessionId)
    return null
  }
  if (await isUserTokensRevoked(payload.userId, payload.iat)) return null
  if (await isPlatformSessionRevoked(payload.sessionId)) return null

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { id: true, email: true, name: true, avatarUrl: true, onboardingCompleted: true, role: true, isPlatformAdmin: true },
  })
  if (!user?.isPlatformAdmin) {
    await revokePlatformSession(payload.sessionId)
    return null
  }

  const rotationId = crypto.randomUUID()
  const accessToken = signPlatformAccess(user, payload.sessionId)
  const newRefreshToken = signPlatformRefresh(user, payload.sessionId, rotationId)

  await revokeToken(refreshToken, remainingTtl(refreshToken, PLATFORM_REFRESH_SECRET))
  await touchPlatformSession(payload.sessionId)

  return {
    accessToken,
    refreshToken: newRefreshToken,
    accessExpiresAt: Date.now() + PLATFORM_ACCESS_TOKEN_DURATION * 1000,
    refreshExpiresAt: Date.now() + PLATFORM_REFRESH_TOKEN_DURATION * 1000,
    sessionId: payload.sessionId,
  }
}

export async function getPlatformUserFromRequest(request: NextRequest): Promise<AuthUser | null> {
  const bearer = parseBearerToken(request)
  if (!bearer) return null
  const payload = await verifyPlatformAccessToken(bearer)
  if (!payload) return null

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: AUTH_USER_SELECT,
  })
  return user?.isPlatformAdmin ? { ...user, sessionId: payload.sessionId } : null
}

export async function requirePlatformAuth(request: NextRequest): Promise<AuthUser | Response> {
  const user = await getPlatformUserFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return user
}

export async function revokePresentedTokens(tokens: { accessToken?: string | null; refreshToken?: string | null }) {
  const { accessToken, refreshToken } = tokens

  if (accessToken) {
    await revokeToken(accessToken, remainingTtl(accessToken, ADMIN_ACCESS_SECRET))
  }
  if (refreshToken) {
    await revokeToken(refreshToken, remainingTtl(refreshToken, ADMIN_REFRESH_SECRET))
  }

  const sessionIds = new Set<string>()
  if (accessToken && ADMIN_ACCESS_SECRET) {
    try {
      const payload = jwt.verify(accessToken, ADMIN_ACCESS_SECRET, { algorithms: ['HS256'], ignoreExpiration: true }) as AdminAccessPayload
      if (payload.type === 'admin_access' && payload.sessionId) sessionIds.add(payload.sessionId)
    } catch { /* ignore invalid tokens */ }
  }
  if (refreshToken && ADMIN_REFRESH_SECRET) {
    try {
      const payload = jwt.verify(refreshToken, ADMIN_REFRESH_SECRET, { algorithms: ['HS256'], ignoreExpiration: true }) as AdminRefreshPayload
      if (payload.type === 'admin_refresh' && payload.sessionId) sessionIds.add(payload.sessionId)
    } catch { /* ignore invalid tokens */ }
  }
  await Promise.all(Array.from(sessionIds).map((sessionId) => revokeAdminSession(sessionId)))
}

export async function verifyCredentials(usernameOrEmail: string, password: string): Promise<AuthUser | null> {
  try {
    const user = await prisma.user.findFirst({
      where: {
        OR: [
          { email: usernameOrEmail },
          { username: usernameOrEmail },
          { phone: usernameOrEmail },
          { phoneHash: hashPhone(usernameOrEmail) ?? IMPOSSIBLE_PHONE_HASH },
        ],
      },
      select: {
        id: true,
        email: true,
        phone: true,
        name: true,
        avatarUrl: true,
        onboardingCompleted: true,
        role: true,
        isPlatformAdmin: true,
        projectAccessScope: true,
        password: true,
        passwordSetAt: true,
      },
    })

    if (!user) {
      await verifyPassword(password, DUMMY_BCRYPT_HASH)
      return null
    }

    // Accounts whose hash is a random placeholder (WeChat / SMS auto-registration)
    // have no password to verify against; burn the same dummy cost so the response
    // time does not reveal which accounts exist.
    if (!user.passwordSetAt) {
      await verifyPassword(password, DUMMY_BCRYPT_HASH)
      return null
    }

    const isValid = await verifyPassword(password, user.password)
    if (!isValid) {
      return null
    }

    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      name: user.name,
      avatarUrl: user.avatarUrl,
      onboardingCompleted: user.onboardingCompleted,
      role: user.role,
      isPlatformAdmin: user.isPlatformAdmin,
      projectAccessScope: user.projectAccessScope,
    }
  } catch (error) {
    logError('Error verifying credentials:', error)
    return null
  }
}

export async function getCurrentUserFromRequest(request: NextRequest): Promise<AuthUser | null> {
  const bearer = parseBearerToken(request)
  if (bearer) {
    const payload = await verifyAdminAccessToken(bearer)
    if (payload) {
      const user = await prisma.user.findUnique({
        where: { id: payload.userId },
        select: AUTH_USER_SELECT,
      })
      return user ? { ...user, sessionId: payload.sessionId } : null
    }
  }

  // WeChat QR login also establishes a signed browser session. Treat a linked
  // identity as the same account session so share-page actions such as upload
  // do not appear logged in in the UI while failing JWT-only API checks.
  const wechatToken = request.cookies.get(WECHAT_SESSION_COOKIE)?.value
  const wechatSession = wechatToken ? verifyWechatSession(wechatToken) : null
  if (!wechatSession) return null

  const identity = await prisma.wechatIdentity.findUnique({
    where: { id: wechatSession.identityId },
    select: { userId: true },
  })
  if (!identity?.userId) return null

  return prisma.user.findUnique({
    where: { id: identity.userId },
    select: AUTH_USER_SELECT,
  })
}

/**
 * Resolves whichever browser session a request carries — studio or platform
 * console. Both families are signed with different secrets and carry different
 * `type` claims, so a request can only ever present one of them.
 */
export async function getConsoleUserFromRequest(request: NextRequest): Promise<AuthUser | null> {
  // Platform token first. The WeChat session cookie can belong to a linked
  // non-platform account, and letting it win made /api/settings answer 403 in
  // the platform console even when the request carried a valid platform token.
  return (await getPlatformUserFromRequest(request)) ?? (await getCurrentUserFromRequest(request))
}

export async function hasWebsiteLoginSession(request: NextRequest): Promise<boolean> {
  if (await getCurrentUserFromRequest(request)) return true

  const wechatToken = request.cookies.get(WECHAT_SESSION_COOKIE)?.value
  const wechatSession = wechatToken ? verifyWechatSession(wechatToken) : null
  if (!wechatSession) return false

  const identity = await prisma.wechatIdentity.findUnique({
    where: { id: wechatSession.identityId },
    select: { id: true },
  })
  return Boolean(identity)
}

export async function requireApiAdmin(request: NextRequest): Promise<AuthUser | Response> {
  const user = await getCurrentUserFromRequest(request)
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const requestedTeamId = getRequestedTeamId(request)
  const membership = requestedTeamId
    ? await prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: requestedTeamId, userId: user.id } },
        select: { teamId: true, role: true, status: true, projectAccessScope: true, defaultProjectRole: true, team: { select: { status: true } } },
      })
    : await prisma.teamMember.findFirst({
        where: {
          userId: user.id,
          status: 'ACTIVE',
          team: { status: 'ACTIVE' },
        },
        orderBy: { createdAt: 'asc' },
        select: { teamId: true, role: true, status: true, projectAccessScope: true, defaultProjectRole: true, team: { select: { status: true } } },
      })
  if (
    !membership ||
    membership.status !== 'ACTIVE' ||
    (membership.team && membership.team.status !== 'ACTIVE') ||
    !['OWNER', 'ADMIN'].includes(membership.role)
  ) {
    return NextResponse.json({ error: 'Administrator permission required' }, { status: 403 })
  }
  if (!user.phone) {
    return NextResponse.json({ error: '进入团队后台前请先绑定手机号', code: 'PHONE_REQUIRED' }, { status: 403 })
  }
  return {
    ...user,
    authorizedTeamId: membership.teamId,
    teamRole: membership.role,
    projectAccessScope: membership.projectAccessScope,
    defaultProjectRole: membership.defaultProjectRole,
  }
}

export async function requirePlatformAdmin(request: NextRequest): Promise<AuthUser | Response> {
  // These routes are platform-admin only but sit outside /api/platform/, so the
  // browser reaches them with whichever session it happens to hold. Accepting
  // either token family is safe only because the flag below — not the audience —
  // is what decides.
  const user = await getConsoleUserFromRequest(request)
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Platform administration is an explicit per-account flag, not a team role.
  // Team owners and team admins can carry role='ADMIN', so role alone must
  // never open these routes.
  if (!user.isPlatformAdmin) {
    return NextResponse.json({ error: 'Platform administrator permission required' }, { status: 403 })
  }

  return user
}

export async function requireApiUser(request: NextRequest): Promise<AuthUser | Response> {
  const user = await getCurrentUserFromRequest(request)
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const requestedTeamId = getRequestedTeamId(request)
  const firstMembership = requestedTeamId
    ? await prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: requestedTeamId, userId: user.id } },
        select: { id: true, teamId: true, role: true, status: true, projectAccessScope: true, defaultProjectRole: true, team: { select: { status: true } } },
      })
    : await prisma.teamMember.findFirst({
        where: {
          userId: user.id,
          status: 'ACTIVE',
          team: { status: 'ACTIVE' },
        },
        select: { id: true, teamId: true, role: true, status: true, projectAccessScope: true, defaultProjectRole: true, team: { select: { status: true } } },
      })
  if (
    !firstMembership ||
    firstMembership.status !== 'ACTIVE' ||
    (firstMembership.team && firstMembership.team.status !== 'ACTIVE')
  ) {
    return NextResponse.json({ error: 'You do not belong to a team' }, { status: 403 })
  }
  if (!user.phone) {
    return NextResponse.json({ error: '进入团队前请先绑定手机号', code: 'PHONE_REQUIRED' }, { status: 403 })
  }
  return {
    ...user,
    authorizedTeamId: firstMembership.teamId,
    teamRole: firstMembership.role,
    projectAccessScope: firstMembership.projectAccessScope,
    defaultProjectRole: firstMembership.defaultProjectRole,
  }
}

export async function getShareContext(request: NextRequest): Promise<SharePayload | null> {
  // Requests that need both account authentication and share access send the
  // account token in Authorization and the project token separately.
  return (await getShareAuth(request)).payload
}

/**
 * Get complete authentication context for a request
 *
 * Preferred method for dual-auth routes (admin + share token support).
 * Returns all auth information in a single call, preventing redundant lookups.
 *
 * @param request - NextRequest object
 * @returns Object containing user, isAdmin flag, and share context
 */
export async function getAuthContext(request: NextRequest): Promise<{
  user: AuthUser | null
  isAdmin: boolean
  shareContext: SharePayload | null
  shareFailure: ShareTokenFailure | null
  shareTokenPresented: boolean
}> {
  const user = await getCurrentUserFromRequest(request)
  const shareAuth = await getShareAuth(request)
  const isAdmin = user?.role === 'ADMIN'

  return {
    user,
    isAdmin,
    shareContext: shareAuth.payload,
    shareFailure: shareAuth.failure,
    shareTokenPresented: shareAuth.presented,
  }
}

function remainingTtl(token: string, secret: string | undefined | null): number {
  const fallbackTtl = 60 // Ensure a valid TTL even if token parsing fails

  if (!secret) {
    logWarn('[AUTH] Missing JWT secret while computing remaining TTL')
    return fallbackTtl
  }

  const decoded = jwt.decode(token) as jwt.JwtPayload | null
  if (!decoded?.exp) {
    logWarn('[AUTH] Token missing exp claim while computing remaining TTL')
    return fallbackTtl
  }

  const now = Math.floor(Date.now() / 1000)
  const ttl = decoded.exp - now
  if (ttl <= 0) {
    return 0
  }

  return ttl
}

async function storeTokenFingerprint(userId: string, refreshToken: string, fingerprintHash: string): Promise<void> {
  try {
    const redis = getRedis()
    const key = `token_fingerprint:${userId}:${hashToken(refreshToken)}`
    await redis.setex(key, REFRESH_TOKEN_DURATION, fingerprintHash)
  } catch (error) {
    logError('[AUTH] Failed to store token fingerprint:', error)
  }
}

async function getTokenFingerprint(userId: string, refreshToken: string): Promise<string | null> {
  try {
    const redis = getRedis()
    const key = `token_fingerprint:${userId}:${hashToken(refreshToken)}`
    const fingerprint = await redis.get(key)
    return fingerprint
  } catch (error) {
    logError('[AUTH] Failed to get token fingerprint:', error)
    return null
  }
}

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('base64url')
}
