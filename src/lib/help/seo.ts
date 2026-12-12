import type { Metadata } from 'next'
import { getSiteUrlFromRequest } from '@/lib/marketing/site-url'
import { HELP_LOCALES, helpPath, localeTags, type HelpLocale } from './messages'

export async function helpMetadata(locale: HelpLocale, title: string, description: string, slug?: string): Promise<Metadata> {
  const site = await getSiteUrlFromRequest()
  const url = `${site}${helpPath(slug, locale)}`
  return {
    title: { absolute: title }, description,
    alternates: {
      canonical: url,
      languages: { ...Object.fromEntries(HELP_LOCALES.map(lang => [localeTags[lang], `${site}${helpPath(slug, lang)}`])),
        'x-default': `${site}${helpPath(slug)}` },
    },
    openGraph: { title, description, url, type: slug ? 'article' : 'website' },
    twitter: { card: 'summary', title, description },
    appleWebApp: { title },
    robots: { index: true, follow: true },
  }
}
