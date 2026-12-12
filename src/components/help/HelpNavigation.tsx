'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ListTree } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { SharedHover } from '@/components/ui/SharedHover'
import { usePresence } from '@/hooks/usePresence'
import type { HelpSection, HelpSummary } from '@/lib/help/content'
import { HELP_CATEGORIES, helpMessages, helpPath, type HelpCategory, type HelpLocale } from '@/lib/help/messages'
import styles from './help.module.css'

type NavProps = { docs: HelpSummary[]; locale: HelpLocale; active: string; onClick?: () => void }

function ChapterGroup({ category, docs, locale, active, onClick }: NavProps & { category: HelpCategory }) {
  const [open, setOpen] = useState(true)
  const presence = usePresence(open)
  return <section className={styles.chapterGroup}>
    <button type="button" className={styles.chapterHeading} aria-expanded={open} onClick={() => setOpen(previous => !previous)}>
      {helpMessages[locale].categories[category]} <ChevronDown size={14} aria-hidden="true" />
    </button>
    {presence.mounted && <div className={styles.chapterContent} data-state={presence.state} aria-hidden={!open || undefined} inert={!open}>
      <div className="min-h-0 overflow-hidden">
        <SharedHover className={styles.chapterLinks} radius={5}>
          {docs.map(doc => <Link key={doc.slug} href={helpPath(doc.slug, locale)} data-hover-item=""
            data-hover-active={doc.slug === active ? 'true' : undefined}
            aria-current={doc.slug === active ? 'page' : undefined} onClick={onClick}>{doc.title}</Link>)}
        </SharedHover>
      </div>
    </div>}
  </section>
}

export function HelpChapterNav(props: NavProps) {
  return <nav aria-label={helpMessages[props.locale].contents} className={styles.chapterNav}>
    {HELP_CATEGORIES.map(category => <ChapterGroup {...props} key={category} category={category} docs={props.docs.filter(doc => doc.category === category)} />)}
  </nav>
}

export function HelpMobileNavigation(props: NavProps) {
  const [open, setOpen] = useState(false)
  const copy = helpMessages[props.locale]
  return <div className={styles.mobileDirectory}>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><button className={styles.mobileTrigger} type="button"><ListTree size={18} aria-hidden="true" /> {copy.contents}</button></DialogTrigger>
      <DialogContent aria-describedby={undefined} className={`${styles.mobileDrawer} translate-x-0 translate-y-0`}>
        <DialogTitle>{copy.contents}</DialogTitle>
        <HelpChapterNav {...props} onClick={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  </div>
}

export function HelpToc({ sections, locale }: { sections: HelpSection[]; locale: HelpLocale }) {
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    const headings = sections.flatMap(section => document.getElementById(section.id) ?? [])
    let raf = 0
    function update() {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const current = headings.findLast(heading => heading.getBoundingClientRect().top <= 150) || headings[0]
        setActive(current?.id ?? null)
      })
    }
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    update()
    return () => { cancelAnimationFrame(raf); window.removeEventListener('scroll', update); window.removeEventListener('resize', update) }
  }, [sections])
  return <nav aria-label={helpMessages[locale].onPage} className={styles.toc}>
    <p>{helpMessages[locale].onPage}</p>
    <ul>{sections.map(section => <li key={section.id}><a href={`#${encodeURIComponent(section.id)}`} aria-current={active === section.id ? 'location' : undefined}>{section.heading}</a></li>)}</ul>
  </nav>
}
