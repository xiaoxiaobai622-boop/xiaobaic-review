import { notFound } from 'next/navigation'
import { JsonLd } from '@/components/marketing/JsonLd'
import HelpDocShell from '@/components/help/HelpDocShell'
import { loadHelp } from '@/lib/help/content'
import { helpLocale, helpMessages, helpPath, localeTags } from '@/lib/help/messages'
import { helpMetadata } from '@/lib/help/seo'
import { getSiteUrlFromRequest } from '@/lib/marketing/site-url'
import { tutorialMediaAvailable } from '@/lib/onboarding-tutorial-media'

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ lang?: string | string[] }> }

async function loadPage({ params, searchParams }: Props) {
  const [{ slug }, { lang }] = await Promise.all([params, searchParams])
  const locale = helpLocale(lang)
  const library = loadHelp(locale)
  const doc = library.docs.find(item => item.slug === slug)
  if (!doc) notFound()
  return { locale, doc, ...library }
}

export function generateStaticParams() {
  return loadHelp().docs.map(({ slug }) => ({ slug }))
}

export async function generateMetadata(props: Props) {
  const { doc, locale } = await loadPage(props)
  return helpMetadata(locale, doc.seoTitle, doc.description, doc.slug)
}

export default async function HelpPage(props: Props) {
  const { locale, doc, docs, index } = await loadPage(props)
  const [site, videoReady] = await Promise.all([getSiteUrlFromRequest(), doc.videoEmbed ? tutorialMediaAvailable() : false])
  const href = `${site}${helpPath(doc.slug, locale)}`
  return <>
    <JsonLd value={{ '@context': 'https://schema.org', '@graph': [
      { '@type': 'Article', headline: doc.seoTitle, description: doc.description, url: href, mainEntityOfPage: href,
        dateModified: doc.updatedOn, inLanguage: localeTags[locale] },
      { '@type': 'BreadcrumbList', itemListElement: [
        { '@type': 'ListItem', position: 1, name: helpMessages[locale].title, item: `${site}${helpPath(undefined, locale)}` },
        { '@type': 'ListItem', position: 2, name: doc.title, item: href },
      ] },
      ...(doc.faq?.length ? [{ '@type': 'FAQPage', mainEntity: doc.faq.map(item => ({
        '@type': 'Question', name: item.q, acceptedAnswer: { '@type': 'Answer', text: item.a },
      })) }] : []),
    ] }} />
    <HelpDocShell doc={doc} docs={docs.map(({ slug, category, title, description, updatedOn }) => ({ slug, category, title, description, updatedOn }))} index={index} locale={locale} videoReady={videoReady} />
  </>
}
