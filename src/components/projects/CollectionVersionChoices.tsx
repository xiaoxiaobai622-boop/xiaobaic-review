'use client'

import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react'
import { Check, FileVideo, Search } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { SharedHover } from '@/components/ui/SharedHover'
import { Input } from '@/components/ui/input'
import { apiFetch } from '@/lib/api-client'
import type { OverwriteTarget } from '@/lib/overwrite-plan'
import styles from './CollectionVersionPicker.module.css'

export function matchesCollectionSearch(query: string, ...terms: Array<string | null>) {
  const searchable = terms.filter(Boolean).join(' ').normalize('NFKC').toLowerCase()
  return query.normalize('NFKC').trim().toLowerCase().split(/\s+/).every(word => searchable.includes(word))
}

export function useCollectionPromotionMessage(projectTitle: string) {
  const t = useTranslations('projects')

  return (data: { code?: string; error?: string; target?: OverwriteTarget; version?: number }, status: number, fallback: string) => {
    switch (data.code) {
      case 'TARGET_MOVED':
        if (data.target) return t('overwriteTargetMoved', { path: `${data.target.folderName ?? projectTitle} / ${data.target.name}` })
        break
      case 'TARGET_DELETED': return t('overwriteTargetDeleted')
      case 'TARGET_NOT_UNIQUE': return t('overwriteTargetNotUnique')
      case 'NAME_IN_USE': return t('overwriteNameInUse')
      case 'VERSION_CHANGED': return t('collectionVersion.versionChanged', { version: `v${data.version}` })
      case 'MAX_REVISIONS': return t('collectionVersion.versionLimit')
      case 'PROJECT_APPROVED': return t('collectionVersion.projectApproved')
      case 'COLLECTED_FILE_UNAVAILABLE': return t('collectionVersion.fileUnavailable')
      case 'PROJECT_NOT_FOUND': return t('projectNotFound')
      case 'TEAM_DISABLED': return t('teamDisabled')
      case 'TEAM_EXPIRED': return t('teamExpired')
    }
    if (status === 401 || status === 403) return t('collectionVersion.permissionDenied')
    if (status === 429) return t('tooManyRequestsGeneric')
    return data.error || fallback
  }
}

type Choice = {
  id: string
  name: string
  detail?: string
  version?: string
  cover?: ReactNode
}

export function CollectionVersionChoices({
  label, searchLabel, query, onQueryChange, searchScope, folderControls, choices, selectedId, onSelect, empty, disabled, searchRef,
}: {
  label: string
  searchLabel: string
  query: string
  onQueryChange: (query: string) => void
  searchScope?: string
  folderControls?: ReactNode
  choices: Choice[]
  selectedId: string | null
  onSelect: (id: string) => void
  empty: string
  disabled?: boolean
  searchRef?: Ref<HTMLInputElement>
}) {
  const id = useId()

  return (
    <div className="min-w-0 space-y-2">
      <div className={folderControls ? `${styles.folderToolbar} grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2.5 border-b border-border pb-2.5 md:flex md:items-center md:gap-5 md:border-b-0 md:pb-0` : undefined}>
        {folderControls}
        <div className={folderControls ? 'relative min-w-0 md:w-[min(292px,40%)] md:shrink-0' : 'relative'}>
          <label htmlFor={id} className="sr-only">{searchLabel}</label>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef} id={id} type="search" value={query} onChange={event => onQueryChange(event.target.value)}
            placeholder={searchLabel} className={folderControls ? 'h-[36px] rounded-md pl-9 text-base md:h-[32px] md:text-sm' : 'h-10 pl-9 text-[16px] sm:text-sm'}
            disabled={disabled} autoComplete="off" aria-describedby={searchScope ? `${id}-scope` : undefined}
          />
        </div>
      </div>
      {searchScope !== undefined && (
        <p id={`${id}-scope`} role="status" className="text-xs text-muted-foreground empty:sr-only">{searchScope}</p>
      )}
      <fieldset aria-label={label} disabled={disabled} className="min-w-0">
        {choices.length ? (
          <div className="scrollbar-hidden max-h-[min(19rem,36dvh)] overflow-y-auto overscroll-contain p-0.5">
            <SharedHover className="space-y-0.5" radius={8}>
              {choices.map(choice => {
                const checked = choice.id === selectedId
                return (
                  <label
                    key={choice.id}
                    data-hover-item=""
                    data-hover-active={checked || undefined}
                    aria-disabled={disabled || undefined}
                    className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-ring ${checked ? 'bg-accent' : ''} ${disabled ? 'cursor-default' : 'cursor-pointer'}`}
                  >
                    <input type="radio" className="sr-only" name={id} checked={checked} onChange={() => onSelect(choice.id)} />
                    {choice.cover ?? (
                      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                        <FileVideo className="size-4" aria-hidden="true" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold [overflow-wrap:anywhere]">{choice.name}</span>
                      {choice.detail && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{choice.detail}</span>}
                    </span>
                    {choice.version && <span className="max-w-20 truncate text-xs tabular-nums text-muted-foreground" title={choice.version}>{choice.version}</span>}
                    <span aria-hidden="true" className={`grid size-5 shrink-0 place-items-center rounded-full border ${checked ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground'}`}>
                      {checked && <Check className="size-3.5" strokeWidth={2.5} />}
                    </span>
                  </label>
                )
              })}
            </SharedHover>
          </div>
        ) : (
          <p role="status" className="rounded-md border border-dashed border-border px-3 py-5 text-sm text-muted-foreground">{empty}</p>
        )}
      </fieldset>
    </div>
  )
}

export function CollectionVideoCover({
  projectId, videoId, cache,
}: {
  projectId: string
  videoId: string | null
  cache: Map<string, Promise<string | null>>
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<{ videoId: string; url: string } | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const source = image?.videoId === videoId ? image.url : null

  useEffect(() => {
    if (!videoId || !ref.current) return
    let active = true
    const load = () => {
      let request = cache.get(videoId)
      if (!request) {
        const params = new URLSearchParams({ projectId, videoId, quality: 'thumbnail' })
        request = apiFetch(`/api/studio/video-token?${params}`, { cache: 'no-store' })
          .then(async response => {
            if (!response.ok) return null
            const { token } = await response.json()
            return typeof token === 'string' ? `/api/content/${token}` : null
          })
          .catch(() => null)
        cache.set(videoId, request)
      }
      void request.then(url => {
        if (active && url) setImage({ videoId, url })
      })
    }
    if (typeof IntersectionObserver === 'undefined') {
      load()
      return () => { active = false }
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      load()
    })
    observer.observe(ref.current)
    return () => { active = false; observer.disconnect() }
  }, [cache, projectId, videoId])

  return (
    <span ref={ref} className="relative grid aspect-video w-12 shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground sm:w-16">
      {source && source !== failedUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={source} onError={() => setFailedUrl(source)} className="absolute inset-0 size-full object-cover" alt="" />
      ) : (
        <FileVideo className="size-4" aria-hidden="true" />
      )}
    </span>
  )
}
