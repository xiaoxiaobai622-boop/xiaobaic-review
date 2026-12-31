'use client'

import { BrandText } from '@/components/BrandText'
import Link from 'next/link'
import Image from 'next/image'
import {
  MessageSquareText, Layers3, UploadCloud, ShieldCheck, ChevronDown, PenLine, CheckCircle2,
  History, Link2, MousePointerClick, ArrowRight, Eye, Download, KeyRound, CalendarClock, Hash,
  FolderTree, CalendarDays, Users, Clock3, ListChecks,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { apiFetch } from '@/lib/api-client'
import LightMist from '@/components/LightMist'
import BeianPolice from '@/components/BeianPolice'
import { BRAND } from '@/lib/marketing/brand'
import { HOME_HERO_VIDEO_URL } from '@/lib/public-media'
import styles from './home.module.css'

/** 新团队从免费版开始。 */
const FREE_CTA = '免费开始'

/**
 * 数据背书占位：对标 frame.io 每个功能板块配「提速 2.9 倍 / 修改减少 31%」这类第三方数据。
 * 我们没有可核实的数据，所以不编造——数组为空时整条不渲染。拿到真实使用数据后，
 * 在这里补 { value: '…', label: '…', source: '…' }，样式（proofStrip）已就位。
 */
type ProofStat = { value: string; label: string; source?: string }
const proofStats: ProofStat[] = []

const platformProps = [
  { icon: UploadCloud, title: '素材收录', href: '#collect', detail: '摄影师、后期或客户顺着收录链接传回原片，先进收件箱，你确认后接成新版本。' },
  { icon: MessageSquareText, title: '审阅与批注', href: '#review', detail: '意见锚定在帧号与时间码上，画笔、箭头指到哪一块，改哪里一清二楚。' },
  { icon: Layers3, title: '版本管理', href: '#versions', detail: '意见跟着版本走，两版并排或叠加同步对比，通过与定稿全程留痕。' },
  { icon: ShieldCheck, title: '分享与交付', href: '#share', detail: '链接单独设密码、有效期与次数上限，到期自动失效，权限按条勾选。' },
]

const reviewPoints = [
  { icon: PenLine, title: '逐帧落点', detail: '时间码精确到帧，29.97 / 59.94 丢帧计时，上一帧下一帧逐步排查。' },
  { icon: MessageSquareText, title: '画笔圈画', detail: '画笔、箭头、矩形和文字是同一条批注，圈住的画面换设备也在原地。' },
  { icon: CheckCircle2, title: '回复与解决', detail: '批注下接着讨论，逐条标记解决；客户不注册也能留言。' },
]

const versionPoints = [
  { icon: History, title: '自动成版本', detail: '同名素材再传就是下一版，带着上传者和时间，不用手动管理。' },
  { icon: Layers3, title: '意见跟版本走', detail: 'v2 上提的意见不会漂到 v3 头上，翻旧版看到的是旧版那套意见。' },
  { icon: CheckCircle2, title: '通过即定稿', detail: '点通过的那一版就是定稿，再传新版本重新走流程，老版本不受影响。' },
]

const sharePoints = [
  { icon: ShieldCheck, title: '密码与有效期', detail: '每条链接单独设密码、到期时间、打开次数上限，到期自动失效。' },
  { icon: Link2, title: '权限按条勾选', detail: '看、留言、下载按链接单独控制；版本通过由有管理权限的团队成员确认。' },
  { icon: MousePointerClick, title: '谁打开过有记录', detail: '每次访问都有据可查，客户顺着同一条链接还能把原片回传。' },
]

const sharePerms = [
  { icon: Eye, label: '看片', note: '不注册也能看' },
  { icon: MessageSquareText, label: '留言', note: '批注落在帧上' },
  { icon: Download, label: '下载', note: '单独放行原片' },
  { icon: CheckCircle2, label: '点通过', note: '通过即为定稿' },
  { icon: KeyRound, label: '访问密码', note: '按链接单独设置' },
  { icon: CalendarClock, label: '到期时间', note: '过期自动失效' },
  { icon: Hash, label: '打开次数上限', note: '用完即停' },
]

// 收录链接传文件要求上传人在站点上有登录账号（见 api/share/[token]/project-uploads 的 401 分支）；
// 看片与留言才是免注册。文案以代码为准，别写成「不用开账号」。
const collectPoints = [
  { icon: UploadCloud, title: '一条链接收片', detail: '把收录链接发给摄影师、后期或客户，对方登录后直接上传，网络断了接着传。' },
  { icon: Layers3, title: '先进收件箱', detail: '传回来的文件先停在收件箱，你确认后选「覆盖为新版本」，不会顶掉现有片子。' },
  { icon: History, title: '谁传的都有据', detail: '每个版本带着上传者和时间；删除的内容进回收站，保留 7 天内可恢复。' },
]

const teamPoints = [
  { icon: Users, title: '成员分角色', detail: '负责人、管理员、成员三档；用邀请链接拉人进团队，链接带有效期。' },
  { icon: FolderTree, title: '项目进文件夹', detail: '文件夹最多嵌套 5 层，拖进去归类；删文件夹，里面的项目不会被删。' },
  { icon: CalendarDays, title: '截止日期上日历', detail: '日历和甘特图两种看法，还能订阅到 Google、Outlook 或 Apple 日历。' },
]

const reviewStages = [
  { icon: Clock3, label: '待审阅', note: '项目已创建' },
  { icon: Eye, label: '审阅中', note: '成员看片、提批注' },
  { icon: ListChecks, label: '意见汇总完毕', note: '准备确认终版' },
  { icon: CheckCircle2, label: '通过', note: '可进入交付' },
]

const steps = [
  { num: '第一步', title: '传片建项目', detail: '把片子拖进项目，或发一条收录链接让客户自己回传。' },
  { num: '第二步', title: '发审片链接', detail: '客户不注册，密码一输就能看；意见直接落在帧和时间码上。' },
  { num: '第三步', title: '迭代到定稿', detail: '改完重传就是下一版，批注逐条解决，点通过即为定稿。' },
]

const footerGroups = [
  {
    title: '产品',
    links: [
      { href: '#platform', label: '平台能力' },
      { href: '#review', label: '逐帧批注' },
      { href: '#versions', label: '版本与定稿' },
      { href: '#share', label: '分享与交付' },
      { href: '#collect', label: '素材收录' },
      { href: '#team', label: '团队协作' },
    ],
  },
  {
    title: '功能详解',
    links: [
      { href: '/features', label: '功能总览' },
      { href: '/features/frame-comments', label: '逐帧批注' },
      { href: '/features/versions', label: '版本记录' },
      { href: '/features/share-link', label: '审片链接' },
      { href: '/features/review-workflow', label: '审片完整流程' },
      { href: '/whats-new', label: '产品更新' },
    ],
  },
  {
    title: '怎么选',
    links: [
      { href: '/guides', label: '审片指南' },
      { href: '/guides/short-drama-episode-review', label: '短剧多集审片' },
      { href: '/compare', label: '对比总览' },
      { href: '/compare/frame-io', label: '对比 Frame.io' },
      { href: '/compare/fenzhen', label: '对比分秒帧' },
      { href: '/compare/netdisk-wechat', label: '对比网盘加微信' },
    ],
  },
  {
    title: '开始使用',
    links: [
      { href: '/login', label: '登录' },
      { href: '/studio/projects', label: '进入工作台' },
      { href: '/terms', label: '服务条款' },
      { href: '/privacy', label: '隐私政策' },
    ],
  },
]


function PointColumns({ items }: { items: { icon: typeof History; title: string; detail: string; href?: string }[] }) {
  return (
    <div className={styles.pointCols}>
      {items.map(({ icon: Icon, title, detail, href }) => {
        const body = (
          <>
            <Icon size={22} strokeWidth={1.6} className={styles.pointIcon} />
            <h3>{title}</h3>
            <p>{detail}</p>
          </>
        )
        // 卡片整张可点，跳到对应章节（对标 frame.io 平台总览卡片）
        return href
          ? <a className={styles.pointCol} href={href} key={title}>{body}</a>
          : <div className={styles.pointCol} key={title}>{body}</div>
      })}
    </div>
  )
}

/** 数据背书条：有真实数据就渲染；没有时只在开发环境显示虚线占位，生产构建一个字节都不出。 */
const SHOW_PROOF_SLOT = process.env.NODE_ENV !== 'production'

function ProofStrip() {
  if (proofStats.length === 0 && !SHOW_PROOF_SLOT) return null
  const cells: ProofStat[] = proofStats.length > 0
    ? proofStats
    : [0, 1, 2].map(() => ({ value: '— —', label: '数据位：使用数据补齐前，这一格只在开发环境显示' }))
  return (
    <ul className={styles.proofStrip} aria-label="使用数据">
      {cells.map((stat, i) => (
        <li className={`${styles.proofCell} ${proofStats.length === 0 ? styles.proofSlot : ''}`} key={`${stat.value}-${i}`}>
          <span className={styles.proofValue}>{stat.value}</span>
          <span className={styles.proofLabel}>{stat.label}</span>
          {stat.source && <span className={styles.proofSource}>{stat.source}</span>}
        </li>
      ))}
    </ul>
  )
}

/**
 * 玻璃弧线装饰（对标 frame.io 各板块背后那组青紫描边的同心弧）。纯 SVG，没有位图也没有 WebGL：
 * dome = 底部升起的三层半圆（板块收尾、CTA），bowl = 竖向叠放的三枚椭圆碗口（引文板块）。
 * 每条线都是「虚化的粗描边 + 一根细亮线」，弧内一层紫色柔光；颜色只用青→蓝→紫一条渐变。
 */
function GlassArcs({ variant }: { variant: 'dome' | 'bowl' }) {
  const uid = useId().replace(/:/g, '')
  const stroke = `url(#${uid}-s)`
  const glow = `url(#${uid}-b)`
  const defs = (
    <defs>
      <linearGradient id={`${uid}-s`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#5fd0d8" />
        <stop offset="0.5" stopColor="#7b8cff" />
        <stop offset="1" stopColor="#a36bff" />
      </linearGradient>
      <radialGradient id={`${uid}-f`} cx="50%" cy="100%" r="75%">
        <stop offset="0" stopColor="#7a50d2" stopOpacity="0.5" />
        <stop offset="1" stopColor="#7a50d2" stopOpacity="0" />
      </radialGradient>
      <filter id={`${uid}-b`} x="-10%" y="-10%" width="120%" height="120%">
        <feGaussianBlur stdDeviation="8" />
      </filter>
    </defs>
  )

  /* 动效全在 CSS 里（home.module.css 的 arc* 类）：每层弧各自「呼吸」（缩放+上下漂），
     柔光填充明暗起伏，再有一段亮线沿弧描边扫过。三层用不同时长/延迟，永远不同相。
     滚出视口就暂停（arcPaused），省 GPU；prefers-reduced-motion 下整体静止。 */
  const svgRef = useRef<SVGSVGElement>(null)
  const [onScreen, setOnScreen] = useState(false)
  useEffect(() => {
    const el = svgRef.current
    if (!el || typeof IntersectionObserver === 'undefined') { setOnScreen(true); return }
    const io = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting), { rootMargin: '120px' })
    io.observe(el)
    return () => io.disconnect()
  }, [])
  const svgClass = `${styles.arcSvg} ${onScreen ? '' : styles.arcPaused}`

  if (variant === 'dome') {
    const arcs = [
      'M20 600 A580 580 0 0 1 1180 600',
      'M160 600 A440 440 0 0 1 1040 600',
      'M300 600 A300 300 0 0 1 900 600',
    ]
    return (
      <svg ref={svgRef} className={svgClass} viewBox="0 0 1200 600" preserveAspectRatio="xMidYMax meet" aria-hidden="true" focusable="false">
        {defs}
        <path className={styles.arcFill} d={`${arcs[0]} Z`} fill={`url(#${uid}-f)`} />
        {arcs.map((d, i) => (
          <g key={d} className={`${styles.arcDome} ${styles[`arcD${i}` as 'arcD0']}`} opacity={1 - i * 0.12}>
            <path className={styles.arcGlow} d={d} fill="none" stroke={stroke} strokeWidth="10" filter={glow} />
            <path d={d} fill="none" stroke={stroke} strokeWidth="1.6" />
            <path className={styles.arcSweep} d={d} pathLength={1} fill="none" stroke="#e9eeff" strokeWidth="2.6" strokeLinecap="round" />
          </g>
        ))}
      </svg>
    )
  }

  const bowls = [180, 300, 420]
  return (
    <svg ref={svgRef} className={svgClass} viewBox="0 0 800 700" preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
      {defs}
      <ellipse className={styles.arcFill} cx="400" cy="420" rx="340" ry="140" fill={`url(#${uid}-f)`} />
      {bowls.map((cy, i) => (
        <g key={cy} className={`${styles.arcBowl} ${styles[`arcB${i}` as 'arcB0']}`} opacity={1 - i * 0.15}>
          <ellipse className={styles.arcGlow} cx="400" cy={cy} rx="340" ry="140" fill="none" stroke={stroke} strokeWidth="10" filter={glow} />
          <ellipse cx="400" cy={cy} rx="340" ry="140" fill="none" stroke={stroke} strokeWidth="1.5" />
          <ellipse className={styles.arcSweep} cx="400" cy={cy} rx="340" ry="140" pathLength={1} fill="none" stroke="#e9eeff" strokeWidth="2.4" strokeLinecap="round" />
        </g>
      ))}
    </svg>
  )
}

