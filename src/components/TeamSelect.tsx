'use client'

import type { ReactNode } from 'react'
import { Select, SelectContent, SelectTrigger, SelectValue } from '@/components/ui/select'
import styles from './TeamPopup.module.css'

type TeamSelectProps = {
  id?: string
  'aria-label'?: string
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
  placeholder?: string
  compact?: boolean
  children: ReactNode
}

// Use the same portal for table cells, scrollable panels and nested contact forms.
export default function TeamSelect({
  value,
  onValueChange,
  disabled,
  placeholder,
  compact,
  children,
  ...trigger
}: TeamSelectProps) {
  return (
    <Select value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectTrigger {...trigger} className={styles.trigger} data-team-select={compact ? 'compact' : 'regular'}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent className={styles.menu} align="start" sideOffset={5} collisionPadding={10}>
        {children}
      </SelectContent>
    </Select>
  )
}
