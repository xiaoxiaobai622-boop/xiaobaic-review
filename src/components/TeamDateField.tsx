'use client'

import { useId, useLayoutEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import styles from './TeamPopup.module.css'

type Props = {
  label: string
  value: string
  min?: string
  max?: string
  onChange: (value: string) => void
}

const keyFor = (date: Date) =>
  [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')

// Keep the editable date field and its native form validation. Use local dates
// throughout so moving the calendar never shifts an audit filter by a timezone.
export default function TeamDateField({ label, value, min, max, onChange }: Props) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(new Date(2000, 0, 1))
  const active = useRef<HTMLButtonElement>(null)
  const focusPending = useRef(false)
  // The old day is removed on a month boundary. Restore focus before the next key.
  useLayoutEffect(() => {
    if (focusPending.current) active.current?.focus()
    focusPending.current = false
  }, [cursor])
  const today = keyFor(new Date())
  const allowed = (key: string) => (!min || key >= min) && (!max || key <= max)
  const clamp = (key: string) => (min && key < min ? min : max && key > max ? max : key)
  const year = cursor.getFullYear()
  const month = cursor.getMonth()
  const start = new Date(year, month, 1)
  const count = new Date(year, month + 1, 0).getDate()
  const move = (step: number, focus: boolean) => {
    const next = new Date(year, month + step, 1)
    next.setDate(Math.min(cursor.getDate(), new Date(year, month + step + 1, 0).getDate()))
    setCursor(new Date(clamp(keyFor(next)) + 'T00:00:00'))
    focusPending.current = focus
  }
  const choose = (key: string) => {
    onChange(key)
    setOpen(false)
  }

  return (
    <div className={styles.dateField}>
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type="date"
        value={value}
        min={min}
        max={max}
        onChange={(event) => onChange(event.target.value)}
      />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) setCursor(new Date(clamp(value || today) + 'T00:00:00'))
          setOpen(next)
        }}
      >
        <DialogTrigger className={styles.calendarButton} aria-label={'选择' + label}>
          <CalendarDays size={16} />
        </DialogTrigger>
        <DialogContent
          className={styles.calendar}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            active.current?.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>选择{label}</DialogTitle>
          </DialogHeader>
          <div className={styles.month}>
            <button
              type="button"
              disabled={!!min && keyFor(start) <= min}
              aria-label="上个月"
              onClick={() => move(-1, false)}
            >
              <ChevronLeft size={18} />
            </button>
            <strong aria-live="polite">
              {year} 年 {month + 1} 月
            </strong>
            <button
              type="button"
              disabled={!!max && keyFor(new Date(year, month, count)) >= max}
              aria-label="下个月"
              onClick={() => move(1, false)}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          <div
            className={styles.days}
            onKeyDown={(event) => {
              if (event.key === 'PageUp' || event.key === 'PageDown') {
                event.preventDefault()
                move(event.key === 'PageUp' ? -1 : 1, true)
                return
              }
              const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
              const step = steps[event.key]
              if (!step) return
              event.preventDefault()
              const next = new Date(year, month, cursor.getDate() + step)
              if (!allowed(keyFor(next))) return
              setCursor(next)
              focusPending.current = true
            }}
          >
            {Array.from('一二三四五六日', (day) => (
              <span key={day} aria-hidden="true">
                {day}
              </span>
            ))}
            {Array.from({ length: count }, (_, i) => {
              const key = keyFor(new Date(year, month, i + 1))
              const current = cursor.getDate() === i + 1
              return (
                <button
                  type="button"
                  key={key}
                  ref={current ? active : undefined}
                  style={i ? undefined : { gridColumnStart: start.getDay() || 7 }}
                  disabled={!allowed(key)}
                  tabIndex={current ? 0 : -1}
                  aria-label={key}
                  aria-current={key === today ? 'date' : undefined}
                  aria-pressed={key === value}
                  onClick={() => choose(key)}
                >
                  {i + 1}
                </button>
              )
            })}
          </div>
          <div className={styles.month}>
            <Button type="button" variant="ghost" disabled={!value} onClick={() => choose('')}>
              清除
            </Button>
            <Button type="button" variant="ghost" disabled={!allowed(today)} onClick={() => choose(today)}>
              今天
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
