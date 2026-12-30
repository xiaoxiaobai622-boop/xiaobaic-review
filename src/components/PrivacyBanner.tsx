'use client'

import { readPreference, writePreference } from '@/lib/optional-preferences'
import { useState, useEffect } from 'react'
import { useTranslations } from 'next-intl'
import { ShieldCheck, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import motion from '@/components/ui/surface-motion.module.css'
import { usePresence } from '@/hooks/usePresence'
import { cn } from '@/lib/utils'

interface PrivacyBannerProps {
  /** Custom text from admin settings; null = use default i18n text */
  customText?: string | null
  /** Share page slug (needed for consent API) */
  slug?: string
  /** Current share token (needed for consent API auth) */
  shareToken?: string | null
}

export const PRIVACY_STORAGE_KEY = 'vt-privacy-accepted'

export default function PrivacyBanner({ customText, slug, shareToken }: PrivacyBannerProps) {
  const t = useTranslations('privacy')
  const [dismissed, setDismissed] = useState(true) // default true to avoid flash
  const [expanded, setExpanded] = useState(false)
  const bannerPresence = usePresence(!dismissed, 160)
  const detailsPresence = usePresence(expanded, 200)

  useEffect(() => {
    const stored = readPreference(PRIVACY_STORAGE_KEY)
    // Show banner only if user hasn't made a choice yet
    setDismissed(stored === 'true' || stored === 'declined')
  }, [])

  const sendConsent = (consent: boolean) => {
    if (!slug || !shareToken) return
    // Fire-and-forget: don't block the UI for the consent API call
    fetch(`/api/share/${slug}/consent`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${shareToken}`,
      },
      body: JSON.stringify({ analyticsConsent: consent }),
    }).catch(() => {
      // Consent API failure should never block the UX
    })
  }

  const handleAccept = () => {
    writePreference(PRIVACY_STORAGE_KEY, 'true')
    sendConsent(true)
    setDismissed(true)
  }

  const handleDecline = () => {
    writePreference(PRIVACY_STORAGE_KEY, 'declined')
    sendConsent(false)
    setDismissed(true)
  }

  if (!bannerPresence.mounted) return null

  const disclosureText = customText || t('defaultDisclosureText')

  return (
    <div
      data-state={bannerPresence.state}
      aria-hidden={dismissed || undefined}
      inert={dismissed || undefined}
      className={cn(
        motion.surface,
        motion.floatingCard,
        'fixed bottom-0 inset-x-0 z-50 origin-bottom p-3 sm:p-4',
      )}
    >
      <div className="max-w-2xl mx-auto bg-card border border-border rounded-xl shadow-lg">
        <div className="px-4 py-3 sm:px-5 sm:py-4">
          {/* Header row */}
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-primary flex-shrink-0 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium">{t('title')}</p>
              <p className="text-xs text-muted-foreground mt-0.5">
                {t('summary')}
              </p>
            </div>
          </div>

          {/* Expandable full text */}
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
            className="flex items-center gap-1 text-xs text-primary hover:underline mt-2 ml-8"
          >
            {expanded ? t('readLess') : t('readMore')}
            <ChevronDown className={cn('w-3 h-3 transition-transform duration-200 ease-out', expanded && 'rotate-180')} />
          </button>

          {detailsPresence.mounted && (
            <div
              aria-hidden={!expanded || undefined}
              inert={!expanded || undefined}
              className={cn(
                'grid transition-[grid-template-rows,opacity] duration-200 ease-out',
                expanded && detailsPresence.state === 'open'
                  ? 'grid-rows-[1fr] opacity-100'
                  : 'grid-rows-[0fr] opacity-0 pointer-events-none',
              )}
            >
              <div className="overflow-hidden">
                <div className="mt-2 ml-8 p-3 bg-muted/50 rounded-lg text-xs text-muted-foreground leading-relaxed whitespace-pre-line">
                  {disclosureText}
                </div>
              </div>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex items-center justify-end gap-2 mt-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleDecline}
              className="text-xs"
            >
              {t('decline')}
            </Button>
            <Button
              size="sm"
              onClick={handleAccept}
              className="text-xs"
            >
              {t('accept')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
