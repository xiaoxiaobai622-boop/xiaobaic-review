import { BRAND } from '@/lib/marketing/brand'

// Transparent product symbol. Keep the original brand colours in both themes.
const MARK_BODY = '<path d="M52 144L78 84" stroke="#16CFC0" stroke-width="22" stroke-linecap="round" fill="none"/><path d="M86 148L128 52" stroke="#1F9BFF" stroke-width="22" stroke-linecap="round" fill="none"/><path d="M128 144L150 94" stroke="#2342D9" stroke-width="22" stroke-linecap="round" fill="none"/><path d="M166 32 Q169.6 48.4 186 52 Q169.6 55.6 166 72 Q162.4 55.6 146 52 Q162.4 48.4 166 32 Z" fill="#2342D9"/>'

function renderMark(size: number, viewBox: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${viewBox}" role="img" aria-label="${BRAND.zh}">${MARK_BODY}</svg>`
}

export function buildLogoSvg(size: number): string {
  return renderMark(size, '30 15 164 164')
}

export function buildFaviconSvg(size: number): string {
  // Preserve the regular spacing for notification icons.
  return size <= 64 ? renderMark(size, '39 21 149 149') : buildLogoSvg(size)
}

/**
 * Storage keys for the branding images — declared once because the route that
 * writes a cache and the routes that invalidate it used to spell the names
 * separately and one of them drifted (10-08 audit item 8).
 */
export const LOGO_SOURCE_KEY = 'branding/logo.svg'
/** Rasterised copy of the operator's uploaded SVG, kept in the same store. */
export const LOGO_PNG_KEY = 'branding/logo.png'

/**
 * 图标与标志接口回的是运营上传的 SVG，而 `src/proxy.ts:131` 的 matcher 把 `/api` 整段排除在
 * 中间件之外 ⇒ 全站那套安全头一个都落不到它们身上。`nosniff` 挡住"被当成 HTML 解释"，
 * 文档级 CSP 挡住这份 SVG 被人直接打开时拉任何外部子资源或执行脚本（上传时已过 DOMPurify，
 * 这里是第二道）。当作 `<img src>` 用时这两个头不影响渲染。
 */
export const SVG_RESPONSE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
} as const
