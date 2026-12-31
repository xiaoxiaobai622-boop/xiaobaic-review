'use client'

import TeamSelect from '@/components/TeamSelect'
import { SelectGroup, SelectItem, SelectLabel } from '@/components/ui/select'

import { useSlidingIndicator } from '@/hooks/useSlidingIndicator'
import { SharedHover } from '@/components/ui/SharedHover'
import { useLayoutEffect } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams, useRouter } from 'next/navigation'
import styles from './TeamAdmin.module.css'
import {
  Settings2,
  UserRound,
  Layers,
  Building2,
  FolderKanban,
  GitBranch,
  HardDrive,
  LayoutDashboard,
  ScrollText,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { useAuth } from '@/components/AuthProvider'

type TeamAdminSection = {
  key: string
  label: string
  href: string
  icon: LucideIcon
}

const groups: { title: string; links: TeamAdminSection[] }[] = [
  {
    title: '团队',
    links: [
      { key: 'overview', label: '团队概览', href: '/studio/team', icon: LayoutDashboard },
      { key: 'members', label: '成员管理', href: '/studio/team/members', icon: Users },
      { key: 'clients', label: '客户管理', href: '/studio/clients', icon: Building2 },
    ],
  },
  {
    title: '项目与资源',
    links: [
      { key: 'projects', label: '项目管理', href: '/studio/team/projects', icon: FolderKanban },
      { key: 'workflow', label: '流程管理', href: '/studio/team/workflow', icon: GitBranch },
      { key: 'storage', label: '容量管理', href: '/studio/team/storage', icon: HardDrive },
    ],
  },
  {
    title: '设置',
    links: [
      { key: 'plan', label: '套餐与权益', href: '/studio/team?tab=plan', icon: Layers },
      { key: 'team', label: '团队设置', href: '/studio/team?tab=team', icon: Settings2 },
      { key: 'personal', label: '个人资料', href: '/studio/team?tab=personal', icon: UserRound },
      { key: 'audit', label: '操作日志', href: '/studio/team/audit', icon: ScrollText },
    ],
  },
]

const memberTabs = [
  { label: '成员列表', href: '/studio/team/members?tab=seats', value: 'seats' },
  { label: '组织结构', href: '/studio/team/members?tab=org', value: 'org' },
  { label: '角色权限', href: '/studio/team/members?tab=roles', value: 'roles' },
  { label: '项目成员', href: '/studio/team/members?tab=projects', value: 'projects' },
  { label: '外部联系人', href: '/studio/team/members?tab=external', value: 'external' },
]

const storageTabs = [
  { label: '空间报表', href: '/studio/team/storage?tab=report', value: 'report' },
  { label: '项目占用', href: '/studio/team/storage?tab=projects', value: 'projects' },
  { label: '团队资源库', href: '/studio/team/storage?tab=team', value: 'team' },
  { label: '个人资源库', href: '/studio/team/storage?tab=personal', value: 'personal' },
]

const projectTabs = [
  { label: '项目列表', href: '/studio/team/projects?tab=list', value: 'list' },
  { label: '项目分组', href: '/studio/team/projects?tab=groups', value: 'groups' },
  { label: '项目状态', href: '/studio/team/projects?tab=status', value: 'status' },
]

const tabsBySection: Record<string, { label: string; href: string; value: string }[]> = {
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
  const router = useRouter()
  const visibleGroups = groups.map((group) => ({
    ...group,
    links: group.links.filter((item) => canViewAudit || item.key !== 'audit'),
  }))
  const items = visibleGroups.flatMap((group) => group.links)
  const current = searchParams?.get('tab')
  const section =
    items.find((item) =>
      pathname === '/studio/team'
        ? item.href === '/studio/team?tab=' + current
        : item.key !== 'overview' && (pathname === item.href || pathname.startsWith(item.href + '/')),
    ) ?? items[0]
  const auxiliaryPage = pathname.startsWith('/studio/team/invite') || pathname.startsWith('/studio/team/join')
  const tabs = auxiliaryPage ? [] : (tabsBySection[section.key] ?? [])
  const activeTab = tabs.find((tab) => tab.value === current)?.value ?? tabs[0]?.value
  const { containerRef: tabsRef, rect: tabIndicator } = useSlidingIndicator(
    Math.max(
      0,
      tabs.findIndex((tab) => tab.value === activeTab),
    ),
  )

  useLayoutEffect(() => {
    if (isInvitePage) return
    document.documentElement.classList.add('team-admin-scroll-lock')
    return () => document.documentElement.classList.remove('team-admin-scroll-lock')
  }, [isInvitePage])

  useLayoutEffect(() => {
    const tab = document.querySelector<HTMLElement>('[data-team-tabs] [aria-current="page"]')
    if (tab && tab.parentElement) {
      const row = tab.parentElement
      row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2
    }
  }, [section.key, activeTab])

  // The invite card is a standalone landing page, not a team-admin section.
  if (isInvitePage) {
    return <div className="flex min-h-dvh flex-col bg-background">{children}</div>
  }

  return (
    <div className="scrollbar-hidden flex min-h-0 flex-1 overflow-y-auto bg-background lg:h-[calc(100dvh-var(--admin-header-height))] lg:overflow-hidden">
      <div className="flex w-full min-w-0 flex-1 flex-col lg:flex lg:h-full lg:min-h-0 lg:flex-row lg:pr-[2px] lg:pb-[2px]">
        <aside className={styles.side}>
          <div className={styles.mobileMenu}>
            <section.icon size={17} aria-hidden="true" />
            <TeamSelect aria-label="团队管理菜单" value={section.href} onValueChange={(href) => router.push(href)}>
              {visibleGroups.map((group) => (
                <SelectGroup key={group.title}>
                  <SelectLabel>{group.title}</SelectLabel>
                  {group.links.map((link) => (
                    <SelectItem key={link.key} value={link.href}>
                      {link.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </TeamSelect>
          </div>
          <SharedHover as="nav" aria-label="团队管理菜单" radius={9} className={styles.menu}>
            {visibleGroups.map((group) => (
              <div key={group.title} className={styles.group}>
                <p>{group.title}</p>
                {group.links.map(({ key, label, href, icon: Icon }) => (
                  <Link
                    key={key}
                    href={href}
                    aria-current={key === section.key ? 'page' : undefined}
                    data-hover-item=""
                    data-hover-active={key === section.key ? 'true' : undefined}
                    className="[&[data-hover-item]]:hover:bg-transparent"
                  >
                    <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
                    {label}
                  </Link>
                ))}
              </div>
            ))}
          </SharedHover>
        </aside>

        <main className="scrollbar-hidden min-w-0 flex-1 px-4 py-5 sm:px-6 lg:min-h-0 lg:overflow-y-auto lg:rounded-[8px] lg:bg-popover lg:px-8 lg:py-7">
          {tabs.length > 0 && (
            <nav data-team-tabs="" ref={tabsRef} aria-label={`${section.label}页签`} className={styles.tabs}>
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
                  className="relative z-10"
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
