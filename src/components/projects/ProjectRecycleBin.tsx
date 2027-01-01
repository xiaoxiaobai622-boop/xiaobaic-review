'use client'

import { useEffect, useState } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import ProjectDeleteDialog from './ProjectDeleteDialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { apiFetch, apiPost } from '@/lib/api-client'

type Item = { id: string; itemName: string; expiresAt: string; canRestore: boolean }
const endpoint = '/api/projects/recycle-bin'

export default function ProjectRecycleBin({ teamId, onRestored, compact = false }: { teamId: string; onRestored: () => void; compact?: boolean }) {
  const t = useTranslations('projects.projectRecycle')
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Item[] | null>(null)
  const [error, setError] = useState(false)
  const [notice, setNotice] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    void apiFetch(endpoint, { headers: { 'x-team-id': teamId }, signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Could not load recycled projects')
        const data = await response.json()
        if (!controller.signal.aborted) setItems(data.items)
      })
      .catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [open, teamId])

  async function restore(item: Item) {
    setBusy(true)
    setError(false)
    setNotice('')
    const init = { headers: { 'x-team-id': teamId } }
    try {
      await apiPost(endpoint, { itemId: item.id }, init)
      setItems(current => current?.filter(row => row.id !== item.id) ?? [])
      setNotice(t('restored'))
      onRestored()
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open={open} onOpenChange={value => {
    if (value) {
      setItems(null)
      setError(false)
      setNotice('')
    }
    setOpen(value)
  }}>
    <DialogTrigger asChild>
      <Button
        variant="ghost"
        className={compact
          ? 'h-10 w-full px-0 text-muted-foreground [@media(any-pointer:coarse)]:min-h-[48px]'
          : 'h-10 justify-start gap-2 px-3 text-muted-foreground [@media(any-pointer:coarse)]:min-h-[48px]'}
        aria-label={t('title')}
        title={t('title')}
      >
        <Trash2 className="h-4 w-4" aria-hidden="true" />
        {!compact && <span>{t('title')}</span>}
      </Button>
    </DialogTrigger>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader className="pe-6">
        <DialogTitle>{t('title')}</DialogTitle>
        <DialogDescription>{t('description')}</DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className="text-sm text-destructive">{t('error')}</p>}
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {!items && !error && <p role="status" className="text-sm text-muted-foreground">{t('loading')}</p>}
      {items?.length === 0 && <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">{t('empty')}</p>}
      {items && items.length > 0 && <ul className="divide-y divide-border rounded-md border border-border" aria-busy={busy}>
        {items.map(item => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-3">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{item.itemName}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t('expires', { date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(item.expiresAt)) })}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" disabled={busy || !item.canRestore} onClick={() => void restore(item)}>
                <RotateCcw aria-hidden="true" />{t('restore')}
              </Button>
              <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => setDeleteTarget({ id: item.id, title: item.itemName })}>
                {t('delete')}
              </Button>
            </div>
          </li>
        ))}
      </ul>}
      <ProjectDeleteDialog
        target={deleteTarget}
        recycleBinTeamId={teamId}
        onClose={() => setDeleteTarget(null)}
        onDeleted={id => {
          setError(false)
          setItems(current => current?.filter(row => row.id !== id) ?? [])
          setNotice(t('deleted'))
        }}
      />
    </DialogContent>
  </Dialog>
}
