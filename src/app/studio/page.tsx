'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { STUDIO_HEADER_SHELL_CLASS } from '@/app/studio/shell'

export default function AdminIndexPage() {
  const router = useRouter()

  useEffect(() => {
    router.replace('/studio/projects')
  }, [router])

  return (
    <div className="flex-1 min-h-0 bg-background lg:flex-none lg:h-[calc(100dvh-var(--admin-header-height))] lg:overflow-hidden">
      <div className="w-full px-3 py-3 sm:px-4 lg:flex lg:h-full lg:min-h-0 lg:flex-col lg:pl-0 lg:pr-[2px] lg:pt-0 lg:pb-[2px]" aria-busy="true">
        <span className="sr-only" role="status">正在打开项目中心</span>
        <div className={`flex items-center justify-between gap-4 border-b border-border pb-3 mb-3 ${STUDIO_HEADER_SHELL_CLASS}`}>
          <div className="skeleton h-7 w-32 rounded-md" />
          <div className="flex items-center gap-2">
            <div className="skeleton h-7 w-20 rounded-full" />
            <div className="skeleton h-8 w-20 rounded-[8px]" />
          </div>
        </div>
        <div className="flex items-start gap-4 lg:min-h-0 lg:flex-1 lg:items-stretch lg:gap-[var(--studio-shell-gap)]">
          <aside className="hidden h-full min-h-0 flex-shrink-0 flex-col gap-1.5 px-2 pb-4 lg:flex lg:w-[var(--studio-sidebar-width)] lg:rounded-[8px] lg:bg-popover">
            {[0, 1, 2, 3, 4].map((key) => (
              <div key={key} className="skeleton h-8 w-full rounded-[8px]" />
            ))}
          </aside>
          <div className="min-w-0 flex-1 lg:min-h-0 lg:rounded-[8px] lg:bg-popover lg:px-4 lg:py-4" />
        </div>
      </div>
    </div>
  )
}
