'use client'

import { useTranslations } from 'next-intl'
import { LayoutGrid, List } from 'lucide-react'
import { SharedHover } from '@/components/ui/SharedHover'
import { useSlidingIndicator } from '@/hooks/useSlidingIndicator'
import { cn } from '@/lib/utils'

export type ShareViewMode = 'grid' | 'list'

export const SHARE_VIEW_STORAGE_KEY = 'vitransfer-share-video-view'

export function loadShareViewMode(): ShareViewMode {
  try {
    const stored = localStorage.getItem(SHARE_VIEW_STORAGE_KEY)
    if (stored === 'list' || stored === 'grid') return stored
  } catch {}
  return 'grid'
}

/** Page-level grid/list switch for the share overview (videos + photo albums) */
export default function ShareViewToggle({
  viewMode,
  onChange,
}: {
  viewMode: ShareViewMode
  onChange: (mode: ShareViewMode) => void
}) {
  const t = useTranslations('share')
  const { containerRef, rect } = useSlidingIndicator(viewMode === 'grid' ? 0 : 1)

  const change = (mode: ShareViewMode) => {
    onChange(mode)
    try { localStorage.setItem(SHARE_VIEW_STORAGE_KEY, mode) } catch {}
  }

  return (
    <SharedHover
      radius={6}
      graceMs={90}
      className="relative flex h-[32px] items-center rounded-[8px] border border-border bg-muted/50 p-0.5"
      data-tutorial="view-toggle"
    >
      <div ref={containerRef} className="relative flex h-full items-center">
        {rect && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 left-0 z-0 rounded-[6px] bg-card shadow-sm transition-[transform,width] duration-200 ease-out motion-reduce:transition-none"
            style={{ width: rect.width, transform: `translate3d(${rect.left}px, 0, 0)` }}
          />
        )}
        <button
          type="button"
          data-segment
          data-hover-item=""
          onClick={() => change('grid')}
          className={cn(
            'relative z-[1] flex h-full items-center rounded-[6px] px-2.5 transition-colors',
            viewMode === 'grid' ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
          )}
          title={t('gridView')}
          aria-label={t('gridView')}
          aria-pressed={viewMode === 'grid'}
        >
          <LayoutGrid className="h-4 w-4" />
        </button>
        <button
          type="button"
          data-segment
          data-hover-item=""
          onClick={() => change('list')}
          className={cn(
            'relative z-[1] flex h-full items-center rounded-[6px] px-2.5 transition-colors',
            viewMode === 'list' ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
          )}
          title={t('listView')}
          aria-label={t('listView')}
          aria-pressed={viewMode === 'list'}
        >
          <List className="h-4 w-4" />
        </button>
      </div>
    </SharedHover>
  )
}
