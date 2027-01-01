'use client'

import { AuthProvider, useAuth } from '@/components/AuthProvider'
import { InitialPending } from '@/components/InitialPending'
import StudioRail from '@/components/StudioRail'
import TeamStorageNotice from '@/components/TeamStorageNotice'
import SessionMonitor from '@/components/SessionMonitor'
import { StudioHeartbeat } from '@/components/GlobalActivityTracker'
import AnnouncementHost from '@/components/announcements/AnnouncementHost'
import { usePathname } from 'next/navigation'
import { useEffect } from 'react'

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const pathname = usePathname()
  // Invite recipients can read and decline an invitation before signing in.
  const isInvitePage = Boolean(pathname?.startsWith('/studio/team/invite/'))

  // Prevent caching of admin pages
  useEffect(() => {
    // Set cache control headers via meta tags as fallback
    const metaCache = document.querySelector('meta[http-equiv="Cache-Control"]')
    if (!metaCache) {
      const meta = document.createElement('meta')
      meta.httpEquiv = 'Cache-Control'
      meta.content = 'no-store, no-cache, must-revalidate, private'
      document.head.appendChild(meta)
      
      const metaPragma = document.createElement('meta')
      metaPragma.httpEquiv = 'Pragma'
      metaPragma.content = 'no-cache'
      document.head.appendChild(metaPragma)
      
      const metaExpires = document.createElement('meta')
      metaExpires.httpEquiv = 'Expires'
      metaExpires.content = '0'
      document.head.appendChild(metaExpires)
    }
  }, [])

  // 顶栏已移除（功能迁至左侧图标栏），依赖该变量的组件按 0px 取尺寸。
  useEffect(() => {
    document.documentElement.style.setProperty('--admin-header-height', '0px')
  }, [])

  return (
    <AuthProvider requireAuth={!isInvitePage} keepShell>
      <StudioShell isInvitePage={isInvitePage}>{children}</StudioShell>
    </AuthProvider>
  )
}

function StudioShell({ isInvitePage, children }: { isInvitePage: boolean; children: React.ReactNode }) {
  const pathname = usePathname()
  const { canAccessProtectedContent } = useAuth()
  const isReview = Boolean(pathname?.match(/^\/studio\/projects\/[^/]+\/share(?:\/|$)/))
  const isProjectWorkspace = Boolean(pathname?.match(/^\/studio\/projects\/[^/]+$/))
  // These pages own one pending surface across session and page-data requests.
  // They gate their data effects and rendering on canAccessProtectedContent.
  const ownsPendingSurface = isProjectWorkspace || isReview || pathname === '/studio/projects'
  const showRail = !isReview && !isInvitePage

  return (
    <div className="flex flex-1 min-h-0 bg-background overflow-x-clip">
      <a href="#main-content" className="skip-link">跳到主要内容</a>
      {showRail && (canAccessProtectedContent ? <StudioRail /> : <div aria-hidden="true" className="w-14 shrink-0 lg:w-[56px]" />)}
      <main id="main-content" tabIndex={-1} className={`flex-1 min-h-0 min-w-0 flex flex-col outline-none ${isProjectWorkspace ? 'lg:overflow-hidden' : ''}`}>
        {canAccessProtectedContent || isInvitePage || ownsPendingSurface ? children : <InitialPending />}
      </main>
      {canAccessProtectedContent && !isInvitePage && <AnnouncementHost />}
      {!isInvitePage && <StudioHeartbeat />}
      {canAccessProtectedContent && !isInvitePage && <SessionMonitor />}
      {canAccessProtectedContent && !isInvitePage && !isReview && <TeamStorageNotice />}
    </div>
  )
}
