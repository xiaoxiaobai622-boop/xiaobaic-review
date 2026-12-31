import { BRAND, pageTitle } from '@/lib/marketing/brand'
import type { Metadata } from 'next'
import { getSiteUrlFromRequest } from '@/lib/marketing/site-url'
import { HELP_LOCALES, helpPath, localeTags, type HelpLocale } from './messages'

export async function helpMetadata(locale: HelpLocale, title: string, description: string, slug?: string): Promise<Metadata> {
  const site = await getSiteUrlFromRequest()
  const brand = locale === 'zh' ? BRAND.zh : BRAND.en
  const fullTitle = pageTitle(title, brand)
  const url = `${site}${helpPath(slug, locale)}`
  return {
    title: { absolute: fullTitle }, description,
    alternates: {
      canonical: url,
      languages: { ...Object.fromEntries(HELP_LOCALES.map(lang => [localeTags[lang], `${site}${helpPath(slug, lang)}`])),
        'x-default': `${site}${helpPath(slug)}` },
    },
    openGraph: { siteName: brand, title: fullTitle, description, url, type: slug ? 'article' : 'website',
      images: [{ url: `${site}${BRAND.ogImage}`, width: 1200, height: 630, alt: BRAND.zh }] },
    twitter: { card: 'summary', title: fullTitle, description },
    appleWebApp: { title: brand },
    robots: { index: true, follow: true },
  }
}
