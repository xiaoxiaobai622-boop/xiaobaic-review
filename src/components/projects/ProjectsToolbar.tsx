'use client'

import { useTranslations } from 'next-intl'
import FilterDropdown from '@/components/FilterDropdown'
import { SquareCheck, X } from 'lucide-react'
import ProjectsViewMenu from './ProjectsViewMenu'
import ProjectsSortMenu from './ProjectsSortMenu'
import ProjectsSearchBar from './ProjectsSearchBar'
import bar from './ProjectsBar.module.css'
import type { ComponentProps } from 'react'
import type { ClientOption, DueBucket, ProjectsFilterState } from '@/lib/projects-filter'
import { DUE_BUCKETS, NO_CLIENT_KEY } from '@/lib/projects-filter'

const STATUS_OPTIONS = ['IN_REVIEW', 'APPROVED', 'SHARE_ONLY', 'ARCHIVED'] as const

interface ProjectsToolbarProps {
  filters: ProjectsFilterState
  onChange: (filters: ProjectsFilterState) => void
  clientOptions: ClientOption[]
  yearOptions: string[]
  view: ComponentProps<typeof ProjectsViewMenu>
  batchMode: boolean
  onToggleBatch?: () => void
}

export default function ProjectsToolbar({
  filters,
  onChange,
  clientOptions,
  yearOptions,
  view,
  batchMode,
  onToggleBatch,
}: ProjectsToolbarProps) {
  const t = useTranslations('projects')
  const tc = useTranslations('common')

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
    <>
      <div className={bar.filters}>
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
      </div>
      <ProjectsSearchBar value={filters.q} onChange={(q) => setField('q', q)} />
      <div className={bar.display}>
        <ProjectsViewMenu {...view} />
        {onToggleBatch && (
          <button
            type="button"
            data-hover-item
            onClick={onToggleBatch}
            className={bar.batch}
            aria-pressed={batchMode}
            aria-label={batchMode ? tc('cancel') : t('batchManage')}
          >
            {batchMode ? <X size={16} aria-hidden /> : <SquareCheck size={16} aria-hidden />}
            <span>{batchMode ? tc('cancel') : t('batchManage')}</span>
          </button>
        )}
      </div>
    </>
  )
}
