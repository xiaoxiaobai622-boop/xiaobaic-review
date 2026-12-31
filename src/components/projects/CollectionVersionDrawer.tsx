'use client'

import { useEffect, useRef, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { useLocale, useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useRetainedValue } from '@/hooks/usePresence'
import { apiFetch } from '@/lib/api-client'
import { isVideoUpload, overwriteTargetPayload, type CollectableFile, type OverwriteTargetOption } from '@/lib/overwrite-plan'
import { CollectionVersionChoices, matchesCollectionSearch, useCollectionPromotionMessage } from './CollectionVersionChoices'
import styles from './CollectionVersionPicker.module.css'

type CollectedUpload = CollectableFile & { id: string; createdAt: string; sourceVideoId: string | null }

export function CollectionVersionDrawer({
  projectId, projectTitle, picker, onClose, onRestoreFocus, onPromoted, onTargetUnavailable,
}: {
  projectId: string
  projectTitle: string
  picker: { target: OverwriteTargetOption; sequence: number } | null
  onClose: () => void
  onRestoreFocus: () => void
  onPromoted: () => void
  onTargetUnavailable: () => void
}) {
  const retained = useRetainedValue(picker, 150)

  return (
    <CollectionVersionDialog
      key={retained.value?.sequence}
      open={retained.open}
      target={retained.value?.target ?? null}
      projectId={projectId}
      projectTitle={projectTitle}
      onClose={onClose}
      onRestoreFocus={onRestoreFocus}
      onPromoted={onPromoted}
      onTargetUnavailable={onTargetUnavailable}
    />
  )
}

function CollectionVersionDialog({
  projectId, projectTitle, target, open, onClose, onRestoreFocus, onPromoted, onTargetUnavailable,
}: {
  projectId: string
  projectTitle: string
  target: OverwriteTargetOption | null
  open: boolean
  onClose: () => void
  onRestoreFocus: () => void
  onPromoted: () => void
  onTargetUnavailable: () => void
}) {
  const t = useTranslations('projects')
  const tv = useTranslations('videos')
  const tc = useTranslations('common')
  const locale = useLocale()
  const promotionMessage = useCollectionPromotionMessage(projectTitle)
  const search = useRef<HTMLInputElement>(null)
  const [confirmedTarget, setConfirmedTarget] = useState(target)
  const [uploads, setUploads] = useState<CollectedUpload[]>([])
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [requestCount, setRequestCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [notice, setNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const visible = uploads.filter(upload => matchesCollectionSearch(query, upload.fileName))
  const selectedUpload = visible.find(upload => upload.id === selectedId)
  const nextVersion = selectedUpload && !selectedUpload.sourceVideoId ? confirmedTarget?.nextVersion : null
  const location = confirmedTarget?.folderName ?? projectTitle
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Shanghai' })

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const load = async () => {
      try {
        const response = await apiFetch(`/api/projects/${projectId}/project-uploads`, { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw new Error('Failed to load collection')
        const data = await response.json()
        if (!controller.signal.aborted) {
          setUploads((data.uploads || []).filter((item: CollectedUpload) => isVideoUpload(item) && item.transcodeStatus !== 'PROCESSING'))
        }
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [open, projectId, requestCount])

  const handleSubmit = async () => {
    if (!confirmedTarget || !selectedUpload || submitting) return
    setSubmitting(true)
    setNotice('')
    try {
      const response = await apiFetch(`/api/projects/${projectId}/project-uploads/${selectedUpload.id}/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: overwriteTargetPayload(confirmedTarget), expectedVersion: nextVersion ?? undefined }),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        if (data.code === 'TARGET_MOVED' && data.target) {
          setConfirmedTarget({ ...confirmedTarget, ...data.target })
        } else if (data.code === 'TARGET_DELETED') {
          setConfirmedTarget(null)
          onTargetUnavailable()
        } else if (data.code === 'VERSION_CHANGED' && Number.isInteger(data.version)) {
          setConfirmedTarget({ ...confirmedTarget, nextVersion: data.version })
        }
        setNotice(promotionMessage(data, response.status, tv('collectionReplaceFailed')))
        return
      }
      onPromoted()
      onClose()
    } catch {
      setNotice(tv('collectionReplaceFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  const shownTarget = confirmedTarget ?? target
  return (
    <Dialog open={open} onOpenChange={next => { if (!next && !submitting) onClose() }}>
      <DialogContent
        hideClose
        inert={!open || undefined}
        aria-hidden={!open || undefined}
        className={`${styles.drawer} left-auto right-0 top-0 flex h-dvh max-h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-y-0 border-r-0 p-0 sm:max-w-[34rem] sm:p-0`}
        onOpenAutoFocus={event => {
          if (!search.current) return
          event.preventDefault()
          search.current.focus()
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          onRestoreFocus()
        }}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-4 py-4 sm:px-6">
          <DialogHeader className="min-w-0 text-left">
            <DialogTitle className="leading-snug [overflow-wrap:anywhere]">
              {t('collectionVersion.forTarget', { name: shownTarget?.name ?? '' })}
            </DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">
              {t('collectionVersion.locationAndVersion', { location: shownTarget?.folderName ?? location, version: shownTarget?.versionLabel ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="icon" className="rounded-full [@media(any-pointer:coarse)]:min-h-[54px] [@media(any-pointer:coarse)]:min-w-[54px]" aria-label={tc('close')} disabled={submitting}><X /></Button>
          </DialogClose>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 sm:px-6">
          <h3 className="text-sm font-semibold">{t('collectionVersion.chooseUpload')}</h3>
          <CollectionVersionChoices
            label={t('collectionVersion.chooseUpload')} searchLabel={t('collectionVersion.searchUploads')} searchRef={search}
            query={query} onQueryChange={value => {
              setQuery(value)
              if (selectedId && !uploads.some(item => item.id === selectedId && matchesCollectionSearch(value, item.fileName))) setSelectedId(null)
            }}
            choices={visible.map(item => ({ id: item.id, name: item.fileName, detail: dateFormat.format(new Date(item.createdAt)) }))}
            selectedId={selectedId} onSelect={setSelectedId}
            empty={loading ? tc('loading') : loadFailed ? tv('collectionLoadFailed') : query.trim()
              ? t('collectionVersion.noSearchResults') : tv('noCollectedVideos')}
            disabled={submitting || !confirmedTarget}
          />
          {loadFailed && (
            <Button type="button" variant="outline" size="sm" onClick={() => {
              setLoading(true)
              setLoadFailed(false)
              setRequestCount(count => count + 1)
            }}>{tc('retry')}</Button>
          )}
          {notice && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{notice}</p>}
        </div>
        <div data-dialog-actions="" className={`flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-4 pt-4 sm:px-6 ${
          process.env.NODE_ENV === 'development'
            ? 'pb-[calc(4.5rem+env(safe-area-inset-bottom))]'
            : 'pb-[calc(1rem+env(safe-area-inset-bottom))]'
        }`}>
          <p className="mr-auto basis-full text-sm text-muted-foreground sm:basis-auto">{t('collectionVersion.keepHistory')}</p>
          <Button type="button" variant="ghost" disabled={submitting} onClick={onClose}>{tc('cancel')}</Button>
          <Button type="button" size="sm" disabled={!confirmedTarget || !selectedUpload || submitting} onClick={() => void handleSubmit()}>
            {submitting && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {nextVersion ? t('collectionVersion.addVersionNumber', { version: `v${nextVersion}` }) : t('collectionVersion.confirm')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
