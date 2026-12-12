'use client'

import Link from 'next/link'
import { BookOpen } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { helpLocale, helpPath } from '@/lib/help/messages'
import { cn } from '@/lib/utils'

export default function RailHelp({ className }: { className?: string }) {
  const t = useTranslations('comments')
  const locale = helpLocale(useLocale().split('-')[0])
  return <Link href={helpPath(undefined, locale)} target="_blank" rel="noopener noreferrer" aria-label={t('help')} title={t('help')}
    className={cn(className, 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
    <BookOpen className="h-5 w-5" aria-hidden="true" />
  </Link>
}
