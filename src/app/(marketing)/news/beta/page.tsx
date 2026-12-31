import { BrandText } from '@/components/BrandText'
import type { Metadata } from 'next'
import Link from 'next/link'
import { BRAND, pageTitle } from '@/lib/marketing/brand'
import { getSiteUrlFromRequest } from '@/lib/marketing/site-url'
import { JsonLd } from '@/components/marketing/JsonLd'
import MarketingCta from '@/components/marketing/MarketingCta'

const DESCRIPTION = `${BRAND.zh}按团队提供免费版和企业版。免费版支持 720P 逐帧审阅、分享和公开批注。企业版支持 1080P、原画质、下载和内部评论。`
const INTRO = '新建团队默认使用免费版。需要高清审阅、原画质、下载或内部评论时，请在团队管理的「套餐与权益」中联系客服开通企业版。'
const UPDATED_ON = '2026-12-27'
const FAQ = [
  { q: '免费版可以做什么？', a: '可以用 720P 逐帧审阅、对比版本、分享审片链接、发表公开评论和画面批注。' },
  { q: '可以同时加入不同版本的团队吗？', a: '可以。审阅和下载权限取决于素材所属团队、项目角色和分享设置。' },
  { q: '如何开通企业版？', a: '在团队管理的「套餐与权益」中选择「联系客服开通」。客服确认后由平台管理员开通。' },
]

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSiteUrlFromRequest()
  const url = `${site}/news/beta`
  return {
    title: { absolute: pageTitle(BRAND.zh, '套餐说明') },
    description: DESCRIPTION,
    alternates: { canonical: url },
    openGraph: {
      type: 'article',
      title: pageTitle(BRAND.zh, '套餐说明'),
      description: DESCRIPTION,
      url,
      publishedTime: '2026-10-20',
      modifiedTime: UPDATED_ON,
      images: [{ url: BRAND.ogImage, width: 1200, height: 630, alt: BRAND.zh }],
    },
    robots: { index: true, follow: true },
  }
}

export default async function BetaAnnouncementPage() {
  const site = await getSiteUrlFromRequest()
  const url = `${site}/news/beta`

  return (
    <article className="mx-auto w-full max-w-3xl px-5 py-10 sm:py-14">
      <div className="rounded-lg border border-[#dfe2e7] bg-white px-6 py-8 sm:px-10 sm:py-12">
        <header>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded bg-[#eef3ff] px-2 py-1 text-[11px] font-semibold tracking-[0.08em] text-[#245fe7]">
              套餐说明
            </span>
            <span className="text-[11px] font-medium tracking-[0.16em] text-[#6f7580]">PLANS</span>
          </div>

          <h1 className="mt-5 text-balance text-3xl font-bold leading-snug text-[#171a20] sm:text-4xl">
            <span className="whitespace-nowrap">{BRAND.zh}</span>免费版与企业版
          </h1>

          <p className="mt-5 max-w-2xl text-base leading-8 text-[#3f4550] sm:text-[17px]">
            {INTRO} 感谢每一位参与和支持<BrandText />的用户。
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-[#6f7580]">
            <time dateTime="2026-10-20">2026 年 10 月 20 日</time>
            <span aria-hidden="true">·</span>
            <span>南宁轻创社科技有限公司</span>
          </div>
        </header>

        <div className="mt-10 space-y-10 text-[15px] leading-8 text-[#3f4550]">
          <section aria-labelledby="beta-quota">
            <h2 id="beta-quota" className="text-lg font-semibold text-[#171a20]">新团队默认额度</h2>
            <dl className="mt-4 grid grid-cols-2 divide-x divide-[#dfe2e7] rounded-lg bg-[#f6f8fc] px-4 py-4 sm:px-6 sm:py-5">
              <div className="pr-4 sm:pr-6">
                <dt className="text-xs text-[#6f7580]">存储空间</dt>
                <dd className="mt-1 text-2xl font-semibold tracking-tight text-[#171a20]">10 GB</dd>
              </div>
              <div className="pl-4 sm:pl-6">
                <dt className="text-xs text-[#6f7580]">团队席位（最多）</dt>
                <dd className="mt-1 text-2xl font-semibold tracking-tight text-[#171a20]">5 人</dd>
              </div>
            </dl>
          </section>

          <section aria-labelledby="beta-more">
            <h2 id="beta-more" className="text-lg font-semibold text-[#171a20]">额度不够怎么办？</h2>
            <p className="mt-3">
              如需调整容量或席位，请在工作区联系客服。开通企业版后原有配额保持不变。
            </p>
          </section>

          <section aria-labelledby="beta-together">
            <h2 id="beta-together" className="text-lg font-semibold text-[#171a20]">已有团队的权益</h2>
            <p className="mt-3">
              本次名单内的内测团队获赠两个月企业版，按北京时间计算两个自然月。到期未开通正式企业版的团队回到免费版，停止赠送的高清审阅、下载和内部评论功能。原有席位、容量不变，独立人工授权和有效付费权益按原期限保留。起止时间可在团队管理的「套餐与权益」查看。新建团队默认使用免费版，同一成员加入的其他团队不共享赠期。
            </p>
          </section>

          <section aria-labelledby="beta-faq">
            <h2 id="beta-faq" className="text-lg font-semibold text-[#171a20]">常见问题</h2>
            <dl className="mt-4 space-y-4">
              {FAQ.map(({ q, a }) => <div key={q}><dt className="font-medium">{q}</dt><dd className="mt-1">{a}</dd></div>)}
            </dl>
          </section>
          <p className="text-sm text-[#6f7580]">更新于 <time dateTime={UPDATED_ON}>{UPDATED_ON}</time>。</p>

          <p className="border-t border-[#eef0f3] pt-6">
            感谢每一位参与和支持<BrandText />的用户。<br />
            <strong className="font-semibold text-[#171a20]"><BrandText />，与每一帧共同进步。</strong>
          </p>
        </div>

        <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
          <MarketingCta href="/login" label="免费开始" />
          <Link href="/" className="text-sm text-[#6f7580] transition-colors hover:text-[#171a20]">
            返回首页
          </Link>
        </div>

        <JsonLd
          value={{
            '@context': 'https://schema.org',
            '@type': 'Article',
            '@id': `${url}#article`,
            headline: `${BRAND.zh}免费版与企业版`,
            name: `${BRAND.zh}套餐说明`,
            description: DESCRIPTION,
            inLanguage: 'zh-CN',
            datePublished: '2026-10-20',
            dateModified: UPDATED_ON,
            author: { '@id': `${site}/#organization` },
            publisher: { '@id': `${site}/#organization` },
            mainEntityOfPage: { '@type': 'WebPage', '@id': url },
            url,
          }}
        />
        <JsonLd value={{
          '@context': 'https://schema.org',
          '@type': 'FAQPage',
          '@id': `${url}#faq`,
          mainEntity: FAQ.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
        }} />
        <JsonLd
          value={{
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: BRAND.zh, item: site },
              { '@type': 'ListItem', position: 2, name: '套餐说明', item: url },
            ],
          }}
        />
      </div>
    </article>
  )
}
