import type { Metadata } from "next";
import "./globals.css";
import { AccentColorProvider } from "@/components/AccentColorProvider";
import { ServiceWorkerProvider } from "@/components/ServiceWorkerProvider";
import GlobalActivityTracker from "@/components/GlobalActivityTracker";
import DesktopBridge from "@/components/DesktopBridge";
import { StorageConfigProvider, type StorageProvider } from "@/components/StorageConfigProvider";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages } from "next-intl/server";
import { getConfiguredFaviconPath } from "@/lib/favicon-cache";
import { cookies, headers } from "next/headers";
import { AppDialogProvider } from "@/components/AppDialogProvider";
import { THEME_BOOTSTRAP_SCRIPT } from '@/lib/theme'
import { BRAND } from '@/lib/marketing/brand'
import { SupportWidgetMount } from '@/components/support/SupportWidgetMount'
import { isHelpPath } from '@/lib/help/messages'

// Force Node.js runtime across the app to allow use of Node APIs (e.g., crypto).
export const runtime = 'nodejs';

// Prevent caching to ensure fresh appearance settings on every request
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  // Resolve the admin's custom favicon (if any). When set, it overrides all
  // built-in icon entries so the browser uses the operator's branding.
  // When not set, fall back to the built-in /brand/icon.svg endpoint.
  const customFavicon = await getConfiguredFaviconPath()

  // 静态 ICO 始终在列，管理端上传的那枚（多为 SVG）跟在它后面。
  // 依据是 10-21 的生产日志全窗口：Googlebot-Image 10-15/10-17、Baiduspider 10-20 都取到了
  // `/api/branding/favicon`（200），而 **Bingbot 一次都没请求过图标**——它最认 `<link rel="icon">`
  // 指向的 ICO，SVG 是它最不认的格式。三条声明全指 SVG 时，等于对 Bing 没有图标可读。
  //
  // `?v=` 是刻意的：引擎与浏览器的图标缓存都按 **URL** 做键，同一个地址它取过一次就不再取。
  // 换版本号＝给它一个没见过的 URL，才会重新下载这张图（下次换图标时更新文件摘要）。
  const FAVICON_URL = '/favicon.ico?v=ebecfd67'
  const icons: Metadata['icons'] = {
    icon: [
      { url: FAVICON_URL, sizes: '16x16 32x32 48x48', type: 'image/x-icon' },
      ...(customFavicon
        ? [
            { url: customFavicon },
            // 光栅格式再给一份：有的抓取方只收 PNG，SVG 与 ICO 都不认。
            { url: '/brand/favicon-192.png?v=358aca28', sizes: '192x192', type: 'image/png' },
          ]
        : [
            { url: '/brand/icon.svg?v=b57787a9', sizes: 'any', type: 'image/svg+xml' },
            { url: '/brand/favicon-192.png?v=358aca28', sizes: '192x192', type: 'image/png' },
          ]),
    ],
    // iOS 只吃 PNG：这条此前指向 SVG 接口（10-17 台账 #62），换成仓库里那张 180×180。
    apple: [{ url: '/brand/apple-touch-icon.png?v=aa1f4559', sizes: '180x180', type: 'image/png' }],
    shortcut: FAVICON_URL,
  }

  return {
    title: { default: BRAND.tabTitle, template: BRAND.titleTemplate },
    description: BRAND.description,
    robots: { index: true, follow: true },
    // 挂在根 layout 是因为 Google 的资源型验证要求整站每页都带这枚 meta；它是公开的
    // （渲染在每页 <head>），不是凭据。去掉这行等于让 Search Console 的验证状态失效。
    verification: { google: 'jcbUCYdaa4CZ9pyjSOvZ5vQhZRC2tfHjwTarSqENXuo' },
    manifest: '/manifest.json',
    icons,
    // 只给百度看：告诉它这是自适应页，不必再找单独的移动版 URL。Google/Bing 忽略。
    // 子级 metadata 都没写 `other`，所以全站继承。`no-transform` 那条要 http-equiv 形态，
    // Metadata API 只会印 `name=`，所以放在下面 RootLayout 里直接写 <meta>。
    other: { 'applicable-device': 'pc,mobile' },
    appleWebApp: {
      capable: true,
      statusBarStyle: 'black-translucent',
      title: BRAND.zh,
    },
  }
}

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: '#111318',
  colorScheme: 'light dark',
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Resolve locale and storage settings server-side.
  const [locale, messages, requestHeaders, requestCookies] = await Promise.all([getLocale(), getMessages(), headers(), cookies()])
  const help = isHelpPath(requestHeaders.get('x-vidx-route-path') ?? '')
  // The help shell has its own localized copy. Pass only the shared dialog
  // labels so unrelated app messages never enter the public help HTML.
  const dialogKeys = new Set(['cancel', 'close', 'confirm', 'confirmationTitle', 'error', 'inputRequired', 'inputTitle', 'noticeTitle'])
  const clientMessages = help ? {
    common: Object.fromEntries(Object.entries(messages.common).filter(([key]) => dialogKeys.has(key))),
  } : messages
  const storageProvider = (process.env.STORAGE_PROVIDER === 's3' ? 's3' : 'local') as StorageProvider
  // src/proxy.ts publishes this request's CSP nonce; without it the pre-paint
  // theme script is blocked, and a saved dark/mint choice never survives reload.
  const cspNonce = requestHeaders.get('x-nonce') ?? undefined
  const cookieTheme = requestCookies.get('theme')?.value
  const ssrTheme = cookieTheme === 'light' || cookieTheme === 'mint' || cookieTheme === 'dark' ? cookieTheme : 'dark'

  return (
    <html
      lang={locale}
      className={ssrTheme === 'dark' ? 'dark' : undefined}
      data-theme={ssrTheme === 'mint' ? ssrTheme : undefined}
      suppressHydrationWarning
    >
      <body className="min-h-dvh overflow-x-clip font-sans flex flex-col">
        {/* 禁止百度移动搜索把页面转码成它自己的版式（转码页会丢掉 canonical 与 JSON-LD）。
            百度只认 http-equiv 形态；React 19 会把 <meta> 提升进 <head>。 */}
        <meta httpEquiv="Cache-Control" content="no-transform" />
        {/* 生产环境保留阻塞脚本；开发环境依赖 SSR theme Cookie + 客户端同步，避免 React 19 报 script 警告。 */}
        {process.env.NODE_ENV !== 'development' && (
          <script nonce={cspNonce} dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
        )}
        <NextIntlClientProvider messages={clientMessages}>
          <StorageConfigProvider provider={storageProvider}>
            <AppDialogProvider>
              <AccentColorProvider />
              <ServiceWorkerProvider />
              <DesktopBridge />
              <GlobalActivityTracker />
              <main className="flex-1 min-h-0 flex flex-col">{children}</main>
              <SupportWidgetMount />
            </AppDialogProvider>
          </StorageConfigProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
