'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, LayoutGrid, Table2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import ReviewPopup from '@/components/ReviewPopup'
import { SharedHover } from '@/components/ui/SharedHover'
import type { ViewMode } from '@/components/ViewModeToggle'
import styles from './ProjectsBar.module.css'

export type ProjectGrouping = 'status' | 'client'

interface Props {
  viewMode: ViewMode
  onViewModeChange: (mode: ViewMode) => void
  cardSize: 'large' | 'compact'
  onCardSizeChange: (size: 'large' | 'compact') => void
  groupBy: ProjectGrouping
  onGroupByChange: (by: ProjectGrouping) => void
}

export default function ProjectsViewMenu({
  viewMode, onViewModeChange, cardSize, onCardSizeChange, groupBy, onGroupByChange,
}: Props) {
  const t = useTranslations('projects')
  const ui = useTranslations('videoUi')
  const [open, setOpen] = useState(false)
  const [showSize, setShowSize] = useState(false)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 721px)')
    const sync = () => setShowSize(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const grid = viewMode === 'grid'
  const Icon = grid ? LayoutGrid : Table2
  const sections = [
    {
      label: ui('layout'),
      choices: [
        { label: t('gridView'), selected: grid, choose: () => onViewModeChange('grid') },
        { label: t('listView'), selected: !grid, choose: () => onViewModeChange('table') },
      ],
    },
    {
      label: t('cardSize'),
      hidden: !grid || !showSize,
      choices: [
        { label: t('cardSizeLarge'), selected: cardSize === 'large', choose: () => onCardSizeChange('large') },
        { label: t('cardSizeCompact'), selected: cardSize === 'compact', choose: () => onCardSizeChange('compact') },
      ],
    },
    {
      label: t('groupHeading'),
      hidden: !grid,
      choices: [
        { label: t('groupByStatus'), selected: groupBy === 'status', choose: () => onGroupByChange('status') },
        { label: t('groupByClient'), selected: groupBy === 'client', choose: () => onGroupByChange('client') },
      ],
    },
  ]

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-hover-item
        aria-haspopup="menu"
        aria-label={t('viewMenu')}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(value => !value)}
        className={styles.viewTrigger}
      >
        <Icon size={16} aria-hidden />
        <span>{t('viewMenu')}</span>
        <ChevronDown size={14} aria-hidden className="text-muted-foreground" />
      </button>
      <ReviewPopup id={id} label={t('viewMenu')} anchor={trigger} open={open} onOpenChange={setOpen} role="menu" side="bottom" align="end" width={210}>
        <SharedHover radius={6}>
          {sections.filter(section => !section.hidden).map(section => (
            <div key={section.label} role="group" aria-label={section.label} className={styles.menuSection}>
              <div className={styles.menuLabel}>{section.label}</div>
              {section.choices.map(choice => (
                <button
                  key={choice.label}
                  type="button"
                  data-hover-item
                  role="menuitemradio"
                  aria-checked={choice.selected}
                  className={styles.choice}
                  onClick={() => { choice.choose(); setOpen(false) }}
                >
                  {choice.label}
                  {choice.selected && <Check size={16} aria-hidden />}
                </button>
              ))}
            </div>
          ))}
        </SharedHover>
      </ReviewPopup>
    </>
  )
}
