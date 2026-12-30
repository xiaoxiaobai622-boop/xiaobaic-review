import { normalizePlaybackQuality } from '@/lib/playback-quality'
import { prisma } from './db'
import { getRedis } from './redis'
import { logError, logMessage } from '@/lib/logging'
import { isTeamFeatureEnabled } from '@/lib/platform-access'
import { getTeamEntitlements } from '@/lib/team-entitlements'

// Simple in-memory cache for frequently read settings to avoid repeated DB hits
const SETTINGS_CACHE_TTL_MS = 60_000
type CachedValue<T> = { value: T; expiresAt: number }
const cachedRateLimits: CachedValue<{
  ipRateLimit: number
  sessionRateLimit: number
  shareSessionRateLimit?: number
  shareTokenTtlSeconds?: number
}> = { value: { ipRateLimit: 1000, sessionRateLimit: 600 }, expiresAt: 0 }
const cachedSessionTimeout: CachedValue<number> = { value: 15 * 60, expiresAt: 0 }
const cachedAdminSessionTimeout: CachedValue<number> = { value: 15 * 60, expiresAt: 0 }
const cachedSmtpConfigured: CachedValue<boolean> = { value: false, expiresAt: 0 }
const cachedSourceQualityEnabled: CachedValue<boolean> = { value: false, expiresAt: 0 }

export function invalidateSourceQualitySettingsCache(): void {
  cachedSourceQualityEnabled.expiresAt = 0
}

function getHttpsEnvironmentOverride(): boolean | null {
  const envValue = process.env.HTTPS_ENABLED
  if (envValue === undefined) return null
  return envValue === 'true' || envValue === '1'
}

/** Shared conversion for the two session timeouts, which differ only in their fallback. */
function sessionTimeoutSeconds(value: number, unit: string, fallbackSeconds: number): number {
  switch (unit) {
    case 'MINUTES': return value * 60
    case 'HOURS': return value * 60 * 60
    case 'DAYS': return value * 24 * 60 * 60
    case 'WEEKS': return value * 7 * 24 * 60 * 60
    default: return fallbackSeconds
  }
}

export async function invalidateSecuritySettingsCache(): Promise<void> {
  cachedRateLimits.expiresAt = 0
  cachedSessionTimeout.expiresAt = 0
  cachedAdminSessionTimeout.expiresAt = 0

  const redis = getRedis()
  await redis.del('app:security_settings')
}

/**
 * Check if SMTP is configured
 */
export async function isSmtpConfigured(): Promise<boolean> {
  const now = Date.now()
  if (cachedSmtpConfigured.expiresAt > now) {
    return cachedSmtpConfigured.value
  }

  try {
    const settings = await prisma.settings.findUnique({
      where: { id: 'default' },
      select: {
        smtpServer: true,
        smtpPort: true,
        smtpUsername: true,
        smtpPassword: true,
      },
    })

    const configured = !!(settings?.smtpServer && settings?.smtpPort && settings?.smtpUsername && settings?.smtpPassword)
    cachedSmtpConfigured.value = configured
    cachedSmtpConfigured.expiresAt = now + SETTINGS_CACHE_TTL_MS

    return configured
  } catch (error) {
    logError('Error checking SMTP configuration:', error)
    return cachedSmtpConfigured.value
  }
}

/**
 * Whether background worker transcoding should generate a high-bitrate
 * source-quality MP4 proxy. Kept strictly opt-in via Settings so proxy transcode
 * quota is only spent when explicitly enabled.
 */
export async function isSourceQualityProxyGenerationEnabled(): Promise<boolean> {
  try {
    const settings = await prisma.settings.findUnique({
      where: { id: 'default' },
      select: { enableSourceQualityPlayback: true },
    })
    return settings?.enableSourceQualityPlayback ?? false
  } catch (error) {
    logError('Error checking source-quality proxy generation setting:', error)
    return false
  }
}

/**
 * Global ops switch for source-quality playback ("原片"). Defaults to enabled
 * for inline original playback unless a platform admin explicitly toggled it off.
 */
