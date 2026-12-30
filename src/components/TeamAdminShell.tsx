'use client'

import { useSlidingIndicator } from '@/hooks/useSlidingIndicator'
import { SharedHover } from '@/components/ui/SharedHover'
import { useLayoutEffect } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { Building2, FolderKanban, GitBranch, HardDrive, LayoutDashboard, ScrollText, Users, type LucideIcon } from 'lucide-react'
import { useAuth } from '@/components/AuthProvider'

type TeamAdminSection = {
  key: string
  label: string
  href: string
  icon: LucideIcon
}

const sections: TeamAdminSection[] = [
  { key: 'overview', label: '团队概览', href: '/studio/team', icon: LayoutDashboard },
  { key: 'members', label: '成员管理', href: '/studio/team/members', icon: Users },
  { key: 'clients', label: '客户管理', href: '/studio/clients', icon: Building2 },
  { key: 'storage', label: '容量管理', href: '/studio/team/storage', icon: HardDrive },
  { key: 'projects', label: '项目管理', href: '/studio/team/projects', icon: FolderKanban },
  { key: 'workflow', label: '流程管理', href: '/studio/team/workflow', icon: GitBranch },
  { key: 'audit', label: '操作日志', href: '/studio/team/audit', icon: ScrollText },
]

const overviewTabs = [
  { label: '团队概览', href: '/studio/team?tab=overview', value: 'overview' },
  { label: '套餐与权益', href: '/studio/team?tab=plan', value: 'plan' },
  { label: '团队信息', href: '/studio/team?tab=team', value: 'team' },
  { label: '个人信息', href: '/studio/team?tab=personal', value: 'personal' },
]

const memberTabs = [
  { label: '席位成员', href: '/studio/team/members?tab=seats', value: 'seats' },
  { label: '组织结构', href: '/studio/team/members?tab=org', value: 'org' },
  { label: '角色管理', href: '/studio/team/members?tab=roles', value: 'roles' },
  { label: '项目成员', href: '/studio/team/members?tab=projects', value: 'projects' },
  { label: '外部联系人', href: '/studio/team/members?tab=external', value: 'external' },
]

const storageTabs = [
  { label: '空间报表', href: '/studio/team/storage?tab=report', value: 'report' },
  { label: '项目', href: '/studio/team/storage?tab=projects', value: 'projects' },
  { label: '团队资源库', href: '/studio/team/storage?tab=team', value: 'team' },
  { label: '个人资源库', href: '/studio/team/storage?tab=personal', value: 'personal' },
]

const projectTabs = [
  { label: '项目管理', href: '/studio/team/projects?tab=list', value: 'list' },
  { label: '项目分组', href: '/studio/team/projects?tab=groups', value: 'groups' },
  { label: '项目状态', href: '/studio/team/projects?tab=status', value: 'status' },
]

const tabsBySection: Record<string, { label: string; href: string; value: string }[]> = {
  overview: overviewTabs,
  members: memberTabs,
  storage: storageTabs,
  projects: projectTabs,
}

