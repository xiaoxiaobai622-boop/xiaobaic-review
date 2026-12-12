'use client'

import Link from 'next/link'
import { ArrowUpRight, Search } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { HelpSearchEntry } from '@/lib/help/content'
import { helpMessages, helpPath, type HelpLocale } from '@/lib/help/messages'
import { usePresence } from '@/hooks/usePresence'
import motion from '@/components/ui/surface-motion.module.css'
import { SharedHover } from '@/components/ui/SharedHover'
import styles from './help.module.css'

type SearchResult = { slug: string; section: string; title: string; heading?: string; excerpt: string; score: number }

function findResults(index: HelpSearchEntry[], query: string): SearchResult[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  const matches = (text: string) => {
    const lowercase = text.toLowerCase()
    return terms.every(term => lowercase.includes(term))
  }
  const results: SearchResult[] = []
  for (const doc of index) {
    if (matches(doc.title)) results.push({ ...doc, section: '', excerpt: doc.plainTextExcerpt, score: 400 })
    else if (matches(doc.plainTextExcerpt)) results.push({ ...doc, section: '', excerpt: doc.plainTextExcerpt, score: 120 })
    for (const section of doc.headings) {
      const heading = matches(section.heading)
      if (heading || matches(`${section.heading} ${section.text}`)) results.push({
        slug: doc.slug, title: doc.title, section: section.id, heading: section.heading, excerpt: section.text,
        score: heading ? 300 : 100,
      })
    }
    const faq = doc.faq.find(item => matches(`${item.q} ${item.a}`))
    if (faq) results.push({ slug: doc.slug, title: doc.title, section: 'faq', heading: faq.q, excerpt: faq.a, score: 90 })
  }
  return results.sort((a, b) => b.score - a.score).slice(0, 12)
}

function highlighted(text: string, query: string): ReactNode {
  const terms = [...new Set(query.trim().split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!terms.length) return text
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return text.split(new RegExp(`(${escaped.join('|')})`, 'gi')).map((part, index) =>
    index % 2 ? <mark key={index}>{part}</mark> : part)
}

function excerptAround(text: string, query: string) {
  const term = query.split(/\s+/).find(term => term && text.toLowerCase().includes(term.toLowerCase()))
  const start = term ? Math.max(0, text.toLowerCase().indexOf(term.toLowerCase()) - 30) : 0
  const end = start + 155
  return `${start ? '…' : ''}${text.slice(start, end)}${text.length > end ? '…' : ''}`
}

export default function HelpSearch({ index, locale, featured = false }: {
  index: HelpSearchEntry[]
  locale: HelpLocale
  featured?: boolean
}) {
  const copy = helpMessages[locale]
  const id = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const visible = open && Boolean(query.trim())
  const presence = usePresence(visible, 125)
  const results = useMemo(() => findResults(index, query), [index, query])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat ||
          (event.target instanceof Element && event.target.closest('[role="dialog"]'))) return
      const typing = event.target instanceof Element && event.target.closest('input,select,textarea,[contenteditable]')
      if ((event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) ||
          (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey))) {
        event.preventDefault()
        inputRef.current?.focus()
        setOpen(true)
      }
    }
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !searchRef.current?.contains(event.target)) setOpen(false)
    }
    window.addEventListener('keydown', shortcut)
    document.addEventListener('pointerdown', dismissOutside)
    return () => {
      window.removeEventListener('keydown', shortcut)
      document.removeEventListener('pointerdown', dismissOutside)
    }
  }, [])

  return <div ref={searchRef} role="search" className={styles.searchGroup} data-featured={featured || undefined}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !visible || event.nativeEvent.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      inputRef.current?.focus()
      setOpen(false)
    }}>
    <div className={styles.searchAnchor}>
      <label className={styles.searchInput}>
        <Search size={19} aria-hidden="true" />
        <input ref={inputRef} type="search" maxLength={120} placeholder={copy.placeholder}
          aria-label={copy.search} aria-describedby={`${id}-hint`} aria-controls={presence.mounted ? `${id}-results` : undefined}
          aria-keyshortcuts="/ Meta+K Control+K" value={query}
          onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
          onChange={event => { setQuery(event.target.value); setOpen(true) }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || !query.trim() || !['ArrowDown', 'Enter'].includes(event.key)) return
            const first = visible ? resultsRef.current?.querySelector('a') : null
            if (!first) {
              if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) }
              return
            }
            event.preventDefault()
            if (event.key === 'Enter') first.click()
            else first.focus()
          }} />
        <kbd aria-hidden="true">/</kbd>
      </label>
      <span id={`${id}-hint`} className="sr-only">{copy.searchHint}</span>
      {presence.mounted && <div ref={resultsRef} id={`${id}-results`} data-help-search-results data-state={presence.state} data-side="bottom"
        className={`${styles.searchResults} ${motion.surface} ${motion.anchored}`}
        aria-hidden={!visible || undefined} inert={!visible}
        onKeyDown={event => {
          if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
          const links = Array.from(event.currentTarget.querySelectorAll('a'))
          const current = links.indexOf(document.activeElement as HTMLAnchorElement)
          if (current < 0) return
          event.preventDefault()
          if (current === 0 && event.key === 'ArrowUp') inputRef.current?.focus()
          else links[current + (event.key === 'ArrowUp' ? -1 : 1)]?.focus()
        }}>
        {results.length === 0 ? <p role="status" className={styles.emptySearch}>{copy.noResults}</p> :
          <SharedHover className="space-y-0.5" radius={7}>
            {results.map(result => <Link href={helpPath(result.slug, locale, result.section)} key={`${result.slug}#${result.section}`} data-hover-item=""
              className={styles.searchResult} onNavigate={() => { inputRef.current?.focus({ preventScroll: true }); setOpen(false) }}>
              <span><strong>{highlighted(result.title, query)}</strong>
                {result.heading && <span className={styles.resultHeading}>{highlighted(result.heading, query)}</span>}
                <span className={styles.resultExcerpt}>{highlighted(excerptAround(result.excerpt, query), query)}</span>
              </span>
              <ArrowUpRight size={16} aria-hidden="true" />
            </Link>)}
          </SharedHover>}
      </div>}
    </div>
    {featured && <div className={styles.quickTerms}>{copy.terms.map(term =>
      <button type="button" key={term} onClick={() => {
        setQuery(term)
        setOpen(true)
        inputRef.current?.focus()
      }}>{term}</button>)}</div>}
  </div>
}
