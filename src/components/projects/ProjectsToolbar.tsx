'use client'

import { useTranslations } from 'next-intl'
import FilterDropdown from '@/components/FilterDropdown'
import ViewModeToggle, { type ViewMode } from '@/components/ViewModeToggle'
import ProjectsSortMenu from './ProjectsSortMenu'
import { useSlidingIndicator } from '@/hooks/useSlidingIndicator'
import type { ClientOption, DueBucket, ProjectsFilterState } from '@/lib/projects-filter'
import { DUE_BUCKETS, NO_CLIENT_KEY } from '@/lib/projects-filter'

const STATUS_OPTIONS = ['IN_REVIEW', 'APPROVED', 'SHARE_ONLY', 'ARCHIVED'] as const

interface ProjectsToolbarProps {
  filters: ProjectsFilterState
  onChange: (filters: ProjectsFilterState) => void
  clientOptions: ClientOption[]
  yearOptions: string[]
  viewMode: ViewMode
  onViewModeChange: (mode: ViewMode) => void
  cardSize: 'large' | 'compact'
  onCardSizeChange: (size: 'large' | 'compact') => void
}

export default function ProjectsToolbar({
  filters,
  onChange,
  clientOptions,
  yearOptions,
  viewMode,
  onViewModeChange,
  cardSize,
  onCardSizeChange,
}: ProjectsToolbarProps) {
  const t = useTranslations('projects')
  const tc = useTranslations('common')
  const { containerRef: sizeContainerRef, rect: sizeRect } = useSlidingIndicator(cardSize === 'large' ? 0 : 1)

  const setField = <K extends keyof ProjectsFilterState>(key: K, value: ProjectsFilterState[K]) => {
    onChange({ ...filters, [key]: value })
  }

  const statusLabels: Record<string, string> = {
    IN_REVIEW: t('statusInReview'),
    APPROVED: t('statusApproved'),
    SHARE_ONLY: t('statusShareOnly'),
    ARCHIVED: t('statusArchived'),
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <FilterDropdown
          width={260}
          sharedHover
          triggerClassName="shadow-none bg-transparent hover:bg-transparent hover:text-foreground hover:border-border"
          groups={[
            {
              key: 'status',
              label: tc('status'),
              options: STATUS_OPTIONS.map(v => ({ value: v, label: statusLabels[v] })),
              selected: filters.statuses,
              onChange: (s) => setField('statuses', s),
            },
            {
              key: 'client',
              label: t('client'),
              options: clientOptions.map(c => ({
                value: c.key,
                label: c.key === NO_CLIENT_KEY
                  ? `${t('noClientAssigned')} (${c.count})`
                  : `${c.label} (${c.count})`,
              })),
              selected: filters.clientKeys,
              onChange: (s) => setField('clientKeys', s),
              searchable: true,
              searchPlaceholder: t('searchClients'),
            },
            {
              key: 'year',
              label: t('year'),
              options: yearOptions.map(y => ({ value: y, label: y })),
              selected: filters.years,
              onChange: (s) => setField('years', s),
              searchable: true,
            },
            {
              key: 'due',
              label: t('dueDateLabel'),
              options: DUE_BUCKETS.map(b => ({
                value: b,
                label: t(`dueBucket.${b}` as const),
              })),
              selected: filters.dueBuckets as Set<string>,
              onChange: (s) => setField('dueBuckets', s as Set<DueBucket>),
            },
          ]}
        />

        <ProjectsSortMenu value={filters.sort} onChange={(sort) => setField('sort', sort)} />

        <ViewModeToggle value={viewMode} onChange={onViewModeChange} />

        {viewMode === 'grid' && (
          <div
            ref={sizeContainerRef}
            role="group"
            aria-label={t('cardSize')}
            className="relative inline-flex max-[720px]:hidden items-center rounded-lg border bg-card p-0.5"
          >
            {sizeRect && (
              <span
                aria-hidden="true"
                className="absolute left-0 bottom-0.5 top-0.5 rounded-md bg-accent transition-[transform,width] duration-[var(--motion-base)] ease-[var(--ease-standard)]"
                style={{ transform: `translateX(${sizeRect.left}px)`, width: sizeRect.width }}
              />
            )}
            {(['large', 'compact'] as const).map((size) => (
              <button
                key={size}
                type="button"
                data-segment
                aria-pressed={cardSize === size}
                title={size === 'large' ? t('cardSizeLarge') : t('cardSizeCompact')}
                onClick={() => onCardSizeChange(size)}
                className={`relative z-10 h-[30px] rounded-md px-2.5 text-[12.5px] font-medium transition-colors ${
                  cardSize === size
                    ? (sizeRect ? 'text-foreground' : 'bg-accent text-foreground')
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {size === 'large' ? t('cardSizeLarge') : t('cardSizeCompact')}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
