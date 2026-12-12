'use client'

import type { ReactNode } from 'react'
import { useTranslations } from 'next-intl'

export function InitialPending({ children }: { children?: ReactNode }) {
  const t = useTranslations('common')

  return (
    <div className="initial-pending flex min-h-0 flex-1 flex-col" data-initial-pending>
      {children ?? (
        <div className="skeleton-group flex min-h-24 flex-1 items-center justify-center text-sm text-muted-foreground" role="status">
          {t('loading')}
        </div>
      )}
    </div>
  )
}
