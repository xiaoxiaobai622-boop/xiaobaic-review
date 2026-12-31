'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { MonitorDown } from 'lucide-react'
import { useAuth } from '@/components/AuthProvider'
import { RailHomeGlyph } from '@/components/RailGlyphs'
import RailSearch from '@/components/RailSearch'
import RailFeedback from '@/components/RailFeedback'
import RailSupport from '@/components/RailSupport'
import RailHelp from '@/components/RailHelp'
import RailWhatsNew from '@/components/RailWhatsNew'
import RailNotifications from '@/components/RailNotifications'
import RailAccountMenu from '@/components/RailAccountMenu'

/** 图标只有 tooltip 不够：只用键盘时也要看得见落点，整条栏共用这一组类。 */
const RAIL_ICON_BUTTON = 'flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card'

/**
 * 工作台左侧图标栏：承载原顶栏的全部功能（团队切换、项目/团队导航、
 * 有效期、主题、帮助、个人菜单）。
 */
export default function StudioRail() {
  const { user } = useAuth()
  const pathname = usePathname()

  if (!user) return null

  const notificationsEnabled = Boolean(user.teams && user.teams.length > 0)

  // 窄栏自己带这条左留白带，这样每个 /studio 页面看到的栏宽都一样：以前只有项目页容器自己补了
  // lg:pl-5，团队管理等页面没有 ⇒ 同样的栏在那边看着窄一截。
  // lg 档 56px：图标 44px 居中后中心在 x=28，内容区左缘跟着走到 56（判据 A16/A17 记的就是这两个数）。
  // 根字号是 15px（globals.css:10），所以基础档 w-14 其实是 52.5px，只有窄屏用得到。
  return (
    <aside
      className="sticky top-0 z-40 flex h-screen w-14 shrink-0 flex-col items-center gap-2 bg-background py-3 lg:w-[56px] lg:rounded-br-[8px]"
      style={{ backgroundImage: 'var(--rail-gradient)' }}
    >
      <ProjectsRailItem active={pathname === '/studio/projects'} />
      <RailSearch className={RAIL_ICON_BUTTON} />
      <RailNotifications className={RAIL_ICON_BUTTON} enabled={notificationsEnabled} />
      <RailItem
        href="/studio/calendar"
        label="项目日历"
        active={pathname === '/studio/calendar' || Boolean(pathname?.startsWith('/studio/calendar/'))}
      >
        <CalendarDateIcon />
      </RailItem>
      <RailItem href="/studio/desktop" label="桌面客户端" active={pathname === '/studio/desktop'}>
        <MonitorDown size={20} aria-hidden="true" />
      </RailItem>
      <RailItem
        href="/studio/team"
        label="团队管理"
        active={pathname === '/studio/team' || pathname?.startsWith('/studio/team/') || false}
      >
        <TeamHierarchyIcon />
      </RailItem>

      <div className="flex-1" aria-hidden />

      <RailWhatsNew className={RAIL_ICON_BUTTON} />

      <RailHelp className={RAIL_ICON_BUTTON} />

      <RailSupport className={RAIL_ICON_BUTTON} />

      <RailFeedback className={RAIL_ICON_BUTTON} />

      <RailAccountMenu />
    </aside>
  )
}

/** 日历图标里直接写今天几号：只显示日，不显示月。 */
function CalendarDateIcon() {
  const day = new Date().getDate()
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth={2} strokeLinecap="round">
        <rect x={3} y={3} width={18} height={18} rx={2} />
        <path d="M8 2v3m8-3v3M3 9h18" />
      </g>
      <text x={12} y={18.4} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="currentColor">
        {day}
      </text>
    </svg>
  )
}

function TeamHierarchyIcon() {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx={12} cy={5} r={3.3} />
      <rect x={1.6} y={15} width={7} height={6.7} rx={2.1} />
      <rect x={15.4} y={15} width={7} height={6.7} rx={2.1} />
      <path d="M12 7v4m-7 5v-3q0-2 2-2h10q2 0 2 2v3" fill="none" stroke="currentColor" strokeWidth={2} />
    </svg>
  )
}

/**
 * 选中态只换图标颜色、不铺底色：frame.io 那条 dock 的 `[aria-current="page"]` 规则
 * 里只有一句 `color: --colors-text-primary`，`background` 与 `box-shadow` 都是 none，
 * 而且 hover 用 `:not([aria-current="page"])` 排除掉当前项——当前项再亮一层灰底就等于
 * 鼠标比所在页面还显眼。
 */
function ProjectsRailItem({ active }: { active: boolean }) {
  return (
    <Link
      href="/studio/projects"
      title="项目中心"
      className={`${RAIL_ICON_BUTTON} ${
        active
          ? 'text-foreground'
          : 'text-muted-foreground hover:text-foreground'
      }`}
      aria-current={active ? 'page' : undefined}
    >
      <RailHomeGlyph className="h-[22px] w-[22px]" />
    </Link>
  )
}

function RailItem({
  href, label, title, children, active,
}: {
  href: string
  label: string
  title?: string
  children: React.ReactNode
  active?: boolean
}) {
  const className = `${RAIL_ICON_BUTTON} ${
    active
      ? 'text-foreground'
      : 'text-muted-foreground hover:text-foreground'
  }`
  return (
    <Link href={href} className={className} title={title || label} aria-current={active ? 'page' : undefined}>
      {children}
    </Link>
  )
}