export default function TeamAdminShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? ''
  const searchParams = useSearchParams()
  const { user } = useAuth()
  const isInvitePage = pathname.startsWith('/studio/team/invite')
  const canViewAudit = user?.teamRole === 'OWNER' || user?.teamRole === 'ADMIN'
  const visibleSections = canViewAudit ? sections : sections.filter((item) => item.key !== 'audit')
  const section = pathname === '/studio/team'
    ? visibleSections[0]
    : visibleSections.slice(1).find((item) => pathname === item.href || pathname.startsWith(`${item.href}/`)) || visibleSections[0]
  const auxiliaryPage = pathname.startsWith('/studio/team/invite') || pathname.startsWith('/studio/team/join')
  const tabs = auxiliaryPage ? [] : tabsBySection[section.key] ?? []
  const activeTab = searchParams?.get('tab') || tabs[0]?.value
  const { containerRef: tabsRef, rect: tabIndicator } = useSlidingIndicator(Math.max(0, tabs.findIndex((tab) => tab.value === activeTab)))

  useLayoutEffect(() => {
    if (isInvitePage) return
    document.documentElement.classList.add('team-admin-scroll-lock')
    return () => document.documentElement.classList.remove('team-admin-scroll-lock')
  }, [isInvitePage])

  // The invite card is a standalone landing page, not a team-admin section.
  if (isInvitePage) {
    return <div className="flex min-h-dvh flex-col bg-background">{children}</div>
  }

  // 两块区域各自坐到白色栏面（--popover）上，之间和右/底透画布当 2px 缝、四角 8px 圆角，
  // 与审片工作区同一套；窄屏沿用原来的上下堆叠，不动。
  return (
    <div className="scrollbar-hidden flex min-h-0 flex-1 overflow-y-auto bg-background lg:h-[calc(100dvh-var(--admin-header-height))] lg:overflow-hidden">
      <div className="flex w-full min-w-0 flex-1 flex-col lg:flex lg:h-full lg:min-h-0 lg:flex-row lg:pr-[2px] lg:pb-[2px]">
        <aside className="shrink-0 border-b border-border bg-card lg:mr-[2px] lg:min-h-0 lg:w-56 lg:overflow-y-auto lg:rounded-[8px] lg:border-b-0 lg:bg-popover">
          <div className="px-4 py-4 lg:px-5 lg:py-6">
            <p className="text-base font-semibold">团队管理</p>
          </div>
          <SharedHover as="nav" aria-label="团队管理菜单" radius={6} graceMs={90} className="grid min-w-0 grid-cols-2 gap-1 px-3 pb-3 lg:block lg:space-y-1 lg:px-3 lg:pb-0">
            {visibleSections.map(({ key, label, href, icon: Icon }) => {
              const active = key === section.key
              return (
                <Link
                  key={key}
                  href={href}
                  data-hover-item=""
                  data-hover-active={active ? 'true' : undefined}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-w-0 items-center gap-2 rounded-md px-3 py-2.5 text-sm transition-colors lg:w-full [@media(any-pointer:coarse)]:min-h-[50px] ${active
                  ? 'bg-primary-visible font-medium text-[color:color-mix(in_srgb,hsl(var(--primary))_55%,hsl(var(--foreground)))]'
                  : 'text-muted-foreground hover:bg-transparent hover:text-foreground'}`}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </Link>
              )
            })}
          </SharedHover>
        </aside>

        <main className="scrollbar-hidden min-w-0 flex-1 px-4 py-5 sm:px-6 lg:min-h-0 lg:overflow-y-auto lg:rounded-[8px] lg:bg-popover lg:px-8 lg:py-7">
          {tabs.length > 0 && (
            <nav ref={tabsRef} aria-label={`${section.label}页签`} className="relative mb-6 flex gap-6 overflow-x-auto border-b border-border">
              {tabIndicator && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 bottom-0 h-0.5 bg-primary transition-[transform,width] duration-[var(--motion-base)] ease-[var(--ease-standard)]"
                  style={{ transform: `translateX(${tabIndicator.left}px)`, width: tabIndicator.width }}
                />
              )}
              {tabs.map((tab) => (
                <Link
                  key={tab.value}
                  href={tab.href}
                  data-segment
                  lang={tab.value === 'plan' ? 'zh-CN' : undefined}
                  aria-current={activeTab === tab.value ? 'page' : undefined}
                  className={`relative z-10 -mb-px whitespace-nowrap px-1 pb-3 text-sm transition-colors ${section.key === 'overview' ? 'max-sm:flex [@media(any-pointer:coarse)]:flex items-center focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:min-h-[50px] max-sm:pb-0 [@media(any-pointer:coarse)]:min-h-[50px] [@media(any-pointer:coarse)]:pb-0' : ''} ${activeTab === tab.value
                    ? section.key === 'overview'
                      ? 'font-medium text-[color:color-mix(in_srgb,hsl(var(--primary))_55%,hsl(var(--foreground)))]'
                      : 'font-medium text-primary'
                    : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {tab.label}
                </Link>
              ))}
            </nav>
          )}
          {children}
        </main>
      </div>
    </div>
  )
}
