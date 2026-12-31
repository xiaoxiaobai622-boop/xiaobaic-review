/**
 * 品牌常量单一来源。
 *
 * 后续正式更名时，除修改本文件中的 `ZH` / `EN` 外，需同步检查并更新以下静态文件：
 * - `public/manifest.json`
 * - `public/platform.webmanifest`
 * - `src/locales/{zh,en,de,nl}.json`
 * - `public/og/brand-1200x630.png`
 * - `public/icon.svg`、`public/icons/*.svg` 的无障碍标签
 * - 更新分享封面版本号及 Service Worker 缓存版本
 */
const ZH = '一帧一画'
const EN = 'FrameReview'
// Join title segments without rewriting punctuation inside user-provided names.
export function pageTitle(...parts: string[]): string {
  return parts.join('_')
}

const HOME_TITLE = pageTitle(ZH, '在线视频审片与逐帧批注协作平台')

export const BRAND = {
  zh: ZH,
  en: EN,
  platform: `${ZH}运营后台`,
  ogImage: '/og/brand-1200x630.png?v=2f5027db',
  tabTitle: HOME_TITLE,
  homeTitle: HOME_TITLE,
  titleTemplate: pageTitle('%s', ZH),
  description: `${ZH}是面向影视团队的在线审片、版本管理与素材收录平台`,
  icpNumber: '桂ICP备2026022852号-1',
  /**
   * 首页 meta description 的长版。百度结果页摘要约 78 个汉字、Google 约 150 字符，
   * 原来那句 27 字只占了三分之一的位置。每个短语都对得上线上页面原文：
   * 「客户不注册也能看片留言」= 首页「审阅与批注」板块；「内测期间免费」= 首页横幅。
   * 不写价格、套餐、试用（内测期首页口径）。
   */
  homeDescription:
    `面向影视团队的在线视频审片与批注协作平台（${ZH} ${EN}）：意见锚定帧号与时间码，支持画笔圈画、多版本同步对比与带密码有效期的审片链接，客户不注册也能看片留言。上传、审片、改版、定稿与素材回传都在浏览器里完成，新团队默认使用免费版，企业版可联系客服开通。`,
  /**
   * 搜索词表。Google 不读 `keywords`，百度与 360 仍把它当弱信号；同一张表也喂给
   * `SoftwareApplication.keywords`，让回答引擎把品牌和这些品类词连起来。
   * 只放产品真有的能力与真实对比对象，不堆不相干的热词。
   */
  keywords: [
    '视频审片',
    '在线审片',
    '审片平台',
    '视频批注',
    '逐帧批注',
    '视频审阅',
    '影视后期协作',
    '审片链接',
    '视频版本管理',
    '短剧审片',
    '多集视频审片',
    '视频版本对比',
    '样片防泄密',
    '宣传片审片',
    '广告片审片',
    'Frame.io 替代',
    '分秒帧替代',
  ],
  /** 运营主体，与页脚、套餐说明、ICP 备案主体一致。 */
  legalName: '南宁轻创社科技有限公司',
} as const

/** 仅用于平台品牌设置的展示，兼容已有配置，保留自定义公司名。 */
export function displayBrand(configured: string | null | undefined, locale: string = 'zh') {
  if (configured?.trim() && !['逐帧审阅', '逐帧審閱', '逐幀審閱'].includes(configured.trim())) return configured
  return locale === 'zh' ? BRAND.zh : BRAND.en
}

/** 静态分享预览只使用公开品牌信息，避免泄露受保护项目的名称或封面。 */
const SHARE_TITLE = pageTitle(ZH, '不负每一帧热爱')
export const SHARE_METADATA = {
  title: { absolute: SHARE_TITLE },
  description: BRAND.description,
  openGraph: {
    siteName: ZH,
    title: SHARE_TITLE,
    description: BRAND.description,
    images: [{ url: BRAND.ogImage, width: 1200, height: 630, alt: ZH }],
  },
  twitter: { card: 'summary_large_image' as const, title: SHARE_TITLE, description: BRAND.description, images: [BRAND.ogImage] },
}

/**
 * 「这个功能有没有」以 `content/marketing/` 的功能页为准；这张表里每一条都在那三篇或首页原文里出现过。
 * `BrandLd` 的 `featureList` 与 `/llms.txt` 的「可直接引用的事实」共用这一张表。
 * 回答引擎被问「有哪些审片工具支持 X」时，读的就是 `featureList` 这类可枚举字段。
 */
export const BRAND_FEATURES = [
  '逐帧批注：意见锚定在帧号与时间码上，支持 29.97 / 59.94 丢帧计时',
  '画笔、箭头、矩形与文字圈画，同一条批注',
  '同名素材再传自动成为下一版，两版并排或叠加同步对比',
  '审片链接单独设置密码、有效期与打开次数上限',
  '看片、留言、下载三项权限按链接单独开关，通过由有管理权限的团队成员在对应版本确认',
  '客户不注册即可看片并按时间码留言',
  '收录链接：让摄影师、后期或客户回传原片进入项目',
  '项目阶段、成员角色、截止日期与日历订阅',
] as const
