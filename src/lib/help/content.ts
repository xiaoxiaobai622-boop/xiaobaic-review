import { BRAND } from '@/lib/marketing/brand'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { cache } from 'react'
import { z } from 'zod'
import { assertSubset, markdownHeadingId, renderBlocks, splitFrontmatter, toSections } from '@/lib/marketing/content'
import { HELP_CATEGORIES, helpMessages, type HelpLocale } from './messages'

const slugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const nonempty = z.string().trim().min(1)
const metaSchema = z.object({
  category: z.enum(HELP_CATEGORIES), slug: slugSchema, order: z.number().int().positive(),
  title: nonempty, seoTitle: nonempty, description: nonempty, h1: nonempty, updatedOn: z.iso.date(),
  sections: z.array(nonempty).min(1), related: z.array(slugSchema),
  videoEmbed: z.object({ title: nonempty, poster: z.literal('/api/help/tutorial/poster').optional() }).optional(),
  faq: z.array(z.object({ q: nonempty, a: nonempty })).optional(),
})

export type HelpSection = { id: string; heading: string }
export type HelpDoc = Omit<z.infer<typeof metaSchema>, 'sections'> & { sections: HelpSection[]; bodyHtml: string }
export type HelpSummary = Pick<HelpDoc, 'slug' | 'category' | 'title' | 'description' | 'updatedOn'>
export type HelpSearchEntry = Pick<HelpDoc, 'slug' | 'category' | 'title'> & {
  headings: Array<HelpSection & { text: string }>; plainTextExcerpt: string; faq: NonNullable<HelpDoc['faq']>
}
type Library = { docs: HelpDoc[]; index: HelpSearchEntry[] }
const productionCache = new Map<HelpLocale, Library>()

function plainText(body: string) {
  return body
    .replace(/<\/?kbd>|\[(?:!NOTE|!TIP|!WARNING)\]/g, '')
    .replace(/\[([^\]]+)\]\([^\n)]+\)/g, '$1')
    .replace(/^\s*(?:[>#-]+|\d+\.)\s*/gm, '')
    .replace(/[\x60*|]+/g, ' ').replace(/\s+/g, ' ').trim()
}

// Metadata and the page read the same catalog during a request. Reuse the
// parsed Markdown here while still reading the latest files on each dev request.
const readHelp = cache(function readHelp(locale: HelpLocale): Library {
  const cached = productionCache.get(locale)
  if (cached && process.env.NODE_ENV === 'production') return cached
  const dir = join(process.cwd(), 'content', 'help', ...(locale === 'zh' ? [] : [locale]))
  const items = readdirSync(dir).filter(file => file.endsWith('.md')).map(file => {
    const { meta, body, lineOffset } = splitFrontmatter(readFileSync(join(dir, file), 'utf8'), file)
    const parsed = metaSchema.safeParse(meta)
    if (!parsed.success) throw new Error(`${locale}/${file}: invalid help frontmatter\n${parsed.error.message}`)
    const data = parsed.data
    if (file !== `${data.category}--${data.slug}.md`) throw new Error(`${file}: category and slug must match its filename`)
    if ([data.title, data.seoTitle, data.description, data.h1].some(value => value.includes(BRAND.zh) || value.includes(BRAND.en) || /ViTransfer/i.test(value))) throw new Error(`${file}: reserved brand name in search metadata`)
    assertSubset(body, lineOffset, file, true)
    const sections = toSections(body, data.sections, file).map(({ heading, html }) => ({
      id: markdownHeadingId(heading), heading, text: plainText(html),
    }))
    if (new Set(sections.map(section => section.id)).size !== sections.length || sections.some(section => !section.id || section.id === 'faq')) {
      throw new Error(`${file}: section IDs must be valid and unique`)
    }
    const doc: HelpDoc = { ...data, sections: sections.map(({ id, heading }) => ({ id, heading })), bodyHtml: renderBlocks(body, helpMessages[locale]) }
    const entry: HelpSearchEntry = { slug: doc.slug, category: doc.category, title: doc.title, headings: sections,
      plainTextExcerpt: doc.description, faq: doc.faq ?? [] }
    return { doc, entry }
  }).sort((a, b) => a.doc.order - b.doc.order)

  const slugs = new Set(items.map(({ doc }) => doc.slug))
  if (slugs.size !== 12 || new Set(items.map(({ doc }) => doc.order)).size !== items.length || items.length !== 12) {
    throw new Error(`${locale}: help requires 12 distinct chapters and order values`)
  }
  for (const { doc } of items) {
    if (doc.related.some(slug => slug === doc.slug || !slugs.has(slug))) throw new Error(`${doc.slug}: invalid related chapter`)
  }
  const library = { docs: items.map(({ doc }) => doc), index: items.map(({ entry }) => entry) }
  if (locale !== 'zh' && readHelp('zh').docs.some(doc => !slugs.has(doc.slug))) throw new Error(`${locale}: translated chapters must follow the main catalog`)
  productionCache.set(locale, library)
  return library
})

export function loadHelp(locale: HelpLocale = 'zh'): Library {
  return readHelp(locale)
}
