import { BrandText } from '@/components/BrandText'
import TutorialVideo from './TutorialVideo'
import { tutorialPlayback } from '@/lib/playback-rendition'
import { onboardingTutorial } from '@/lib/onboarding-tutorial-manifest'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, ChevronRight } from 'lucide-react'
import { MarkdownBody } from '@/components/marketing/MarkdownBody'
import type { HelpDoc, HelpSearchEntry, HelpSummary } from '@/lib/help/content'
import { HELP_LOCALES, helpMessages, helpPath, languageNames, localeTags, type HelpLocale } from '@/lib/help/messages'
import HelpSearch from './HelpSearch'
import HelpSupportButton from './HelpSupportButton'
import { HelpChapterNav, HelpMobileNavigation, HelpToc } from './HelpNavigation'
import styles from './help.module.css'

export function HelpLanguageLinks({ locale, slug }: { locale: HelpLocale; slug?: string }) {
  return <nav aria-label={helpMessages[locale].language} className={styles.languages}>
    {HELP_LOCALES.map(lang => <Link key={lang} hrefLang={localeTags[lang]} lang={localeTags[lang]} href={helpPath(slug, lang)} aria-current={lang === locale ? 'true' : undefined}>{languageNames[lang]}</Link>)}
  </nav>
}

export function HelpSupport({ locale }: { locale: HelpLocale }) {
  const copy = helpMessages[locale]
  return <div id="support" className={styles.support}>
    <p>{copy.supportTitle}</p>
    <HelpSupportButton label={copy.support} />
  </div>
}

export default function HelpDocShell({ doc, docs, index, locale, videoReady }: {
  doc: HelpDoc
  docs: HelpSummary[]
  index: HelpSearchEntry[]
  locale: HelpLocale
  videoReady: boolean
}) {
  const copy = helpMessages[locale]
  const position = docs.findIndex(item => item.slug === doc.slug)
  const revision = onboardingTutorial && tutorialPlayback(onboardingTutorial)?.revision
  const toc = doc.faq?.length ? [...doc.sections, { id: 'faq', heading: copy.faq }] : doc.sections
  const adjacent = [
    { doc: docs[position - 1], label: copy.previous, icon: ArrowLeft },
    { doc: docs[position + 1], label: copy.next, icon: ArrowRight },
  ]
  return <div className={styles.readingPage} lang={localeTags[locale]}>
    <div className={styles.readerBar}>
      <div className={styles.readerBarInner}>
        <nav aria-label={copy.title} className={styles.breadcrumb}>
          <Link href={helpPath(undefined, locale)}>{copy.title}</Link>
          <ChevronRight size={14} aria-hidden="true" />
          <span>{copy.categories[doc.category]}</span>
          <ChevronRight size={14} aria-hidden="true" className={styles.crumbTail} />
          <span aria-current="page" className={styles.crumbTail}>{doc.title}</span>
        </nav>
        <HelpLanguageLinks locale={locale} slug={doc.slug} />
      </div>
    </div>
    <div className={styles.readerGrid}>
      <aside className={styles.readerNavigation}>
        <HelpSearch index={index} locale={locale} />
        <div className={styles.directory}><HelpChapterNav docs={docs} locale={locale} active={doc.slug} /></div>
        <div className={styles.mobileControls}><HelpMobileNavigation docs={docs} locale={locale} active={doc.slug} /></div>
      </aside>
      <article className={styles.article}>
        <header className={styles.articleHeader}>
          <h1>{doc.h1}</h1>
          <p>{doc.description}</p>
          <div>{copy.updated} <time dateTime={doc.updatedOn}>{new Intl.DateTimeFormat(localeTags[locale], { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(doc.updatedOn))}</time></div>
        </header>
        {doc.videoEmbed && videoReady && revision && <figure className={styles.tutorialVideo} id="tutorial">
          <TutorialVideo key={revision} revision={revision} title={doc.videoEmbed.title}
            poster={doc.videoEmbed.poster ?? '/api/help/tutorial/poster'} />
          <figcaption><BrandText>{doc.videoEmbed.title}</BrandText></figcaption>
        </figure>}
        <div className={styles.prose}><MarkdownBody html={doc.bodyHtml} /></div>
        {doc.faq?.length ? <section className={styles.docFaq} id="faq">
          <h2>{copy.faq}</h2>
          <dl>{doc.faq.map(item => <div key={item.q}><dt><BrandText>{item.q}</BrandText></dt><dd><BrandText>{item.a}</BrandText></dd></div>)}</dl>
        </section> : null}
        {doc.related.length > 0 && <section className={styles.related}><h2>{copy.related}</h2><ul>
          {doc.related.map(slug => {
            const item = docs.find(candidate => candidate.slug === slug)
            return item ? <li key={slug}><Link href={helpPath(slug, locale)}>{item.title}<ChevronRight size={16} aria-hidden="true" /></Link></li> : null
          })}
        </ul></section>}
        <nav className={styles.pagination} aria-label={copy.contents}>
          {adjacent.map(({ doc, label, icon: Icon }) => doc && <Link key={doc.slug} href={helpPath(doc.slug, locale)}>
            <Icon size={17} aria-hidden="true" /><span><small>{label}</small>{doc.title}</span>
          </Link>)}
        </nav>
        <HelpSupport locale={locale} />
      </article>
      <aside className={styles.outline}><HelpToc sections={toc} locale={locale} /></aside>
    </div>
  </div>
}
