'use client'

import { ChevronDown, ChevronUp, MessageSquare } from 'lucide-react'
import { useTranslations } from 'next-intl'

export default function ReviewDiscussionToggle({ count, collapsed, onToggle, latestTime }: {
  count: number
  collapsed: boolean
  onToggle: () => void
  latestTime?: string
}) {
  const t = useTranslations('comments')
  return <button type="button" aria-expanded={!collapsed} onClick={onToggle} className="order-2 flex w-full items-center justify-between gap-2 border-b border-border/70 p-3 text-left sm:hidden" style={{ backgroundColor: 'hsl(var(--review-chrome, var(--card)))' }}>
    <span className="flex items-center gap-2 text-sm font-medium">
      <MessageSquare className="h-4 w-4 shrink-0" aria-hidden="true" />
      {`${t('feedbackAndDiscussion')} (${count})${collapsed ? ` — ${t('tapToExpand')}` : ''}`}
    </span>
    <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
      {latestTime}
      {collapsed ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronUp size={16} aria-hidden="true" />}
    </span>
  </button>
}
