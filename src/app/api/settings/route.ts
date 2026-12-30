import { normalizePlaybackQuality } from '@/lib/playback-quality'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requirePlatformAdmin } from '@/lib/auth'
import { encrypt, decrypt } from '@/lib/encryption'
import { rateLimit } from '@/lib/rate-limit'
import { isSmtpConfigured, invalidateSourceQualitySettingsCache, isSourceQualityPlaybackEnabled } from '@/lib/settings'
import { logPlatformAudit } from '@/lib/platform-audit'
import { isValidAccentColor } from '@/lib/accent'
import { flushPendingAdminNotifications } from '@/lib/notifications'
import { invalidateEmailSettingsCache } from '@/lib/email'
import { getConfiguredLocale, invalidateConfiguredLocaleCache, loadLocaleMessages } from '@/i18n/locale'
import { invalidateConfiguredFaviconCache } from '@/lib/favicon-cache'
import { SUPPORTED_LOCALES } from '@/i18n/supported-locales'
import { logError, logMessage } from '@/lib/logging'

export const runtime = 'nodejs'



export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const settingsMessages = messages?.settings || {}

  // The settings console is platform-admin only. This payload carries the whole
  // platform configuration including the security block (rate-limit thresholds,
  // password attempt budget, session TTLs), so a logged-in team member must not
  // be able to read it.
  const authResult = await requirePlatformAdmin(request)
  if (authResult instanceof Response) return authResult

  // Rate limiting to prevent enumeration/scraping
  const rateLimitResult = await rateLimit(request, {
    windowMs: 60 * 1000, // 1 minute
    maxRequests: 120,
    message: settingsMessages.tooManyRequestsSlowDown || 'Too many requests. Please slow down.'
  }, 'settings-read', authResult.id)
  if (rateLimitResult) return rateLimitResult

  try {
    // Atomic get-or-create — `id` is the primary key, upsert closes the race window
    // where two concurrent reads both miss and both try to create.
    const settings = await prisma.settings.upsert({
      where: { id: 'default' },
      create: { id: 'default', defaultTheme: 'dark' },
      update: {},
    })

    const securitySettings = await prisma.securitySettings.upsert({
      where: { id: 'default' },
      create: { id: 'default' },
      update: {},
    })

    const recentPlatformActions = await prisma.securityEvent.findMany({
      where: { type: 'PLATFORM_ADMIN_ACTION' },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { userId: true, createdAt: true, details: true },
    }).catch(() => [])
    const sourceQualityEvent = recentPlatformActions.find((event) => {
      const details = event.details as Record<string, unknown> | null
      return details?.action === 'SOURCE_QUALITY_SWITCH_CHANGE'
    })
    const sourceQualityAudit = sourceQualityEvent
      ? {
          at: sourceQualityEvent.createdAt.toISOString(),
          actorName: String((sourceQualityEvent.details as any)?.actorName || sourceQualityEvent.userId || 'Platform admin'),
          before: Boolean((sourceQualityEvent.details as any)?.before),
          after: Boolean((sourceQualityEvent.details as any)?.after),
          scope: String((sourceQualityEvent.details as any)?.scope || 'GLOBAL_ALL_TEAMS'),
        }
      : null

    const sourceQualitySince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    const sourceQualityEventTypes = ['SOURCE_QUALITY_PLAY', 'SOURCE_QUALITY_FAILURE']
    const [readyVideos, availableVideos, sourceTeamRows, sourceTotals, sourceRecent] = await Promise.all([
      prisma.video.count({ where: { status: 'READY' } }),
      prisma.video.count({ where: { status: 'READY', sourceQualityPath: { not: null } } }),
      prisma.video.findMany({
        where: { sourceQualityPath: { not: null } },
        select: { project: { select: { teamId: true } } },
      }),
      prisma.videoAnalytics.groupBy({
        by: ['eventType'],
        where: { eventType: { in: sourceQualityEventTypes } },
        _count: { _all: true },
        _sum: { bytes: true },
      }),
      prisma.videoAnalytics.groupBy({
        by: ['eventType'],
        where: { eventType: { in: sourceQualityEventTypes }, createdAt: { gte: sourceQualitySince } },
        _count: { _all: true },
        _sum: { bytes: true },
      }),
    ])
    const sourceStat = (rows: typeof sourceTotals, eventType: string) =>
      rows.find((row) => row.eventType === eventType)
    const totalPlay = sourceStat(sourceTotals, 'SOURCE_QUALITY_PLAY')
    const totalFailure = sourceStat(sourceTotals, 'SOURCE_QUALITY_FAILURE')
    const recentPlay = sourceStat(sourceRecent, 'SOURCE_QUALITY_PLAY')
    const recentFailure = sourceStat(sourceRecent, 'SOURCE_QUALITY_FAILURE')
    const sourceQualityStats = {
      readyVideos,
      availableVideos,
      enabledTeams: new Set(
        sourceTeamRows.map((row) => row.project?.teamId).filter((teamId): teamId is string => Boolean(teamId)),
      ).size,
      totalPlays: totalPlay?._count._all ?? 0,
      totalFailures: totalFailure?._count._all ?? 0,
      totalBytes: Number(totalPlay?._sum.bytes ?? 0),
      recentPlays: recentPlay?._count._all ?? 0,
      recentFailures: recentFailure?._count._all ?? 0,
      recentBytes: Number(recentPlay?._sum.bytes ?? 0),
    }

    // SECURITY: Never send SMTP password in cleartext — return masked placeholder
    const maskedSettings = {
      ...settings,
      defaultPreviewResolution: normalizePlaybackQuality(settings.defaultPreviewResolution),
      enableSourceQualityPlayback: await isSourceQualityPlaybackEnabled(),
      smtpPassword: settings.smtpPassword ? '••••••••' : null,
    }

    // Check SMTP configuration status (reuse centralized helper)
    const smtpConfigured = await isSmtpConfigured()

    return NextResponse.json({
      ...maskedSettings,
      security: securitySettings,
      smtpConfigured,
      sourceQualityAudit,
      sourceQualityStats,
    })
  } catch (error) {
    logError('Error fetching settings:', error)
    return NextResponse.json(
      { error: settingsMessages.failedToFetchSettings || 'Failed to fetch settings' },
      { status: 500 }
    )
  }
}

