import { NextRequest, NextResponse } from 'next/server'
import { getConfiguredLocale, loadLocaleMessages } from '@/i18n/locale'
import { signShareToken } from '@/lib/auth'
import { rateLimit } from '@/lib/rate-limit'
import { SHARE_ERROR_CODES } from '@/lib/share-error-codes'
import { isPhotoGuestShare, isShareLinkActive, resolveShareMetadata, shareAuthFingerprint, sharePolicyFingerprint } from '@/lib/share-links'
import { getShareTokenTtlSeconds } from '@/lib/settings'

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const locale = await getConfiguredLocale().catch(() => 'en')
  const messages = (await loadLocaleMessages(locale).catch(() => null))?.share
  const limited = await rateLimit(request, {
    windowMs: 60_000,
    maxRequests: 20,
    message: messages?.guestTooManyAttempts || 'Too many guest access attempts. Please try again later.',
  }, 'guest-entry')
  if (limited) return limited

  const { policy, project } = await resolveShareMetadata(token)
  if (policy && !isShareLinkActive(policy)) {
    return NextResponse.json({
      error: messages?.linkInvalid || 'This share link is no longer active',
      code: SHARE_ERROR_CODES.LINK_INACTIVE,
    }, { status: 410 })
  }
  if (!policy || !project || !isPhotoGuestShare(policy, project)) {
    return NextResponse.json({
      error: messages?.guestAccessNotEnabled || 'Guest access is not available for this share link',
      code: SHARE_ERROR_CODES.GUEST_RESTRICTED,
    }, { status: 403 })
  }

  return NextResponse.json({
    success: true,
    shareToken: signShareToken({
      shareId: token,
      projectId: project.id,
      guest: true,
      permissions: ['view'],
      authMode: policy.authMode,
      policyFingerprint: sharePolicyFingerprint(policy, project) ?? undefined,
      authFingerprint: shareAuthFingerprint(policy) ?? undefined,
      ttlSeconds: await getShareTokenTtlSeconds(),
    }),
  })
}
