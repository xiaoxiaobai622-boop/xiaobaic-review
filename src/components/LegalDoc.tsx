import BrandWordmark from '@/components/BrandWordmark'
import { BrandText } from '@/components/BrandText'
import Link from 'next/link'
import BeianPolice from '@/components/BeianPolice'
import { BRAND } from '@/lib/marketing/brand'

type LegalSection = {
  heading: string
  paragraphs: string[]
}

type RelatedLink = { href: string; label: string }

export function LegalDoc({
  title,
  updatedAt,
  intro,
  sections,
  related = [],
}: {
  title: string
  updatedAt: string
  intro: string
  sections: LegalSection[]
  related?: RelatedLink[]
}) {
  return (
    <div className="min-h-dvh bg-[#f4f5f7] text-[#171a20]">
      <header className="border-b border-[#dfe2e7] bg-white">
        <div className="mx-auto flex h-16 w-full max-w-3xl items-center justify-between px-5">
          <Link href="/">
            <BrandWordmark className="h-auto w-[120px] text-black" />
          </Link>
          <Link href="/" className="text-sm text-[#6f7580] hover:text-[#171a20]">返回首页</Link>
        </div>
      </header>

      <div className="mx-auto w-full max-w-3xl px-5 py-10 sm:py-14">
        <p className="text-xs font-semibold text-[#245fe7]">Legal</p>
        <h1 className="mt-3 text-3xl font-bold sm:text-4xl">{title}</h1>
        <p className="mt-3 text-sm text-[#6f7580]">更新日期：{updatedAt}</p>
        <p className="mt-6 text-[15px] leading-7 text-[#3f4550]"><BrandText>{intro}</BrandText></p>

        <div className="mt-10 space-y-9">
          {sections.map((section) => (
            <section key={section.heading}>
              <h2 className="text-lg font-semibold">{section.heading}</h2>
              <div className="mt-3 space-y-3">
                {section.paragraphs.map((paragraph) => (
                  <p key={paragraph} className="text-[15px] leading-7 text-[#3f4550]"><BrandText>{paragraph}</BrandText></p>
                ))}
              </div>
            </section>
          ))}
        </div>

        {related.length > 0 && (
          <nav aria-label="相关页面" className="mt-10 border-t border-[#dfe2e7] pt-5">
            <p className="text-sm font-semibold">继续了解</p>
            <ul className="mt-3 space-y-2">
              {related.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className="text-[15px] text-[#245fe7] underline underline-offset-2">
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>

      <footer className="border-t border-[#dfe2e7] bg-white">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4 px-5 py-5 text-xs text-[#8b919b]">
          <span className="shrink-0 whitespace-nowrap">{BRAND.zh}</span>
          <div className="flex items-center gap-4">
            <a href="https://beian.miit.gov.cn" target="_blank" rel="noopener noreferrer">
              {BRAND.icpNumber}
            </a>
            <BeianPolice />
          </div>
        </div>
      </footer>
    </div>
  )
}
