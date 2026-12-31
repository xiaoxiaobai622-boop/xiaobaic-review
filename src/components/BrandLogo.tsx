'use client'

import BrandWordmark from '@/components/BrandWordmark'
import LogoMark from '@/components/LogoMark'
import { readPreference, writePreference } from '@/lib/optional-preferences'
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'

type BrandLogoProps = {
  size?: number // legacy square size
  height?: number // preferred height; width auto for custom SVGs
  className?: string
  ariaHidden?: boolean
  alt?: string
  wordmarkClassName?: string
}

/**
 * Displays a configured company logo, otherwise the product mark.
 * Fetches brandingLogoPath from /api/settings/theme (cached in localStorage).
 */
function BrandLogo({ size = 64, height, className, ariaHidden = false, alt, wordmarkClassName }: BrandLogoProps) {
  const [logoUrl, setLogoUrl] = useState<string | null>(null)
  const resolvedHeight = height || size

  useEffect(() => {
    const cached = typeof window !== 'undefined' ? readPreference('brandingLogoUrl') : null
    if (cached) setLogoUrl(cached)

    const controller = new AbortController()
    fetch('/api/settings/theme', { signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (!data) return
        if (data.brandingLogoPath) {
          const url = '/api/branding/logo'
          setLogoUrl(url)
          writePreference('brandingLogoUrl', url)
        } else {
          setLogoUrl(null)
          writePreference('brandingLogoUrl', null)
        }
      })
      .catch(() => {})

    return () => controller.abort()
  }, [])

  if (logoUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={logoUrl}
        alt={alt ?? 'Company logo'}
        height={resolvedHeight}
        style={{ height: `${resolvedHeight}px`, width: 'auto', maxWidth: `${resolvedHeight * 3}px` }}
        className={cn('shrink-0', className)}
        aria-hidden={ariaHidden}
        onError={() => {
          setLogoUrl(null)
          try {
            writePreference('brandingLogoUrl', null)
          } catch {
            // Storage may be unavailable in privacy-restricted browsers.
          }
        }}
      />
    )
  }

  if (wordmarkClassName) {
    return <BrandWordmark className={cn('h-auto shrink-0', wordmarkClassName)} />
  }

  return <LogoMark size={resolvedHeight} className={className} ariaHidden={ariaHidden} alt={alt} />
}

export default BrandLogo
