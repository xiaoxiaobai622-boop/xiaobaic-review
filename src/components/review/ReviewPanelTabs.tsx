'use client'

import { useTranslations } from 'next-intl'
import { cn } from '@/lib/utils'

export type ReviewPanelTab = 'discussion' | 'info'
const tabs: ReviewPanelTab[] = ['discussion', 'info']

export default function ReviewPanelTabs({ id, selected, onChange }: {
  id: string
  selected: ReviewPanelTab
  onChange: (tab: ReviewPanelTab) => void
}) {
  const t = useTranslations('comments')
  return <div role="tablist" aria-label={`${t('discussion')} / ${t('info')}`}
    className="relative grid h-[36px] grid-cols-2 items-center rounded-[8px] bg-muted p-[3px]"
    onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 'discussion' : event.key === 'End' ? 'info' : selected === 'discussion' ? 'info' : 'discussion'
      onChange(next)
      event.currentTarget.querySelectorAll('button')[tabs.indexOf(next)]?.focus()
    }}>
    <span aria-hidden="true" data-panel-tab-thumb
      className={cn('pointer-events-none absolute inset-y-[3px] left-[3px] w-[calc(50%-3px)] rounded-[6px] bg-popover shadow-sm ring-1 ring-border/50',
        selected === 'info' && 'translate-x-full')} />
    {tabs.map(tab => <button key={tab} type="button" role="tab" id={`${id}-${tab}`} tabIndex={selected === tab ? 0 : -1}
      aria-selected={selected === tab} aria-controls={`${id}-panel`} onClick={() => onChange(tab)}
      className={cn('relative z-10 inline-flex h-[30px] items-center justify-center rounded-[6px] text-[13px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring',
        selected === tab ? 'text-foreground' : 'text-muted-foreground hover:text-foreground')}>
      {t(tab)}
    </button>)}
  </div>
}