export async function PATCH(request: NextRequest) {
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = await loadLocaleMessages(locale).catch(() => null)
  const settingsMessages = messages?.settings || {}

  const authResult = await requirePlatformAdmin(request)
  if (authResult instanceof Response) return authResult

  try {
    const body = await request.json()

    // Reject prototype pollution attempts
    const bodyKeys = Object.keys(body)
    if (bodyKeys.some(k => k === '__proto__' || k === 'constructor' || k === 'prototype')) {
      return NextResponse.json(
        { error: settingsMessages.invalidRequestBody || 'Invalid request body' },
        { status: 400 }
      )
    }

    const {
      language,
      defaultTheme,
      accentColor,
      companyName,
      brandingLogoPath,
      brandingFaviconPath,
      smtpServer,
      smtpPort,
      smtpUsername,
      smtpPassword,
      smtpFromAddress,
      smtpSecure,
      appDomain,
      defaultPreviewResolution,
      defaultSkipTranscoding,
      defaultApplyPreviewLut,
      maxUploadSizeGB,
      defaultTimestampDisplay,
      autoApproveProject,
      adminNotificationSchedule,
      adminNotificationTime,
      adminNotificationDay,
      defaultUsePreviewForApprovedPlayback,
      enableSourceQualityPlayback,
      defaultAllowReverseShare,
      defaultShowClientTutorial,
      defaultAllowAssetDownload,
      defaultClientCanApprove,
      emailHeaderStyle,
      maxCommentAttachments,
      maxReverseShareFiles,
      privacyDisclosureEnabled,
      privacyDisclosureText,
    } = body

    // SECURITY: Validate language setting
    if (language !== undefined) {
      if (typeof language !== 'string' || !(SUPPORTED_LOCALES as readonly string[]).includes(language)) {
        return NextResponse.json(
          { error: settingsMessages.invalidLanguageCode || 'Invalid language code.' },
          { status: 400 }
        )
      }
    }

    // SECURITY: Validate theme setting
    if (defaultTheme !== undefined) {
      const validThemes = ['auto', 'light', 'dark']
      if (!validThemes.includes(defaultTheme)) {
        return NextResponse.json(
          { error: settingsMessages.invalidThemeMustBeAutoLightDark || 'Invalid theme. Must be auto, light, or dark.' },
          { status: 400 }
        )
      }
    }

    // SECURITY: Validate accent color (preset key or a custom #rrggbb)
    if (accentColor !== undefined && !isValidAccentColor(accentColor)) {
      return NextResponse.json(
        { error: settingsMessages.invalidAccentColor || 'Invalid accent color.' },
        { status: 400 }
      )
    }

    // SECURITY: Validate email header style
    if (emailHeaderStyle !== undefined) {
      const validStyles = ['NONE', 'LOGO_ONLY', 'NAME_ONLY', 'LOGO_AND_NAME']
      if (!validStyles.includes(emailHeaderStyle)) {
        return NextResponse.json(
          { error: settingsMessages.invalidEmailHeaderStyle || 'Invalid email header style. Must be NONE, LOGO_ONLY, NAME_ONLY, or LOGO_AND_NAME.' },
          { status: 400 }
        )
      }
    }

    if (brandingLogoPath !== undefined && brandingLogoPath !== null && typeof brandingLogoPath !== 'string') {
      return NextResponse.json(
        { error: settingsMessages.invalidBrandingLogoPath || 'Invalid branding logo path.' },
        { status: 400 }
      )
    }

    if (enableSourceQualityPlayback !== undefined && typeof enableSourceQualityPlayback !== 'boolean') {
      return NextResponse.json(
        { error: settingsMessages.invalidSourceQualityPlayback || 'Invalid source quality playback setting.' },
        { status: 400 }
      )
    }

    if (brandingFaviconPath !== undefined && brandingFaviconPath !== null && typeof brandingFaviconPath !== 'string') {
      return NextResponse.json(
        { error: settingsMessages.invalidBrandingFaviconPath || 'Invalid branding favicon path.' },
        { status: 400 }
      )
    }

    // SECURITY: Validate notification schedule
    if (adminNotificationSchedule !== undefined) {
      const validSchedules = ['IMMEDIATE', 'HOURLY', 'DAILY', 'WEEKLY']
      if (!validSchedules.includes(adminNotificationSchedule)) {
        return NextResponse.json(
          { error: settingsMessages.invalidNotificationSchedule || 'Invalid notification schedule. Must be IMMEDIATE, HOURLY, DAILY, or WEEKLY.' },
          { status: 400 }
        )
      }
    }

    // SECURITY: Validate time format (HH:MM)
    if (adminNotificationTime !== undefined && adminNotificationTime !== null) {
      const timeRegex = /^([0-1][0-9]|2[0-3]):[0-5][0-9]$/
      if (!timeRegex.test(adminNotificationTime)) {
        return NextResponse.json(
          { error: settingsMessages.invalidTimeFormat || 'Invalid time format. Must be HH:MM (24-hour format).' },
          { status: 400 }
        )
      }
    }

    // SECURITY: Validate day (0-6)
    if (adminNotificationDay !== undefined && adminNotificationDay !== null) {
      if (!Number.isInteger(adminNotificationDay) || adminNotificationDay < 0 || adminNotificationDay > 6) {
        return NextResponse.json(
          { error: settingsMessages.invalidDayMustBeZeroToSix || 'Invalid day. Must be 0-6 (Sunday-Saturday).' },
          { status: 400 }
        )
      }
    }

    if (defaultPreviewResolution !== undefined) {
      const validResolutions = ['720p', '1080p']
      if (!validResolutions.includes(defaultPreviewResolution)) {
        return NextResponse.json(
          { error: settingsMessages.invalidPreviewResolution || 'Invalid preview resolution. Must be 720p or 1080p.' },
          { status: 400 }
        )
      }
    }

    if (defaultTimestampDisplay !== undefined) {
      const valid = ['TIMECODE', 'AUTO']
      if (!valid.includes(defaultTimestampDisplay)) {
        return NextResponse.json(
          { error: settingsMessages.invalidTimestampDisplay || 'Invalid timestamp display. Must be TIMECODE or AUTO.' },
          { status: 400 }
        )
      }
    }

    if (maxUploadSizeGB !== undefined && maxUploadSizeGB !== null) {
      const parsed = Number(maxUploadSizeGB)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
        return NextResponse.json(
          { error: settingsMessages.maxUploadSizeMustBeIntegerBetween1And1000Gb || 'Max upload size must be an integer between 1 and 1000 GB.' },
          { status: 400 }
        )
      }
    }

    if (maxCommentAttachments !== undefined && maxCommentAttachments !== null) {
      const parsed = Number(maxCommentAttachments)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 50) {
        return NextResponse.json(
          { error: settingsMessages.maxCommentAttachmentsMustBeIntegerBetween1And50 || 'Max comment attachments must be an integer between 1 and 50.' },
          { status: 400 }
        )
      }
    }

    if (maxReverseShareFiles !== undefined && maxReverseShareFiles !== null) {
      const parsed = Number(maxReverseShareFiles)
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
        return NextResponse.json(
          { error: settingsMessages.maxReverseShareFilesMustBeIntegerBetween1And500 || 'Max reverse share files must be an integer between 1 and 500.' },
          { status: 400 }
        )
      }
    }

    if (smtpPort !== undefined && smtpPort !== null) {
      const port = parseInt(smtpPort, 10)
      if (isNaN(port) || port < 1 || port > 65535) {
        return NextResponse.json(
          { error: settingsMessages.invalidSmtpPort || 'SMTP port must be between 1 and 65535.' },
          { status: 400 }
        )
      }
    }

    if (smtpSecure !== undefined && smtpSecure !== null) {
      const validSecure = ['STARTTLS', 'TLS', 'NONE']
      if (!validSecure.includes(smtpSecure)) {
        return NextResponse.json(
          { error: settingsMessages.invalidSmtpSecure || 'SMTP security must be STARTTLS, TLS, or NONE.' },
          { status: 400 }
        )
      }
    }

    if (smtpFromAddress !== undefined && smtpFromAddress !== null && smtpFromAddress !== '') {
      const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/
      if (!emailRegex.test(smtpFromAddress)) {
        return NextResponse.json(
          { error: settingsMessages.invalidSmtpFromAddress || 'Invalid SMTP from address format.' },
          { status: 400 }
        )
      }
    }

    if (appDomain !== undefined && appDomain !== null && appDomain !== '') {
      try {
        const parsed = new URL(appDomain)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('Invalid protocol')
        }
      } catch {
        return NextResponse.json(
          { error: settingsMessages.invalidAppDomain || 'App domain must be a valid URL starting with http:// or https://.' },
          { status: 400 }
        )
      }
    }

    // Handle SMTP password update - only update if actually changed
    // SECURITY: Skip update if masked placeholder '••••••••' is sent back (password not changed)
    let passwordUpdate: string | null | undefined
    if (smtpPassword !== undefined && smtpPassword !== '••••••••') {
      // Get current settings to compare password
      const currentSettings = await prisma.settings.findUnique({
        where: { id: 'default' },
        select: { smtpPassword: true },
      })

      // Decrypt current password for comparison
      const currentPassword = currentSettings?.smtpPassword ? decrypt(currentSettings.smtpPassword) : null

      // Only update if password actually changed
      if (smtpPassword === null || smtpPassword === '') {
        // Clearing password
        if (currentPassword !== null) {
          passwordUpdate = null
        } else {
          passwordUpdate = undefined // Already null, don't update
        }
      } else {
        // Setting/updating password - only if different from current
        if (smtpPassword !== currentPassword) {
          passwordUpdate = encrypt(smtpPassword)
        } else {
          passwordUpdate = undefined // Same password, don't update
        }
      }
    } else {
      // Password not provided or masked placeholder sent — don't update
      passwordUpdate = undefined
    }

    const updateData: any = {
      language,
      defaultTheme,
      accentColor,
      companyName,
      brandingLogoPath,
      brandingFaviconPath,
      emailHeaderStyle,
      smtpServer,
      smtpPort: smtpPort ? parseInt(smtpPort, 10) : null,
      smtpUsername,
      smtpFromAddress,
      smtpSecure,
      appDomain,
      defaultPreviewResolution,
      defaultSkipTranscoding,
      defaultApplyPreviewLut,
      maxUploadSizeGB: maxUploadSizeGB !== undefined && maxUploadSizeGB !== null ? Number(maxUploadSizeGB) : undefined,
      maxCommentAttachments: maxCommentAttachments !== undefined && maxCommentAttachments !== null ? Number(maxCommentAttachments) : undefined,
      maxReverseShareFiles: maxReverseShareFiles !== undefined && maxReverseShareFiles !== null ? Number(maxReverseShareFiles) : undefined,
      defaultTimestampDisplay,
      autoApproveProject,
      adminNotificationSchedule,
      adminNotificationTime,
      adminNotificationDay: adminNotificationDay !== undefined ? adminNotificationDay : null,
      defaultUsePreviewForApprovedPlayback,
      enableSourceQualityPlayback,
      defaultAllowReverseShare,
      defaultShowClientTutorial,
      defaultAllowAssetDownload,
      defaultClientCanApprove,
      privacyDisclosureEnabled,
      privacyDisclosureText: privacyDisclosureText !== undefined ? (privacyDisclosureText || null) : undefined,
    }

    if (passwordUpdate !== undefined) {
      updateData.smtpPassword = passwordUpdate
    }

    let previousAdminSchedule: string | null = null
    if (adminNotificationSchedule !== undefined) {
      const current = await prisma.settings.findUnique({
        where: { id: 'default' },
        select: { adminNotificationSchedule: true }
      })
      previousAdminSchedule = current?.adminNotificationSchedule || null
    }

    let previousSourceQuality: boolean | null = null
    if (enableSourceQualityPlayback !== undefined) {
      previousSourceQuality = await isSourceQualityPlaybackEnabled()
    }

    const settings = await prisma.settings.upsert({
      where: { id: 'default' },
      update: updateData,
      create: {
        id: 'default',
        enableSourceQualityPlayback: enableSourceQualityPlayback ?? false,
        defaultTheme: defaultTheme || 'dark',
        accentColor: accentColor || 'blue',
        companyName,
        brandingLogoPath: brandingLogoPath || null,
        brandingFaviconPath: brandingFaviconPath || null,
        emailHeaderStyle: emailHeaderStyle || 'LOGO_AND_NAME',
        smtpServer,
        smtpPort: smtpPort ? parseInt(smtpPort, 10) : null,
        smtpUsername,
        smtpPassword: passwordUpdate || null,
        smtpFromAddress,
        smtpSecure,
        appDomain,
        defaultPreviewResolution,
        maxUploadSizeGB: maxUploadSizeGB !== undefined && maxUploadSizeGB !== null ? Number(maxUploadSizeGB) : 1,
        maxCommentAttachments: maxCommentAttachments !== undefined && maxCommentAttachments !== null ? Number(maxCommentAttachments) : 10,
        maxReverseShareFiles: maxReverseShareFiles !== undefined && maxReverseShareFiles !== null ? Number(maxReverseShareFiles) : 10,
        defaultTimestampDisplay: defaultTimestampDisplay || 'TIMECODE',
        autoApproveProject,
        adminNotificationSchedule: adminNotificationSchedule || 'IMMEDIATE',
        adminNotificationTime,
        adminNotificationDay: adminNotificationDay !== undefined ? adminNotificationDay : null,
      },
    })

    if (language !== undefined) invalidateConfiguredLocaleCache()
    if (brandingFaviconPath !== undefined) invalidateConfiguredFaviconCache()

    invalidateSourceQualitySettingsCache()
    invalidateEmailSettingsCache()

    if (enableSourceQualityPlayback !== undefined && previousSourceQuality !== null && settings.enableSourceQualityPlayback !== previousSourceQuality) {
      await logPlatformAudit({
        request,
        actorId: authResult.id,
        action: 'SOURCE_QUALITY_SWITCH_CHANGE',
        targetType: 'Settings',
        targetId: 'default',
        details: {
          scope: 'GLOBAL_ALL_TEAMS',
          actorName: (authResult as any).name || (authResult as any).email || authResult.id,
          before: previousSourceQuality,
          after: settings.enableSourceQualityPlayback,
          downloadOriginalUnaffected: true,
        },
      })
    }

    // Flush pending admin notifications when schedule changes
    if (previousAdminSchedule !== null && adminNotificationSchedule !== previousAdminSchedule) {
      logMessage(`[SETTINGS] Admin notification schedule changed: ${previousAdminSchedule} → ${adminNotificationSchedule}`)
      // Fire-and-forget: don't block the response
      void flushPendingAdminNotifications().catch((error) => {
        logError('[SETTINGS] Failed to flush pending admin notifications after schedule change:', error)
      })
    }

    // SECURITY: Never send SMTP password in cleartext — return masked placeholder
    const maskedSettings = {
      ...settings,
      defaultPreviewResolution: normalizePlaybackQuality(settings.defaultPreviewResolution),
      enableSourceQualityPlayback: await isSourceQualityPlaybackEnabled(),
      smtpPassword: settings.smtpPassword ? '••••••••' : null,
    }

    return NextResponse.json(maskedSettings)
  } catch (error) {
    logError('Error updating settings:', error)
    return NextResponse.json(
      { error: settingsMessages.failedToUpdateSettings || 'Failed to update settings' },
      { status: 500 }
    )
  }
}