export async function isSourceQualityPlaybackEnabled({ fresh = false }: { fresh?: boolean } = {}): Promise<boolean> {
  const now = Date.now()
  if (!fresh && cachedSourceQualityEnabled.expiresAt > now) {
    return cachedSourceQualityEnabled.value
  }

  try {
    const settings = await prisma.settings.findUnique({
      where: { id: 'default' },
      select: { enableSourceQualityPlayback: true },
    })
    if (settings?.enableSourceQualityPlayback === true) {
      cachedSourceQualityEnabled.value = true
      cachedSourceQualityEnabled.expiresAt = now + SETTINGS_CACHE_TTL_MS
      return true
    }

    const recentPlatformActions = await prisma.securityEvent.findMany({
      where: { type: 'PLATFORM_ADMIN_ACTION' },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { details: true },
    }).catch((error) => {
      if (fresh) throw error
      return []
    })
    const latestSourceQualityChange = recentPlatformActions.find((event) => {
      const details = event.details as Record<string, unknown> | null
      return details?.action === 'SOURCE_QUALITY_SWITCH_CHANGE'
    })
    const changeDetails = latestSourceQualityChange?.details as Record<string, unknown> | null
    const explicitlyDisabled = changeDetails?.before === true && changeDetails?.after === false
    const enabled = !explicitlyDisabled

    cachedSourceQualityEnabled.value = enabled
    cachedSourceQualityEnabled.expiresAt = now + SETTINGS_CACHE_TTL_MS
    return enabled
  } catch (error) {
    logError('Error checking source-quality playback setting:', error)
    return !fresh && cachedSourceQualityEnabled.value
  }
}

/**
 * Check if auto-approve project when all videos approved is enabled
 * Returns true as default if not set
 */
export async function getAutoApproveProject(): Promise<boolean> {
  try {
    const settings = await prisma.settings.findUnique({
      where: { id: 'default' },
      select: { autoApproveProject: true },
    })

    return settings?.autoApproveProject ?? true
  } catch (error) {
    logError('Error fetching auto-approve setting:', error)
    return true // Default to enabled on error
  }
}

export async function getProjectDefaults(teamId: string) {
  // 2026-11-25 决策 5B：新项目只读平台默认值，团队级覆盖已下掉。
  const [globalSettings, entitlements, skipTranscoding, reverseShare] = await Promise.all([
    prisma.settings.findUnique({
      where: { id: 'default' },
      select: {
        defaultPreviewResolution: true,
        defaultSkipTranscoding: true,
        defaultApplyPreviewLut: true,
        maxUploadSizeGB: true,
        defaultTimestampDisplay: true,
        defaultUsePreviewForApprovedPlayback: true,
        defaultAllowReverseShare: true,
        defaultShowClientTutorial: true,
        defaultAllowAssetDownload: true,
        defaultClientCanApprove: true,
        autoApproveProject: true,
      },
    }),
    getTeamEntitlements(teamId),
    isTeamFeatureEnabled(teamId, 'skip_transcoding'),
    isTeamFeatureEnabled(teamId, 'reverse_share'),
  ])

  const previewResolution = normalizePlaybackQuality(globalSettings?.defaultPreviewResolution, entitlements.canPlay1080p)

  return {
    defaultPreviewResolution: previewResolution,
    defaultSkipTranscoding: skipTranscoding ? (globalSettings?.defaultSkipTranscoding ?? false) : false,
    defaultApplyPreviewLut: globalSettings?.defaultApplyPreviewLut ?? true,
    maxUploadSizeGB: globalSettings?.maxUploadSizeGB ?? 1,
    defaultTimestampDisplay: globalSettings?.defaultTimestampDisplay || 'TIMECODE',
    defaultUsePreviewForApprovedPlayback: globalSettings?.defaultUsePreviewForApprovedPlayback ?? false,
    defaultAllowReverseShare: reverseShare ? (globalSettings?.defaultAllowReverseShare ?? true) : false,
    defaultShowClientTutorial: false,
    defaultAllowAssetDownload: globalSettings?.defaultAllowAssetDownload ?? true,
    defaultClientCanApprove: globalSettings?.defaultClientCanApprove ?? true,
    autoApproveProject: globalSettings?.autoApproveProject ?? true,
  }
}

/**
 * Get client session timeout in seconds from security settings
 * Used for:
 * - Share token TTL guidance
 * - Video access token TTL
 * - Redis session mappings for content streaming
 *
 * Note: Admin dashboard inactivity logout is configured separately via admin session timeout settings.
 */
export async function getClientSessionTimeoutSeconds(): Promise<number> {
  const now = Date.now()
  if (cachedSessionTimeout.expiresAt > now) {
    return cachedSessionTimeout.value
  }

  try {
    const settings = await prisma.securitySettings.findUnique({
      where: { id: 'default' },
      select: {
        sessionTimeoutValue: true,
        sessionTimeoutUnit: true,
      },
    })

    cachedSessionTimeout.value = settings
      ? sessionTimeoutSeconds(settings.sessionTimeoutValue, settings.sessionTimeoutUnit, 15 * 60)
      : 15 * 60

    cachedSessionTimeout.expiresAt = now + SETTINGS_CACHE_TTL_MS
    return cachedSessionTimeout.value
  } catch (error) {
    logError('Error fetching client session timeout:', error)
    return cachedSessionTimeout.value
  }
}

