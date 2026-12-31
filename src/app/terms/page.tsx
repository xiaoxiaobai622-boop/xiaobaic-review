import { LegalDoc } from '@/components/LegalDoc'
import { getSiteUrlFromRequest } from '@/lib/marketing/site-url'
import { BrandLd } from '@/components/marketing/BrandLd'

import type { Metadata } from 'next'
import { JsonLd } from '@/components/marketing/JsonLd'
import { BRAND, pageTitle } from '@/lib/marketing/brand'

const TITLE = pageTitle('用户服务协议：账号、内容与服务责任', BRAND.zh)
const DESCRIPTION = `${BRAND.zh}用户服务协议：说明账号注册与登录、上传内容的权利与责任、审片链接与分享权限的使用规则、知识产权归属、服务变更与终止条件。继续使用平台即表示同意本协议与隐私政策；注销请求会在 30 日内处理并答复，重要变更提前公示，并附个人信息保护与免责声明。`

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSiteUrlFromRequest()
  const url = `${site}/terms`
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

export default async function TermsPage() {
  const site = await getSiteUrlFromRequest()
  const url = `${site}/terms`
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
      title="用户服务协议"
      updatedAt="2026年10月4日"
      intro={`欢迎使用${BRAND.zh}平台（vidx.cn）。在使用本平台前，请仔细阅读本协议。您通过微信、手机号等方式登录或注册并使用本平台服务，即表示您已阅读并同意本协议及《隐私政策》。`}
      sections={[
        {
          heading: '一、账号注册与登录',
          paragraphs: [
            '您可以使用手机号或微信账号登录本平台。未注册的手机号在完成验证后会为您自动创建账号。',
            '您应当保证提供的手机号、昵称等信息真实、合法、有效，并对账号下的全部行为负责。',
            '账号仅限本人使用，不得出借、转让、出售或恶意注册账号。',
          ],
        },
        {
          heading: '二、服务内容',
          paragraphs: [
            '本平台提供素材收录、视频上传与转码、审片、批注、版本管理、团队协作、分享链接等服务。',
            '上述服务用于合法的视频创作、审阅和交付场景，您不得将平台用于其他非法用途。',
          ],
        },
        {
          heading: '三、用户行为规范',
          paragraphs: [
            '您不得上传、发布或传播违反法律法规、侵犯他人知识产权或隐私、包含色情、暴力、赌博、诈骗等违法或不良信息的内容。',
            '您不得利用本平台从事批量注册、恶意刷量、干扰系统运行、攻击服务器、侵害他人账号等行为。',
            '如您违反本规范，本平台有权视情况暂停或终止为您提供服务，并依法保留追究责任的权利。',
          ],
        },
        {
          heading: '四、内容与知识产权',
          paragraphs: [
            '您上传的视频、图片、文档、批注等内容的知识产权仍归您或相应权利人所有。',
            '为向您提供存储、转码、播放、分享和审片等服务，您授权本平台在服务所必需的范围内处理、存储和传输上述内容。',
            '本平台的名称、标识、界面设计、软件及相关文档等知识产权归平台运营者所有。',
          ],
        },
        {
          heading: '五、个人信息保护',
          paragraphs: [
            '本平台会按照《隐私政策》收集和使用您的个人信息。请在使用服务前仔细阅读《隐私政策》。',
          ],
        },
        {
          heading: '六、服务变更与终止',
          paragraphs: [
            '本平台可能根据运营需要调整、暂停或停止部分功能，重要变更会通过页面公告等方式提前通知。',
            '您可以通过工作区侧栏的「提交反馈」申请注销账号。注销后，相关个人信息将按照《隐私政策》的规定处理，我们会在 30 日内处理并答复。',
          ],
        },
        {
          heading: '七、免责声明',
          paragraphs: [
            '因不可抗力、网络故障、第三方服务异常或您的设备原因导致的服务中断或损失，本平台在法律法规允许的范围内不承担相应责任。',
            '分享链接由项目创建人设置，获得链接的人可以查看对应内容，请谨慎分享包含敏感信息的项目。',
          ],
        },
        {
          heading: '八、协议更新与联系我们',
          paragraphs: [
            '本平台可根据法律法规变化或业务调整更新本协议，更新后的协议会在页面公示。',
            '如您对本协议有任何疑问，可通过工作区侧栏的「提交反馈」与我们联系，我们会在同一入口回复。',
          ],
        },
      ]}
      related={[
        { href: '/features', label: '查看视频审片功能总览' },
        { href: '/guides', label: '了解在线审片流程与工具选型' },
      ]}
    />
    </>
  )
}
