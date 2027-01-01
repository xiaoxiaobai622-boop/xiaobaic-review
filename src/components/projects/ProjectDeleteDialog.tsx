'use client'

import { startTransition, useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { useRetainedValue } from '@/hooks/usePresence'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { apiDelete, ApiError } from '@/lib/api-client'
import { logError } from '@/lib/logging'
import styles from './ProjectDeleteDialog.module.css'

type Target = { id: string; title: string; isSystemSample?: boolean }
type Props = {
  target: Target | null
  disabled?: boolean
  doubleConfirm?: boolean
  recycleBinTeamId?: string
  onClose: () => void
  onDeleted: (id: string) => void | Promise<void>
}

export default function ProjectDeleteDialog({ target, ...props }: Props) {
  const { open, value } = useRetainedValue(target)
  return value && <DeletePrompt key={value.id} {...props} open={open} target={value} />
}

function DeletePrompt({ open, target, disabled, doubleConfirm, recycleBinTeamId, onClose, onDeleted }:
  Omit<Props, 'target'> & { open: boolean; target: Target }) {
  const t = useTranslations('projects')
  const tc = useTranslations('common')
  const [stage, setStage] = useState<'confirm' | 'warning' | 'deleting' | 'refreshing'>('confirm')
  const [error, setError] = useState('')
  const cancel = useRef<HTMLButtonElement>(null)
  const pending = stage === 'deleting' || stage === 'refreshing'
  const moving = !recycleBinTeamId && target.isSystemSample
  const title = recycleBinTeamId ? t('projectRecycle.deleteTitle') : moving ? t('projectRecycle.move') : t('deleteConfirmTitle')
  const label = recycleBinTeamId ? t('projectRecycle.delete') : moving ? t('projectRecycle.move') : tc('delete')
  const message = recycleBinTeamId ? 'projectRecycle.deleteConfirm' : moving ? 'projectRecycle.moveConfirm' : 'deleteConfirmBody'
  const status = stage === 'refreshing' ? t('deleteRefreshing') : moving ? t('deleteMoving') : t('deletePending')

  async function submit() {
    if (!open || disabled || pending) return
    if (doubleConfirm && !moving && stage === 'confirm') {
      cancel.current?.focus()
      setStage('warning')
      return
    }
    setError('')
    setStage('deleting')
    try {
      if (recycleBinTeamId) {
        await apiDelete('/api/projects/recycle-bin?itemId=' + encodeURIComponent(target.id), {
          headers: { 'x-team-id': recycleBinTeamId },
        })
      } else {
        await apiDelete('/api/projects/' + target.id)
      }
    } catch (reason) {
      logError('Failed to remove project:', reason)
      setError(reason instanceof ApiError ? reason.message : t('deleteUnconfirmed'))
      setStage('confirm')
      return
    }

    // The DELETE response confirms removal. Never retry it on a list refresh failure.
    setStage('refreshing')
    startTransition(async () => {
      try {
        await onDeleted(target.id)
      } finally {
        onClose()
      }
    })
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!next && !pending) onClose() }}>
      <DialogContent className="sm:max-w-[400px]" hideClose={pending}>
        <DialogHeader>
          <DialogTitle aria-live="polite">{pending ? status : title}</DialogTitle>
          <DialogDescription className={pending ? 'line-clamp-2' : undefined}>
            {pending ? target.title : stage === 'warning' ? t('deleteLastWarning') : t(message, { title: target.title })}
          </DialogDescription>
        </DialogHeader>
        {pending ? (
          <DeleteProgress label={status} />
        ) : (
          <>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <DialogFooter>
              <Button type="button" ref={cancel} variant="ghost" onClick={onClose}>{tc('cancel')}</Button>
              <Button type="button" variant="destructive" onClick={event => { if (event.detail < 2) void submit() }} disabled={disabled}>
                {stage === 'warning' ? t('projectRecycle.delete') : label}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function DeleteProgress({ label }: { label: string }) {
  const t = useTranslations('projects')
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const timer = window.setInterval(() => setSeconds(Math.round((performance.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])

  return (
    <div className="space-y-3">
      <div className="h-1.5 overflow-hidden rounded-full bg-primary/15" role="progressbar" aria-label={label}>
        <div className={styles.indicator} />
      </div>
      <div className="flex items-center justify-between gap-3 text-[13px] text-muted-foreground">
        <span>{t('deleteWaiting')}</span>
        {seconds > 0 && <span role="timer" className="shrink-0 tabular-nums">{t('deleteElapsed', { seconds })}</span>}
      </div>
      {seconds >= 15 && (
        <a
          href="/studio/projects"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-[48px] items-center gap-2 text-sm text-foreground underline underline-offset-4"
        >
          {t('deleteCheckList')}<ExternalLink className="size-4 shrink-0" aria-hidden />
        </a>
      )}
    </div>
  )
}