/**
 * Get admin session timeout in seconds from security settings
 * Used for admin access token TTL.
 * Environment variables ADMIN_ACCESS_TTL_SECONDS / ADMIN_REFRESH_TTL_SECONDS take precedence.
 */
export async function getAdminSessionTimeoutSeconds(): Promise<number> {
  const envOverride = process.env.ADMIN_ACCESS_TTL_SECONDS
  if (envOverride) {
    const parsed = parseInt(envOverride, 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }

  const now = Date.now()
  if (cachedAdminSessionTimeout.expiresAt > now) {
    return cachedAdminSessionTimeout.value
  }

  try {
    const settings = await prisma.securitySettings.findUnique({
      where: { id: 'default' },
      select: {
        adminSessionTimeoutValue: true,
        adminSessionTimeoutUnit: true,
      },
    })

    cachedAdminSessionTimeout.value = settings
      ? sessionTimeoutSeconds(settings.adminSessionTimeoutValue, settings.adminSessionTimeoutUnit, 7 * 24 * 60 * 60)
      : 7 * 24 * 60 * 60

    cachedAdminSessionTimeout.expiresAt = now + SETTINGS_CACHE_TTL_MS
    return cachedAdminSessionTimeout.value
  } catch (error) {
    logError('Error fetching admin session timeout:', error)
    return cachedAdminSessionTimeout.value
  }
}

/**
 * Initialize security settings from environment variables on container startup
 */
export async function initializeSecuritySettings() {
  try {
    const httpsEnabled = getHttpsEnvironmentOverride()

    if (httpsEnabled !== null) {
      await prisma.securitySettings.upsert({
        where: { id: 'default' },
        update: { httpsEnabled },
        create: { id: 'default', httpsEnabled },
      })

      logMessage(`[INIT] HTTPS_ENABLED environment variable detected. Set database value to: ${httpsEnabled}`)
    }
  } catch (error) {
    logError('[INIT] Error initializing security settings from environment:', error)
  }
}

export async function getMaxAuthAttempts(): Promise<number> {
  try {
    const securitySettings = await prisma.securitySettings.findUnique({
      where: { id: 'default' },
      select: { passwordAttempts: true }
    })
    return securitySettings?.passwordAttempts || 5
  } catch {
    return 5 // Default fallback
  }
}

/**
 * Check if HTTPS enforcement is enabled
 *
 * Priority: Environment variable (HTTPS_ENABLED) > Database setting > Default (true)
 * IMPORTANT: Environment variable ALWAYS takes precedence (escape hatch for localhost).
 */
export async function isHttpsEnabled(): Promise<boolean> {
  const envOverride = getHttpsEnvironmentOverride()
  if (envOverride !== null) {
    return envOverride
  }

  try {
    const settings = await prisma.securitySettings.findUnique({
      where: { id: 'default' },
      select: { httpsEnabled: true },
    })

    // Default to true for production security
    return settings?.httpsEnabled ?? true
  } catch (error) {
    logError('Error checking HTTPS enabled status:', error)
    // Default to true even on error for security
    return true
  }
}

export async function getRateLimitSettings(): Promise<{
  ipRateLimit: number
  sessionRateLimit: number
  shareSessionRateLimit?: number
  shareTokenTtlSeconds?: number
}> {
  const now = Date.now()
  if (cachedRateLimits.expiresAt > now) {
    return cachedRateLimits.value
  }

  try {
    const settings = await prisma.securitySettings.findUnique({
      where: { id: 'default' },
      select: {
        ipRateLimit: true,
        sessionRateLimit: true,
        shareSessionRateLimit: true,
        shareTokenTtlSeconds: true,
      },
    })

    cachedRateLimits.value = {
      ipRateLimit: settings?.ipRateLimit ?? 1000,
      sessionRateLimit: settings?.sessionRateLimit ?? 600,
      shareSessionRateLimit: settings?.shareSessionRateLimit ?? 300,
      shareTokenTtlSeconds: settings?.shareTokenTtlSeconds ?? undefined,
    }
    cachedRateLimits.expiresAt = now + SETTINGS_CACHE_TTL_MS

    return cachedRateLimits.value
  } catch (error) {
    return cachedRateLimits.value
  }
}

export function isHttpsManagedByEnvironment(): boolean {
  return getHttpsEnvironmentOverride() !== null
}

/**
 * Share token TTL (seconds)
 * Uses the same client session timeout setting to keep share JWTs aligned with content access TTLs.
 */
export async function getShareTokenTtlSeconds(): Promise<number> {
  const { shareTokenTtlSeconds } = await getRateLimitSettings()
  if (shareTokenTtlSeconds && shareTokenTtlSeconds > 0) {
    return shareTokenTtlSeconds
  }
  return getClientSessionTimeoutSeconds()
}

/**
 * Get WebAuthn Relying Party configuration from settings
 *
 * SECURITY: Throws error if appDomain is not configured
 * PassKey authentication REQUIRES proper domain configuration
 *
 * @returns RP_ID and origin(s) for WebAuthn operations
 */
export async function getWebAuthnConfig(): Promise<{
  rpID: string
  rpName: string
  origins: string[]
}> {
  try {
    const settings = await prisma.settings.findUnique({
      where: { id: 'default' },
      select: {
        appDomain: true,
        companyName: true,
      },
    })

    if (!settings?.appDomain) {
      throw new Error(
        'PASSKEY_CONFIG_ERROR: Application Domain must be configured in Settings before using PassKey authentication. ' +
        'Go to Admin Settings and configure your domain (e.g., https://yourdomain.com)'
      )
    }

    // Parse and validate domain
    let url: URL
    try {
      url = new URL(settings.appDomain)
    } catch {
      throw new Error(
        `PASSKEY_CONFIG_ERROR: Invalid appDomain format: "${settings.appDomain}". ` +
        'Must be a valid URL (e.g., https://yourdomain.com)'
      )
    }

    // RP_ID is the hostname without protocol or port
    const rpID = url.hostname

    const origins = [url.origin]
    if (rpID === 'localhost' || rpID === '127.0.0.1') {
      origins.push('http://localhost:3000', 'http://127.0.0.1:3000')
    }

    return {
      rpID,
      rpName: settings.companyName || 'FrameReview',
      origins,
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('PASSKEY_CONFIG_ERROR')) {
      throw error
    }

    logError('Error fetching WebAuthn config:', error)
    throw new Error('Failed to retrieve PassKey configuration. Please check Settings.')
  }
}

/**
 * Check if PassKey authentication is properly configured
 *
 * Production: Real domain + HTTPS enabled
 * Development: Localhost + HTTPS disabled
 */
export async function isPasskeyConfigured(): Promise<boolean> {
  const status = await getPasskeyConfigStatus()
  return status.available
}

/**
 * Get detailed passkey configuration status for admin UI
 */
export async function getPasskeyConfigStatus(): Promise<{
  available: boolean
  reason?: string
  config?: {
    domain: string
    httpsEnabled: boolean
    isLocalhost: boolean
  }
}> {
  try {
    const config = await getWebAuthnConfig()
    const httpsEnabled = await isHttpsEnabled()

    const isLocalhost =
      config.rpID === 'localhost' ||
      config.rpID === '127.0.0.1'
    const configStatus = { domain: config.rpID, httpsEnabled, isLocalhost }

    // Early return for invalid localhost configuration
    if (isLocalhost && httpsEnabled) {
      return {
        available: false,
        reason: 'Invalid configuration: Localhost requires HTTPS to be disabled',
        config: configStatus,
      }
    }

    // Early return for invalid production configuration
    if (!isLocalhost && !httpsEnabled) {
      return {
        available: false,
        reason: 'Invalid configuration: Production domain requires HTTPS to be enabled',
        config: configStatus,
      }
    }

    // Valid configuration
    return {
      available: true,
      config: configStatus,
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes('PASSKEY_CONFIG_ERROR')) {
      return {
        available: false,
        reason: error.message.replace('PASSKEY_CONFIG_ERROR: ', ''),
      }
    }

    return {
      available: false,
      reason: 'Domain not configured. Set appDomain in Settings.',
    }
  }
}

/**
 * 对公转账信息。刻意不带缓存：它一次下单才被读一次，缓存换来的
 * 是运营改完账号后客户还拿到旧账号的那几分钟。
 */
export async function getTransferConfig() {
  const row = await prisma.settings.findUnique({
    where: { id: 'default' },
    select: {
      transferAccountName: true, transferAccountNo: true, transferBank: true,
      transferNote: true, transferQrPath: true,
    },
  })
  const accountName = row?.transferAccountName?.trim() || null
  const accountNo = row?.transferAccountNo?.trim() || null
  return {
    accountName,
    accountNo,
    bank: row?.transferBank?.trim() || null,
    note: row?.transferNote ?? null,
    qrPath: row?.transferQrPath || null,
    configured: Boolean(accountName && accountNo),
  }
}
