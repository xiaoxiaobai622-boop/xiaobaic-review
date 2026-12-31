import BrandWordmark from '@/components/BrandWordmark'
import type { Metadata } from 'next'
import Link from 'next/link'
import { headers } from 'next/headers'
import { getSiteUrlFromRequest } from '@/lib/marketing/site-url'
import { BRAND } from '@/lib/marketing/brand'
import { BrandLd } from '@/components/marketing/BrandLd'
import BeianPolice from '@/components/BeianPolice'
import { isHelpPath } from '@/lib/help/messages'

/**
 * 营销路由的 metadata 基座：绝对 URL 只在 `(marketing)` 内取（根 layout 每请求都跑，
 * `getSiteUrl()` 在那儿抛错等于全站 500）。`robots` 与根一样要 `index` + `follow` 两个都写
 * ——子级 metadata 是整体替换，不是深合并。
 */
export async function generateMetadata(): Promise<Metadata> {
  const site = await getSiteUrlFromRequest()
  return {
    metadataBase: new URL(site),
    openGraph: {
      type: 'website',
      siteName: BRAND.zh,
      locale: 'zh_CN',
      url: site,
      images: [{ url: BRAND.ogImage, width: 1200, height: 630, alt: BRAND.zh }],
    },
    twitter: { card: 'summary_large_image', title: BRAND.zh, images: [BRAND.ogImage] },
    robots: { index: true, follow: true },
  }
}

/**
 * 页内版式：`(marketing)` 下的页面仍然套在根 layout 里（根 layout 有一堆 provider 和
 * `force-dynamic`），所以这里的 header/footer 是页内的，不碰 `<html>`/`<body>`，
 * 也不额外开 `<main>`（根 layout 已经有）。视觉语言照 `src/components/LegalDoc.tsx`。
 */
export default async function MarketingLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const path = (await headers()).get('x-vidx-route-path') ?? ''
  const help = isHelpPath(path)
  // Crossing the help boundary reloads route-specific metadata and messages.
  const SiteLink = help ? 'a' : Link
  const HelpLink = help ? Link : 'a'
  return (
    <div className="flex min-h-dvh flex-col bg-[#f4f5f7] text-[#171a20]">
      {!help && <BrandLd />}
      <header className="border-b border-[#dfe2e7] bg-white">
        <div className="mx-auto flex min-h-16 w-full max-w-3xl flex-wrap items-center justify-between gap-x-5 gap-y-3 px-5 py-4">
          <SiteLink href="/" className="flex items-center gap-2 whitespace-nowrap text-[15px] font-semibold">
            <BrandWordmark className="h-auto w-[120px] text-black" />
            {help && <span>使用手册</span>}
          </SiteLink>
          <nav className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-[#6f7580]">
            <SiteLink href="/features" className="hover:text-[#171a20]">功能</SiteLink>
            <SiteLink href="/compare" className="hover:text-[#171a20]">对比</SiteLink>
            <SiteLink href="/guides" className="hover:text-[#171a20]">指南</SiteLink>
            <HelpLink href="/help" className="hover:text-[#171a20]">帮助</HelpLink>
            <SiteLink href="/whats-new" className="hover:text-[#171a20]">产品更新</SiteLink>
            <SiteLink href="/news/beta" className="hover:text-[#171a20]">套餐说明</SiteLink>
            <SiteLink href="/" className="hover:text-[#171a20]">返回首页</SiteLink>
          </nav>
        </div>
      </header>

      <div className="flex-1">{children}</div>

      <footer className="border-t border-[#dfe2e7] bg-white">
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-5 text-xs text-[#8b919b]">
          <span className="whitespace-nowrap">{help ? BRAND.legalName : BRAND.zh}</span>
          <nav className="flex flex-wrap items-center gap-3">
            <SiteLink href="/privacy" className="hover:text-[#171a20]">隐私政策</SiteLink>
            <SiteLink href="/terms" className="hover:text-[#171a20]">服务条款</SiteLink>
            <a href="https://beian.miit.gov.cn" target="_blank" rel="noopener noreferrer" className="hover:text-[#171a20]">
              {BRAND.icpNumber}
            </a>
            <BeianPolice className="hover:text-[#171a20]" />
          </nav>
        </div>
      </footer>
    </div>
  )
}
