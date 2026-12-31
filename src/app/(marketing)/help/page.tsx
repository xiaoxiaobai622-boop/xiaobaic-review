import { BrandText } from '@/components/BrandText'
import Link from 'next/link'
import { ArrowRight, BookOpen, ChevronRight, CircleHelp, Clapperboard, PlayCircle, Users } from 'lucide-react'
import { JsonLd } from '@/components/marketing/JsonLd'
import { SharedHover } from '@/components/ui/SharedHover'
import HelpSearch from '@/components/help/HelpSearch'
import { HelpLanguageLinks, HelpSupport } from '@/components/help/HelpDocShell'
import styles from '@/components/help/help.module.css'
import { loadHelp } from '@/lib/help/content'
import { HELP_CATEGORIES, helpLocale, helpMessages, helpPath, localeTags } from '@/lib/help/messages'
import { helpMetadata } from '@/lib/help/seo'
import { tutorialMediaAvailable } from '@/lib/onboarding-tutorial-media'
import { getSiteUrlFromRequest } from '@/lib/marketing/site-url'

type Props = { searchParams: Promise<{ lang?: string | string[] }> }
const icons = { 'getting-started': BookOpen, studio: Clapperboard, 'client-review': Users, faq: CircleHelp }

export async function generateMetadata({ searchParams }: Props) {
  const locale = helpLocale((await searchParams).lang)
  return helpMetadata(locale, helpMessages[locale].head, helpMessages[locale].description)
}

export default async function HelpIndex({ searchParams }: Props) {
  const locale = helpLocale((await searchParams).lang)
  const copy = helpMessages[locale]
  const { docs, index } = loadHelp(locale)
  const [ready, site] = await Promise.all([tutorialMediaAvailable(), getSiteUrlFromRequest()])
  const faq = docs.find(doc => doc.slug === 'troubleshooting-and-faq')?.faq ?? []
  return <div className={styles.portal} lang={localeTags[locale]}>
    <JsonLd value={{ '@context': 'https://schema.org', '@type': 'CollectionPage', name: copy.head, description: copy.description,
      url: `${site}${helpPath(undefined, locale)}`, inLanguage: localeTags[locale], mainEntity: { '@type': 'ItemList',
        itemListElement: docs.map((doc, index) => ({ '@type': 'ListItem', position: index + 1, name: doc.title, url: `${site}${helpPath(doc.slug, locale)}` })) },
    }} />
    <HelpLanguageLinks locale={locale} />
    <header className={styles.hero}>
      <h1>{copy.head}</h1>
      <p>{copy.description}</p>
      <HelpSearch index={index} locale={locale} featured />
    </header>
    <section className={styles.tutorial}>
      <div><h2>{copy.quick}</h2><p>{copy.quickDetail}</p>
        <Link className={styles.primaryLink} href={helpPath('quickstart', locale, ready ? 'tutorial' : undefined)}>
          {ready ? <PlayCircle size={19} aria-hidden="true" /> : <ArrowRight size={19} aria-hidden="true" />}{ready ? copy.video : copy.quick}
        </Link>
      </div>
      {ready && (
        // eslint-disable-next-line @next/next/no-img-element -- served from the verified shared tutorial cover.
        <img src="/api/help/tutorial/poster" width={1024} height={576} alt="" />
      )}
    </section>
    <div className={styles.portalGrid}>
      {HELP_CATEGORIES.map(category => {
        const Icon = icons[category]
        return <section key={category} className={styles.category}>
          <h2><Icon size={19} aria-hidden="true" />{copy.categories[category]}</h2>
          <SharedHover className={styles.categoryList} radius={6}>
            {docs.filter(doc => doc.category === category).map(doc => <Link key={doc.slug} href={helpPath(doc.slug, locale)} data-hover-item="">
              {doc.title}<ChevronRight size={16} aria-hidden="true" />
            </Link>)}
          </SharedHover>
        </section>
      })}
    </div>
    {faq.length > 0 && <section className={styles.portalFaq}><h2>{copy.faq}</h2>
      {faq.map(item => <Link key={item.q} href={helpPath('troubleshooting-and-faq', locale, 'faq')}><BrandText>{item.q}</BrandText></Link>)}
    </section>}
    <HelpSupport locale={locale} />
  </div>
}
