import { readPreference } from './optional-preferences'

export type ThemeChoice = 'light' | 'mint' | 'dark'

export const THEME_CHOICES: ThemeChoice[] = ['light', 'mint', 'dark']

/** Light themes that paint themselves from a `data-theme` block in globals.css. */
const THEMES_WITH_ATTRIBUTE: ThemeChoice[] = ['mint']

function isThemeChoice(value: unknown): value is ThemeChoice {
  return typeof value === 'string' && (THEME_CHOICES as string[]).includes(value)
}

export function readStoredTheme(): ThemeChoice | null {
  const saved = readPreference('theme')
  return isThemeChoice(saved) ? saved : null
}

/** The document element is the source of truth; the admin default lives in AccentColorProvider. */
export function readThemeFromDom(): ThemeChoice {
  const root = document.documentElement
  const attribute = root.getAttribute('data-theme')
  if (attribute === 'mint') return attribute
  return root.classList.contains('dark') ? 'dark' : 'light'
}

/** Site-wide default chosen by the admin; 'auto' follows the OS, unset defaults to dark. */
export function resolveDefaultTheme(defaultTheme: string | null | undefined): ThemeChoice {
  if (isThemeChoice(defaultTheme)) return defaultTheme
  if (defaultTheme === 'auto') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'dark'
}

export function applyThemeChoice(theme: ThemeChoice): void {
  const root = document.documentElement
  root.classList.toggle('dark', theme === 'dark')
  const meta = document.querySelector('meta[name="color-scheme"]')
  if (meta) meta.setAttribute('content', theme === 'dark' ? 'dark' : 'light')
  if (THEMES_WITH_ATTRIBUTE.includes(theme)) {
    root.setAttribute('data-theme', theme)
  } else {
    root.removeAttribute('data-theme')
  }
  try {
    document.cookie = 'theme=' + theme + '; path=/; max-age=31536000; SameSite=Lax'
  } catch {
    // A sandboxed document may only apply its theme in memory.
  }
}

/**
 * Runs before first paint so a saved theme never flashes the default one.
 * Deliberately mirrors resolveDefaultTheme + applyThemeChoice above: it cannot
 * import them, because it has to survive as a standalone inline script.
 */
export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{var t=localStorage.getItem('theme');if(t!=='light'&&t!=='mint'&&t!=='dark'){var d=localStorage.getItem('adminDefaultTheme');t=(d==='light'||d==='dark')?d:(d==='auto'?(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):'dark')}document.documentElement.classList.toggle('dark',t==='dark');if(t==='mint')document.documentElement.setAttribute('data-theme',t);else document.documentElement.removeAttribute('data-theme');document.cookie='theme='+t+'; path=/; max-age=31536000; SameSite=Lax';var m=document.querySelector('meta[name="color-scheme"]');if(m)m.setAttribute('content',t==='dark'?'dark':'light')}catch(e){}})();`
