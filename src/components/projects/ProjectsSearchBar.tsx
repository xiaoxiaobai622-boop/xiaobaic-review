'use client'

import { Search, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import bar from './ProjectsBar.module.css'
import { useTranslations } from 'next-intl'

interface ProjectsSearchBarProps {
  value: string
  onChange: (value: string) => void
  placeholder?: string
}

export default function ProjectsSearchBar({ value, onChange, placeholder }: ProjectsSearchBarProps) {
  const t = useTranslations('projects')
  return (
    <div className={bar.search}>
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        type="text"
        aria-label={placeholder || t('searchPlaceholder')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder || t('searchPlaceholder')}
        className="h-9 px-9 text-sm hover:border-[#c9cbde] dark:hover:border-[#9195ae8c] focus-visible:hover:border-primary"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          className="absolute right-0 inset-y-0 grid aspect-square place-items-center rounded-lg text-muted-foreground hover:text-foreground"
          aria-label={t('clearSearch')}
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  )
}
