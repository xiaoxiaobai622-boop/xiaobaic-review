import { LegalDoc } from '@/components/LegalDoc'
import { getSiteUrlFromRequest } from '@/lib/marketing/site-url'
import { BrandLd } from '@/components/marketing/BrandLd'

import type { Metadata } from 'next'
import { JsonLd } from '@/components/marketing/JsonLd'
import { BRAND, pageTitle } from '@/lib/marketing/brand'

const TITLE = pageTitle('隐私政策：个人信息收集、使用与保护', BRAND.zh)
const DESCRIPTION = `${BRAND.zh}隐私政策：说明平台收集的账号信息、上传内容、设备与日志信息，用于登录验证、视频转码与审片协作、安全防护和服务改进；数据存储于中国大陆服务器，您可查询、更正、删除个人信息或申请注销账号，我们会在 30 日内答复。政策同时说明 Cookie 用途、未成年人保护与更新方式。`

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSiteUrlFromRequest()
  const url = `${site}/privacy`
  return {
    metadataBase: new URL(site),
    title: { absolute: TITLE },
    description: DESCRIPTION,
    alternates: { canonical: url },
    openGraph: {
      title: TITLE,
      description: DESCRIPTION,
      url,
      type: 'website',
      locale: 'zh_CN',
      siteName: BRAND.zh,
      images: [{ url: `${site}${BRAND.ogImage}`, width: 1200, height: 630, alt: BRAND.zh }],
    },
  }
}

export default async function PrivacyPage() {
  const site = await getSiteUrlFromRequest()
  const url = `${site}/privacy`
  return (
    <>
      <BrandLd />
      <JsonLd value={{
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        '@id': `${url}#webpage`,
        url,
        name: TITLE,
        description: DESCRIPTION,
        inLanguage: 'zh-CN',
        isPartOf: { '@type': 'WebSite', '@id': `${site}/#website`, url: site, name: BRAND.zh },
      }} />
    <LegalDoc
      title="隐私政策"
      updatedAt="2026年10月4日"
      intro={`${BRAND.zh}平台（vidx.cn）重视您的个人信息保护。本政策说明我们在您使用平台服务时如何收集、使用、存储和保护您的个人信息。`}
      sections={[
        {
          heading: '一、我们收集的信息',
          paragraphs: [
            '账号信息：注册或登录时，我们可能收集您的手机号、密码、微信昵称、微信头像及微信开放平台标识。密码只保存为不可逆摘要，我们无法还原出您的原密码。',
            '服务信息：您上传的视频、图片、文档、批注、评论，以及项目名称、团队成员和团队设置等信息。',
            '设备与日志信息：设备型号、操作系统版本、网络类型、IP 地址、访问时间及必要的页面操作记录，用于保障账号安全和排查问题。',
          ],
        },
        {
          heading: '二、信息使用目的',
          paragraphs: [
            '用于账号注册、登录验证和身份识别。',
            '用于提供素材收录、视频上传与转码、播放、审片、批注、版本管理、团队协作和分享链接等服务。',
            '用于发送短信验证码、消息通知和服务提醒。',
            '用于保障账号与内容安全，防止欺诈、滥用和非法内容传播。',
            '用于改进产品体验和界面功能。',
          ],
        },
        {
          heading: '三、信息共享与第三方服务',
          paragraphs: [
            '我们不会出售您的个人信息。',
            '为提供核心服务，我们可能向以下类型的第三方提供必要数据：腾讯云（服务器、数据库、对象存储和内容分发）、微信开放平台（微信登录）、短信服务商（发送验证码）。',
            '上述第三方仅在服务所需范围内处理数据，并受相关协议和法律约束。',
          ],
        },
        {
          heading: '四、信息存储与期限',
          paragraphs: [
            '您的数据存储于中国大陆的服务器（腾讯云）。',
            '我们仅在提供服务所必需的期限内保留个人信息；法律法规另有要求的，从其规定。',
            '您注销账号后，除法律法规要求必须保留的数据外，我们会删除或匿名化处理您的个人信息。',
          ],
        },
        {
          heading: '五、您的权利',
          paragraphs: [
            '您可以查看和更正个人资料、头像、手机号等账号信息。',
            '您可以通过工作区侧栏的「提交反馈」申请注销账号或撤回已授予的授权。',
            '您可以通过工作区侧栏的「提交反馈」提出查询、更正、删除个人信息的请求，我们会在 30 日内处理并答复。',
          ],
        },
        {
          heading: '六、Cookie 与本地存储',
          paragraphs: [
            '为保持登录状态和保存偏好设置，我们会在您的设备上保存必要的登录令牌和本地配置。',
          ],
        },
        {
          heading: '七、未成年人保护',
          paragraphs: [
            '本平台主要面向成年人。未成年人使用本平台应在监护人指导下进行，并取得监护人的同意。',
          ],
        },
        {
          heading: '八、政策更新',
          paragraphs: [
            '本政策可能根据法律法规或业务变化进行更新，更新后的政策会在页面公示。',
          ],
        },
        {
          heading: '九、联系我们',
          paragraphs: [
            '如您对本政策有任何疑问、意见或投诉，可通过工作区侧栏的「提交反馈」与我们联系，我们会在同一入口回复；涉及个人信息的请求按第五条约定的 30 日内处理并答复。',
          ],
        },
      ]}
      related={[
        { href: '/features', label: '了解在线审片功能总览' },
        { href: '/guides', label: '阅读在线审片指南：选工具、跑流程、交付给客户' },
      ]}
    />
    </>
  )
}