function TickList({ items }: { items: { icon: typeof History; title: string; detail: string }[] }) {
  return (
    <ul className={styles.tickList}>
      {items.map(({ icon: Icon, title, detail }) => (
        <li className={styles.tickItem} key={title}>
          <Icon size={18} strokeWidth={1.7} className={styles.tickIcon} aria-hidden="true" />
          <div>
            <h4>{title}</h4>
            <p>{detail}</p>
          </div>
        </li>
      ))}
    </ul>
  )
}

export default function HomeClient() {
  const [user, setUser] = useState<{ id: string; name?: string | null; email?: string; phone?: string | null } | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [stuck, setStuck] = useState(false)
  const shotRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    document.documentElement.classList.add('no-scrollbar')
    return () => document.documentElement.classList.remove('no-scrollbar')
  }, [])

  // 导航粘顶后再压一层模糊背板：首屏要的是通栏黑底，滚动后要能压住下面的内容
  useEffect(() => {
    const onScroll = () => setStuck(window.scrollY > 8)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  // 滚动浮现：进入视口的区块淡入上移（尊重系统减少动效设置）
  useEffect(() => {
    const els = Array.from(document.querySelectorAll(`.${styles.reveal}`))
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
      els.forEach((el) => el.classList.add(styles.revealOn))
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add(styles.revealOn)
            io.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.12, rootMargin: '0px 0px -6% 0px' }
    )
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])

  // 首屏那段是产品录屏：只有真在视口里才放，滚走就停（浏览器不会替装饰性循环踩刹车）；
  // 系统要求减少动效时干脆不播，停在 poster 那一帧——autoplay 属性不吃系统设置，只能自己判。
  useEffect(() => {
    const v = shotRef.current
    if (!v) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    let onScreen = true
    const sync = () => {
      if (mq.matches || !onScreen) v.pause()
      else void v.play().catch(() => null)
    }
    const io = new IntersectionObserver(
      ([entry]) => { onScreen = entry.isIntersecting; sync() },
      { threshold: 0.2 }
    )
    io.observe(v)
    mq.addEventListener('change', sync)
    sync()
    return () => { io.disconnect(); mq.removeEventListener('change', sync) }
  }, [])

  useEffect(() => {
    let cancelled = false
    apiFetch('/api/auth/session', { cache: 'no-store' })
      .then(async (response) => {
        if (cancelled) return
        if (response.ok) {
          const data = await response.json()
          if (data.authenticated && data.user) setUser(data.user)
        }
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setAuthChecked(true) })
    return () => { cancelled = true }
  }, [])

  const dashboardHref = user ? '/studio/projects' : '/login'
  const primaryCtaLabel = user ? '进入工作台' : FREE_CTA

  // 三个下拉此前只靠 CSS 的 :hover / :focus-within 展开——鼠标和键盘都行，触屏点不动
  // （10-17 实测：对触发器发真实 click，面板仍是 visibility:hidden）。这里补一条点击支路，
  // 并把展开状态用 aria-expanded 说出来；hover 仍归 CSS 管，两条互不影响。
  const [openNav, setOpenNav] = useState<'features' | 'compare' | 'resources' | null>(null)
  useEffect(() => {
    if (!openNav) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest(`.${styles.navItem}`)) setOpenNav(null)
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpenNav(null) }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [openNav])

  const navToggle = (key: 'features' | 'compare' | 'resources') => () =>
    setOpenNav((current) => (current === key ? null : key))

  return (
    <div className={styles.page}>
      <div className={styles.heroZone}>
        <div className={styles.mistWrap} aria-hidden="true">
          <LightMist />
        </div>

        <div className={styles.promoBar}>
          <span>免费版支持 720P 逐帧审阅、画面批注与分享</span>
          <Link href={dashboardHref}>{user ? '进入工作台' : '免费开始'} <ArrowRight size={12} strokeWidth={2} /></Link>
        </div>

        <header className={`${styles.header} ${stuck ? styles.headerStuck : ''}`}>
          <div className={styles.headerInner}>
            <Link className={styles.brand} href="/" aria-label={`${BRAND.zh}首页`}>
              <span className={styles.brandMark}><Image src="/brand/logo.png" alt="" width={26} height={26} loading="eager" /></span>
              <span className="whitespace-nowrap">{BRAND.zh}</span>
            </Link>
            <nav className={styles.headerNav} aria-label="页面导航">
              <div className={styles.navItem} data-open={openNav === 'features'}>
                <button className={styles.navBtn} type="button" aria-haspopup="true" aria-expanded={openNav === 'features'} aria-controls="home-drop-features" onClick={navToggle('features')}>功能 <ChevronDown size={13} strokeWidth={2} /></button>
                <div className={styles.navDrop} id="home-drop-features">
                  <a href="#review">逐帧批注</a>
                  <a href="#versions">版本与定稿</a>
                  <a href="#share">分享与交付</a>
                  <a href="#collect">素材收录</a>
                  <a href="#team">团队协作</a>
                  <Link href="/features">功能总览</Link>
                </div>
              </div>
              <div className={styles.navItem} data-open={openNav === 'compare'}>
                <button className={styles.navBtn} type="button" aria-haspopup="true" aria-expanded={openNav === 'compare'} aria-controls="home-drop-compare" onClick={navToggle('compare')}>怎么选 <ChevronDown size={13} strokeWidth={2} /></button>
                <div className={styles.navDrop} id="home-drop-compare">
                  <Link href="/compare">对比总览</Link>
                  <Link href="/guides">审片选型指南</Link>
                  <Link href="/guides/short-drama-episode-review">短剧多集审片</Link>
                  <Link href="/compare/frame-io">对比 Frame.io</Link>
                  <Link href="/compare/fenzhen">对比分秒帧</Link>
                  <Link href="/compare/netdisk-wechat">对比网盘加微信</Link>
                </div>
              </div>
              <div className={styles.navItem} data-open={openNav === 'resources'}>
                <button className={styles.navBtn} type="button" aria-haspopup="true" aria-expanded={openNav === 'resources'} aria-controls="home-drop-resources" onClick={navToggle('resources')}>资源 <ChevronDown size={13} strokeWidth={2} /></button>
                <div className={styles.navDrop} id="home-drop-resources">
                  <Link href="/whats-new">产品更新</Link>
                  <Link href="/news/beta">套餐说明</Link>
                  {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- Help serves its own document shell and client messages. */}
                  <a href="/help">帮助文档</a>
                  <a href="#workflow">使用流程</a>
                  <Link href="/terms">服务条款</Link>
                  <Link href="/privacy">隐私政策</Link>
                </div>
              </div>
            </nav>
            <div className={styles.headerRight}>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- Help serves its own document shell and client messages. */}
              <a className={styles.headerLink} href="/help#support">联系我们</a>
              {authChecked && !user && (
                <Link className={styles.loginLink} href="/login">登录</Link>
              )}
              <Link className={styles.pillPrimary} href={dashboardHref}>{primaryCtaLabel}</Link>
            </div>
          </div>
        </header>

        <section className={styles.hero}>
          <div className={styles.heroCopy}>
            <span className={styles.betaBadge}><i aria-hidden="true" />免费版 · 企业版</span>
            <h1>在线视频审片，<br />让意见落在画面上。</h1>
            <p>
              <BrandText />是面向影视团队的在线视频审片平台：上传素材、逐帧批注、管理版本、安全交付，
              全部在同一条时间轴上完成。免费版支持 720P 审阅，企业版支持高清和原画质。
            </p>
            <div className={styles.heroActions}>
              <Link className={styles.pillPrimary} href={dashboardHref}>{primaryCtaLabel}</Link>
              <a className={styles.pillGhost} href="#platform">
                了解平台 <ArrowRight size={15} strokeWidth={2} />
              </a>
            </div>
          </div>
          <div className={styles.heroShot}>
            <video
              ref={shotRef}
              className={styles.shotImg}
              src={HOME_HERO_VIDEO_URL}
              poster="/home/hero-poster.jpg"
              width={1600}
              height={884}
              muted
              loop
              playsInline
              preload="metadata"
              tabIndex={-1}
              aria-label="在线视频审片界面：片子在放，时间轴上的批注钉挨个悬出那一帧的预览，点一下跳回那一帧"
            />
          </div>
          <a className={styles.heroCue} href="#platform" aria-label="向下查看平台能力">
            <ChevronDown size={18} strokeWidth={1.6} />
          </a>
        </section>

        <section id="platform" className={`${styles.anchorSection} ${styles.platformIntro} ${styles.wrapText} ${styles.reveal}`} aria-label="平台能力">
          <p className={styles.eyebrow}>平台能力</p>
          <h2 className={styles.duoHead}>
            <span className={styles.muted}>无论拍什么，</span><br />
            一套流程帮你更快交付。
          </h2>
          <p className={styles.sectionLead}>
            从素材回传到定稿交付，团队和客户始终看的是同一条时间轴。
          </p>
          <PointColumns items={platformProps} />
          <ProofStrip />
        </section>

        <div className={styles.arcStage} aria-hidden="true">
          <GlassArcs variant="dome" />
        </div>
      </div>

      <section id="review" className={`${styles.anchorSection} ${styles.chapter}`} aria-label="逐帧批注">
        <div className={styles.panel}>
          <div className={`${styles.panelInner} ${styles.reveal}`}>
            <div className={styles.intro}>
              <p className={styles.eyebrow}>逐帧批注</p>
              <h2 className={styles.duoHead}>
                <span className={styles.muted}>意见挂在第几帧，</span><br />
                不是「大概三分钟」。
              </h2>
              <p className={styles.sectionLead}>
                时间码精确到帧，画笔圈到哪一块就改哪一块；一条批注带着落点、轨迹和回复。
              </p>
              <a className={styles.pillGhost} href={dashboardHref}>
                开始逐帧批注 <ArrowRight size={15} strokeWidth={2} />
              </a>
            </div>
            <div className={styles.row}>
              <div className={styles.rowCopy}>
                <h3>圈住的那一块，换设备也在原地</h3>
                <p>画笔、箭头、矩形和文字算同一条批注，锚在帧号上；解决一条划掉一条，客户不注册也能留言。</p>
                <TickList items={reviewPoints} />
              </div>
              <figure className={styles.rowShot}>
                <Image
                  src="/home/review-comments.webp"
                  alt="审片页：时间轴上排着批注钉，悬停弹出那一帧的画面预览气泡，气泡底部是该帧的时间码"
                  width={1400}
                  height={940}
                  sizes="(max-width: 900px) 100vw, 900px"
                  quality={90} className={styles.shotImg}
                />
                <figcaption>审片页：批注钉落在时间轴上，悬停即出该帧的画面预览</figcaption>
              </figure>
            </div>
          </div>
        </div>
      </section>

      <section id="versions" className={styles.chapter} aria-label="版本与定稿">
        <div className={`${styles.panel} ${styles.panelAlt}`}>
          <div className={`${styles.panelInner} ${styles.reveal} ${styles.revealSide}`}>
            <div className={styles.intro}>
              <p className={styles.eyebrow}>版本与定稿</p>
              <h2 className={styles.duoHead}>
                <span className={styles.muted}>每一次修改，</span><br />
                都有版本记录。
              </h2>
              <p className={styles.sectionLead}>
                同名素材再传就是下一版，意见跟着版本走，点通过的那一版即定稿。
              </p>
            </div>
            <div className={`${styles.row} ${styles.rowFlip}`}>
              <div className={styles.rowCopy}>
                <h3>翻旧版看到的是旧版那套意见</h3>
                <p>v2 上提的批注不会漂到 v3 头上；两版可以并排或叠加同步对比，通过与定稿全程留痕。</p>
                <TickList items={versionPoints} />
              </div>
              <figure className={styles.rowShot}>
                <Image
                  src="/home/versions-grid.webp"
                  alt="项目工作区：素材网格里 12 条素材、20 个版本，卡片上标着各自的 v1、v2、v3"
                  width={1400}
                  height={1040}
                  sizes="(max-width: 900px) 100vw, 900px"
                  quality={90} className={styles.shotImg}
                />
                <figcaption>项目工作区：同名素材自动排成 v1、v2、v3，各自带上传者与时间</figcaption>
              </figure>
            </div>
            <div id="workflow" className={styles.stepsRow}>
              {steps.map(({ num, title, detail }) => (
                <div className={styles.step} key={num}>
                  <span className={styles.stepNum}>{num}</span>
                  <h3>{title}</h3>
                  <p>{detail}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className={styles.chapter} aria-label="产品说明">
        <div className={`${styles.panel} ${styles.panelFx}`}>
          <div className={styles.panelArcs} aria-hidden="true">
            <GlassArcs variant="bowl" />
          </div>
          <div className={`${styles.panelInner} ${styles.reveal}`}>
            <blockquote className={styles.quote}>
              <p>
                <span className={styles.muted}>一条批注，跟着这一版，</span><br />
                从粗剪走到定稿。
              </p>
              <footer className={styles.quoteCite}>
                帧号、画笔轨迹、回复和解决状态是同一条记录，不是拼三个功能凑出来的流程。
              </footer>
            </blockquote>
          </div>
        </div>
      </section>

      <section id="share" className={styles.chapter} aria-label="分享与交付">
        <div className={`${styles.panel} ${styles.panelAlt}`}>
          <div className={`${styles.panelInner} ${styles.reveal}`}>
            <div className={styles.intro}>
              <p className={styles.eyebrow}>分享与交付</p>
              <h2 className={styles.duoHead}>
                <span className={styles.muted}>带密码和有效期的</span><br />
                审片链接。
              </h2>
              <p className={styles.sectionLead}>
                一条链接对应一套设置：谁能看、能不能留言、能不能下载，
                都是按链接单独勾出来的；版本通过由有管理权限的团队成员确认。
              </p>
              <a className={styles.pillGhost} href={dashboardHref}>
                生成审片链接 <ArrowRight size={15} strokeWidth={2} />
              </a>
            </div>
            <div className={styles.row}>
              <div className={styles.rowCopy}>
                <h3>权限按条勾，到期自动停</h3>
                <p>看、留言、下载按链接单独设置；密码、到期时间、打开次数上限也跟着链接走，版本通过由有管理权限的团队成员确认。</p>
                <TickList items={sharePoints} />
              </div>
              <div className={styles.rowShot}>
                <ul className={styles.permCard} aria-label="一条链接可单独设置的能力">
                  {sharePerms.map(({ icon: Icon, label, note }) => (
                    <li className={styles.permRow} key={label}>
                      <Icon size={16} strokeWidth={1.7} className={styles.permOn} aria-hidden="true" />
                      <span>{label}</span>
                      <span className={styles.permNote}>{note}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="collect" className={`${styles.anchorSection} ${styles.chapter}`} aria-label="素材收录">
        <div className={styles.panel}>
          <div className={`${styles.panelInner} ${styles.reveal} ${styles.revealSide}`}>
            <div className={styles.intro}>
              <p className={styles.eyebrow}>素材收录</p>
              <h2 className={styles.duoHead}>
                <span className={styles.muted}>把收片这一步，</span><br />
                交给对方自己点。
              </h2>
              <p className={styles.sectionLead}>
                发一条收录链接，摄影师、后期或客户登录后直接上传，断网也能续传；传回来的片子先进收件箱。
              </p>
            </div>
            <div className={`${styles.row} ${styles.rowFlip}`}>
              <div className={styles.rowCopy}>
                <h3>一条链接收原片，确认后再入库</h3>
                <p>对方打开收录链接登录后即可回传原片；文件先进项目收件箱，由你确认新建或覆盖为下一版，不会误顶现有成片。</p>
                <TickList items={collectPoints} />
              </div>
              <figure className={styles.rowShot}>
                <Image
                  src="/home/collect-upload.webp"
                  alt="收录页：打开收录链接上传原片素材，拖放区写明支持的文件类型与断点续传"
                  width={1600}
                  height={850}
                  sizes="(max-width: 900px) 100vw, 900px"
                  quality={90} className={styles.shotImg}
                />
                <figcaption>收录页：回传原片先进项目收件箱，确认后再排入版本</figcaption>
              </figure>
            </div>
          </div>
        </div>
      </section>

      <section id="team" className={styles.chapter} aria-label="团队协作">
        <div className={`${styles.panel} ${styles.panelAlt}`}>
          <div className={`${styles.panelInner} ${styles.reveal}`}>
            <div className={styles.intro}>
              <p className={styles.eyebrow}>团队协作</p>
              <h2 className={styles.duoHead}>
                <span className={styles.muted}>项目有阶段，</span><br />
                人有分工。
              </h2>
              <p className={styles.sectionLead}>
                每个项目从待审阅走到通过，团队按角色协作，截止日期一眼看全。
              </p>
            </div>
            <div className={styles.row}>
              <div className={styles.rowCopy}>
                <h3>谁在审、审到哪一步，都看得见</h3>
                <p>新建项目默认走四个阶段，状态在项目列表和审片页同步显示。</p>
                <TickList items={teamPoints} />
              </div>
              <div className={styles.rowShot}>
                <ol className={styles.permCard} aria-label="默认审阅流程的四个阶段">
                  {reviewStages.map(({ icon: Icon, label, note }, index) => (
                    <li className={styles.permRow} key={label}>
                      <Icon size={16} strokeWidth={1.7} className={styles.permOn} aria-hidden="true" />
                      <span>{label}</span>
                      <span className={styles.permNote}>{note}</span>
                      <span className={styles.stageNum} aria-hidden="true">{index + 1}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section id="reading" className={styles.readingSection} aria-labelledby="reading-heading">
        <div className={styles.readingInner}>
          <h2 id="reading-heading">功能详解与审片指南</h2>
          <p>先了解具体功能，再按团队流程选工具；客户如何访问、如何交付，都有对应说明。</p>
          <div className={styles.readingColumns}>
            <nav aria-label="功能详解">
              <h3>把一轮审片走完整</h3>
              <ul>
                <li><Link href="/features/frame-comments">逐帧批注与时间码意见</Link></li>
                <li><Link href="/features/versions">视频版本对比与定稿记录</Link></li>
                <li><Link href="/features/share-link">审片链接与视频交付权限</Link></li>
                <li><Link href="/features/review-workflow">视频团队协作的完整流程</Link></li>
                <li><Link href="/guides/video-version-comparison">视频多版本对比与定稿留痕</Link></li>
                <li><Link href="/guides/secure-video-sharing">样片外发防泄密与权限控制</Link></li>
              </ul>
            </nav>
            <nav aria-label="审片指南与工具对比">
              <h3>按场景选工具</h3>
              <ul>
                <li><Link href="/guides/short-drama-episode-review">短剧与多集剧集审片管理</Link></li>
                <li><Link href="/guides/commercial-video-workflow">广告片与企业宣传片审片交付流程</Link></li>
                <li><Link href="/guides/client-review-feedback">甲方审片意见怎么回：四步定稿</Link></li>
                <li><Link href="/guides/online-video-review-tools">在线审片工具：官方能力对照</Link></li>
                <li><Link href="/guides/video-review-software">视频审片软件：团队选型与试用清单</Link></li>
                <li><Link href="/guides/client-no-signup-review">客户免注册审片：入口与权限边界</Link></li>
                <li><Link href="/compare/frame-io">Frame.io 替代方案与适用场景</Link></li>
                <li><Link href="/compare/fenzhen">分秒帧差异对照：计费与数据归属</Link></li>
                <li><Link href="/compare/netdisk-wechat">网盘微信审片的流程问题</Link></li>
              </ul>
            </nav>
          </div>
        </div>
      </section>

      <section id="cta" className={`${styles.anchorSection} ${styles.ctaBand}`} aria-label="开始使用">
        <div className={`${styles.ctaInner} ${styles.reveal}`}>
          <div className={styles.ctaArcs} aria-hidden="true">
            <GlassArcs variant="dome" />
          </div>
          <h2>开始在线审片协作</h2>
          <p>登录后创建免费版团队，上传视频，邀请客户一起审阅。</p>
          <div className={styles.heroActions}>
            <Link className={styles.pillPrimary} href={dashboardHref}>{primaryCtaLabel}</Link>
            <Link className={styles.pillGhost} href="/features">查看功能详解 <ArrowRight size={15} strokeWidth={2} /></Link>
          </div>
        </div>
      </section>

      <footer className={styles.siteFooter}>
        <div className={styles.footerInner}>
          <div className={styles.footerGrid}>
            <div className={styles.footerBrandCol}>
              <span className={styles.footerBrand}>
                <Image src="/brand/logo.png" alt="" width={22} height={22} />
                <BrandText />
              </span>
              <p className={styles.footerDesc}>
                面向影视团队的在线审片、版本管理、素材收录与安全交付平台。
              </p>
            </div>
            {footerGroups.map((group) => (
              <div className={styles.footerCol} key={group.title}>
                <h4>{group.title}</h4>
                {group.links.map((link) => (
                  link.href.startsWith('#')
                    ? <a key={link.href} href={link.href}>{link.label}</a>
                    : <Link key={link.href} href={link.href}>{link.label}</Link>
                ))}
              </div>
            ))}
          </div>
          <div className={styles.footerBottom}>
            <span className={styles.footerCopy}>© 2026 {BRAND.legalName}</span>
            <a
              className={styles.footerIcp}
              href="https://beian.miit.gov.cn"
              target="_blank"
              rel="noopener noreferrer"
            >
              {BRAND.icpNumber}
            </a>
            <BeianPolice className={styles.footerPolice} />
          </div>
        </div>
      </footer>
    </div>
  )
}
