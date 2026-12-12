export const HELP_LOCALES = ['zh', 'en', 'de', 'nl'] as const
export type HelpLocale = (typeof HELP_LOCALES)[number]
export const HELP_CATEGORIES = ['getting-started', 'studio', 'client-review', 'faq'] as const
export type HelpCategory = (typeof HELP_CATEGORIES)[number]
export const languageNames = { zh: '简体中文', en: 'English', de: 'Deutsch', nl: 'Nederlands' }
export const localeTags = { zh: 'zh-CN', en: 'en', de: 'de', nl: 'nl' }

export function isHelpPath(path: string) {
  return path === '/help' || path.startsWith('/help/')
}

export function helpLocale(value: string | string[] | undefined): HelpLocale {
  return HELP_LOCALES.find(locale => locale === value) ?? 'zh'
}

export function helpPath(slug?: string, locale: HelpLocale = 'zh', section?: string) {
  return `/help${slug ? `/${slug}` : ''}${locale === 'zh' ? '' : `?lang=${locale}`}${section ? `#${encodeURIComponent(section)}` : ''}`
}

export const helpMessages = {
  zh: {
    title: '帮助中心', head: '在线视频审片与团队协作使用手册',
    description: '查找视频审片、照片批注、团队协作、分享和文件交付的操作步骤。',
    search: '搜索手册', placeholder: '搜索照片批注、分享密码或上传问题', searchHint: '输入关键词查看匹配章节。',
    noResults: '没有找到匹配的章节。试试更短的关键词。', contents: '章节目录', onPage: '本页内容',
    updated: '更新于', related: '相关文档', previous: '上一篇', next: '下一篇', support: '联系在线客服',
    supportTitle: '还有问题？', quick: '两分钟快速上手', quickDetail: '从上传第一个素材到分享审阅和定稿交付。',
    video: '播放教程', faq: '常见问题', language: '手册语言', close: '关闭',
    callouts: { NOTE: '说明', TIP: '提示', WARNING: '注意' },
    categories: { 'getting-started': '快速上手', studio: '团队制作方', 'client-review': '外部审阅客户', faq: '常见问题与排障' },
    terms: ['画笔', 'RAW', '分享密码', '403'],
  },
  en: {
    title: 'Help center', head: 'Online video review and team collaboration guide',
    description: 'Find step-by-step instructions for video review, photo annotations, teamwork, sharing, and file delivery.',
    search: 'Search the guide', placeholder: 'Search photo annotations, passwords, or uploads', searchHint: 'Enter a search term to find a section.',
    noResults: 'No matching sections. Try a shorter search term.', contents: 'Chapters', onPage: 'On this page',
    updated: 'Updated', related: 'Related guides', previous: 'Previous', next: 'Next', support: 'Contact support',
    supportTitle: 'Still need help?', quick: 'Two-minute quickstart', quickDetail: 'Upload your first file, invite reviewers, and deliver the approved version.',
    video: 'Play the tutorial', faq: 'Frequently asked questions', language: 'Guide language', close: 'Close',
    callouts: { NOTE: 'Note', TIP: 'Tip', WARNING: 'Warning' },
    categories: { 'getting-started': 'Getting started', studio: 'Production teams', 'client-review': 'Client review', faq: 'Troubleshooting' },
    terms: ['drawing', 'RAW', 'password', '403'],
  },
  de: {
    title: 'Hilfe', head: 'Handbuch für Online-Videoprüfung und Teamarbeit',
    description: 'Anleitungen für Videoprüfung, Fotoanmerkungen, Zusammenarbeit, Freigaben und Dateilieferung.',
    search: 'Handbuch durchsuchen', placeholder: 'Fotoanmerkungen, Passwörter oder Uploads suchen', searchHint: 'Geben Sie einen Suchbegriff ein.',
    noResults: 'Keine passenden Abschnitte. Versuchen Sie einen kürzeren Suchbegriff.', contents: 'Kapitel', onPage: 'Auf dieser Seite',
    updated: 'Aktualisiert am', related: 'Verwandte Anleitungen', previous: 'Zurück', next: 'Weiter', support: 'Support kontaktieren',
    supportTitle: 'Benötigen Sie Hilfe?', quick: 'Schnelleinstieg in zwei Minuten', quickDetail: 'Laden Sie Material hoch, holen Sie Feedback ein und übergeben Sie die freigegebene Version.',
    video: 'Tutorial abspielen', faq: 'Häufig gestellte Fragen', language: 'Sprache des Handbuchs', close: 'Schließen',
    callouts: { NOTE: 'Hinweis', TIP: 'Tipp', WARNING: 'Achtung' },
    categories: { 'getting-started': 'Erste Schritte', studio: 'Produktionsteams', 'client-review': 'Kundenprüfung', faq: 'Fehlerbehebung' },
    terms: ['Zeichnen', 'RAW', 'Passwort', '403'],
  },
  nl: {
    title: 'Helpcentrum', head: 'Handleiding voor online videobeoordeling en samenwerking',
    description: 'Stapsgewijze hulp bij videobeoordeling, fotoannotaties, samenwerking, delen en het leveren van bestanden.',
    search: 'Zoek in de handleiding', placeholder: 'Zoek fotoannotaties, wachtwoorden of uploads', searchHint: 'Voer een zoekterm in om een sectie te vinden.',
    noResults: 'Geen passende secties. Probeer een kortere zoekterm.', contents: 'Hoofdstukken', onPage: 'Op deze pagina',
    updated: 'Bijgewerkt op', related: 'Verwante handleidingen', previous: 'Vorige', next: 'Volgende', support: 'Contact met support',
    supportTitle: 'Nog hulp nodig?', quick: 'Snel aan de slag in twee minuten', quickDetail: 'Upload je eerste bestand, vraag om feedback en lever de goedgekeurde versie.',
    video: 'Speel de uitleg af', faq: 'Veelgestelde vragen', language: 'Taal van de handleiding', close: 'Sluiten',
    callouts: { NOTE: 'Opmerking', TIP: 'Tip', WARNING: 'Waarschuwing' },
    categories: { 'getting-started': 'Aan de slag', studio: 'Productieteams', 'client-review': 'Klantbeoordeling', faq: 'Problemen oplossen' },
    terms: ['tekenen', 'RAW', 'wachtwoord', '403'],
  },
} as const
