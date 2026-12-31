'use client'

import { useDownloadRestriction } from '@/components/projects/DownloadPlanDialog'
import { PLAN_ENTITLEMENT_ERROR_CODE } from '@/lib/plan-errors'

import { appAlert, appConfirm } from '@/components/AppDialogProvider'

import { useState, useEffect, useLayoutEffect, useCallback, useRef, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { Download, Trash2, Loader2, FileIcon, FileImage, FileVideo, FileMusic, FileArchive, FileText, FilePlay, Square, CheckSquare, Info, RefreshCw, Replace, FilePlus2, Layers3, Folder, LayoutGrid } from 'lucide-react'
import { formatFileSize } from '@/lib/utils'
import { Button } from './ui/button'
import { apiFetch } from '@/lib/api-client'
import { getActiveTeamId } from '@/lib/team-store'
import { getAccessToken } from '@/lib/token-store'
import { logError } from '@/lib/logging'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from './ui/dialog'
import { Input } from './ui/input'
import { SharedHover } from './ui/SharedHover'
import { buildOverwritePlan, fileNameWithoutExtension, isVideoUpload, overwriteTargetPayload, sortCollectionVideoTargets, type OverwritePlan, type OverwriteTarget, type OverwriteTargetOption } from '@/lib/overwrite-plan'
import { useRetainedValue } from '@/hooks/usePresence'
import { useSlidingIndicator } from '@/hooks/useSlidingIndicator'
import { CollectionVersionChoices, CollectionVideoCover, matchesCollectionSearch, useCollectionPromotionMessage } from './projects/CollectionVersionChoices'
import styles from './projects/CollectionVersionPicker.module.css'

interface ProjectUpload {
  id: string
  fileName: string
  fileSize: string
  fileType: string
  category: string | null
  hasThumbnail: boolean
  uploadedByName: string | null
  uploadedByEmail: string | null
  transcodeStatus: string
  transcodeProgress: number
  transcodeError: string | null
  sourceVideoId: string | null
  createdAt: string
}

interface ProjectUploadsBlockProps {
  projectId: string
  projectTitle: string
  canPromote: boolean
  refreshKey?: number
  onCountChange?: (count: number) => void
  videoTargets: OverwriteTargetOption[]
  folders: CollectionFolder[]
  onRefreshProject?: () => void
}

type CollectionFolder = { id: string; name: string }

function formatDate(dateStr: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(dateStr))
}

function getCategoryLabel(category: string | null, otherLabel: string): string {
  if (!category) return otherLabel
  return category.charAt(0).toUpperCase() + category.slice(1)
}

function getUploadIcon(fileType: string, fileName: string, category: string | null) {
  const ft = fileType?.toLowerCase() || ''
  const fn = fileName.toLowerCase()
  const cat = category?.toLowerCase() || ''

  if (cat === 'thumbnail' || ft.startsWith('image/')) {
    return <FileImage className="w-4 h-4 text-muted-foreground flex-shrink-0" />
  }
  if (cat === 'project') {
    return <FilePlay className="w-4 h-4 text-muted-foreground flex-shrink-0" />
  }
  if (ft.startsWith('video/')) {
    return <FileVideo className="w-4 h-4 text-muted-foreground flex-shrink-0" />
  }
  if (ft.startsWith('audio/')) {
    return <FileMusic className="w-4 h-4 text-muted-foreground flex-shrink-0" />
  }
  if (ft === 'application/zip' || ft === 'application/x-zip-compressed' || fn.endsWith('.zip') || fn.endsWith('.rar') || fn.endsWith('.7z')) {
    return <FileArchive className="w-4 h-4 text-muted-foreground flex-shrink-0" />
  }
  if (ft.startsWith('text/') || fn.endsWith('.srt') || fn.endsWith('.vtt') || fn.endsWith('.txt') || fn.endsWith('.pdf') || fn.endsWith('.doc') || fn.endsWith('.docx')) {
    return <FileText className="w-4 h-4 text-muted-foreground flex-shrink-0" />
  }
  return <FileIcon className="w-4 h-4 text-muted-foreground flex-shrink-0" />
}

type UploadCoverResult = { blob: Blob } | { retryAt: number } | null
const pendingUploadCovers = new Map<string, Promise<UploadCoverResult>>()
let uploadCoverRateLimitedUntil = 0

function uploadCoverRetryAt(header: string | null, fallbackMs: number): number {
  const now = Date.now()
  const retryAt = header && /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? '')
  return Number.isFinite(retryAt) ? retryAt : now + fallbackMs
}

function fetchUploadCover(projectId: string, uploadId: string): Promise<UploadCoverResult> {
  const url = `/api/projects/${projectId}/project-uploads/${uploadId}/download?inline=1&thumb=1`
  const key = JSON.stringify([url, getActiveTeamId(), getAccessToken()])
  const pending = pendingUploadCovers.get(key)
  if (pending) return pending

  const request = apiFetch(url)
    .then(async response => {
      if (response.ok) return { blob: await response.blob() }
      const retryAfter = response.headers.get('Retry-After')
      if (response.status === 429) {
        // The download limiter is shared across all preview rows.
        uploadCoverRateLimitedUntil = Math.max(uploadCoverRateLimitedUntil, uploadCoverRetryAt(retryAfter, 60_000))
        return { retryAt: uploadCoverRateLimitedUntil }
      }
      if (response.status === 503) return { retryAt: uploadCoverRetryAt(retryAfter, 1000) }
      return null
    })
    .catch(() => null)
    .finally(() => pendingUploadCovers.delete(key))
  pendingUploadCovers.set(key, request)
  return request
}

function CollectionUploadCover({ projectId, upload }: { projectId: string; upload: ProjectUpload }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<string | null>(null)
  const canPreview = upload.hasThumbnail || isVideoUpload(upload)
  const uploadId = upload.id

  useEffect(() => {
    if (!canPreview || !ref.current) return
    let active = true
    let visible = false
    let loading = false
    let finished = false
    let objectUrl: string | undefined
    let retryTimer: number | undefined
    let retryAt = 0
    let backoffMs = 1000

    function schedule() {
      window.clearTimeout(retryTimer)
      if (!active || !visible || loading || finished) return
      const wait = Math.max(retryAt, uploadCoverRateLimitedUntil) - Date.now()
      if (wait > 0) {
        retryTimer = window.setTimeout(schedule, Math.min(wait, 2_147_483_647))
      } else {
        void load()
      }
    }

    async function load() {
      loading = true
      const result = await fetchUploadCover(projectId, uploadId)
      loading = false
      if (!active) return
      if (result && 'retryAt' in result) {
        retryAt = Math.max(result.retryAt, Date.now() + backoffMs)
        backoffMs = Math.min(backoffMs * 2, 30_000)
        schedule()
        return
      }
      finished = true
      observer?.disconnect()
      if (!result) return
      objectUrl = URL.createObjectURL(result.blob)
      setImage(objectUrl)
    }

    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      schedule()
    })
    if (observer) observer.observe(ref.current)
    else {
      visible = true
      schedule()
    }

    return () => {
      active = false
      observer?.disconnect()
      window.clearTimeout(retryTimer)
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [canPreview, projectId, uploadId])

  return (
    <span ref={ref} className="flex h-9 w-14 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted sm:h-10 sm:w-16">
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" className="size-full object-cover" onError={() => setImage(null)} />
      ) : getUploadIcon(upload.fileType, upload.fileName, upload.category)}
    </span>
  )
}

function CollectionFolderChoices({ folders, label, rootLabel, selectedId, searching, disabled, onSelect }: {
  folders: CollectionFolder[]
  label: string
  rootLabel: string
  selectedId: string | null
  searching: boolean
  disabled: boolean
  onSelect: (id: string | null) => void
}) {
  const options = [{ id: null, name: rootLabel }, ...folders]
  const activeIndex = searching ? -1 : options.findIndex(folder => folder.id === selectedId)
  const { containerRef, rect } = useSlidingIndicator(activeIndex)
  const scrollerRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const activeButton = scroller?.querySelector('button[aria-pressed="true"]')
    if (!scroller || !activeButton) return
    const viewport = scroller.getBoundingClientRect()
    const button = activeButton.getBoundingClientRect()
    if (button.left < viewport.left) {
      scroller.scrollLeft -= Math.ceil(viewport.left - button.left)
    } else if (button.right > viewport.right) {
      scroller.scrollLeft += Math.ceil(button.right - viewport.right)
    }
  }, [activeIndex])

  return (
    <div ref={scrollerRef} role="group" aria-label={label} className="scrollbar-hidden min-w-0 flex-1 overflow-x-auto overscroll-x-contain border-b border-border md:border-b-0">
      <div ref={containerRef} className="relative inline-flex min-w-max">
        {activeIndex >= 0 && rect && (
          <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-0 z-10 h-[2px] rounded-full bg-primary transition-[transform,width] duration-150 motion-reduce:transition-none" style={{ width: rect.width, transform: `translateX(${rect.left}px)` }} />
        )}
        <SharedHover className="flex items-stretch gap-4 md:gap-5" radius={4}>
          {options.map((folder, index) => (
            <button
              key={folder.id ?? 'root'} type="button" data-segment="" data-hover-item="" aria-pressed={index === activeIndex}
              data-hover-active={index === activeIndex || undefined}
              disabled={disabled} title={folder.name}
              className={`relative inline-flex min-h-[44px] min-w-[44px] max-w-56 shrink-0 items-center gap-1.5 rounded px-0.5 text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring md:min-h-[54px] ${index === activeIndex ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground hover:text-foreground'}`}
              onClick={() => onSelect(folder.id)}
              onKeyDown={event => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                const adjacent = event.key === 'ArrowLeft' ? event.currentTarget.previousElementSibling : event.currentTarget.nextElementSibling
                if (adjacent instanceof HTMLButtonElement) {
                  adjacent.focus({ preventScroll: true })
                  adjacent.click()
                }
              }}
            >
              {folder.id === null ? <LayoutGrid className="size-4 shrink-0" aria-hidden="true" /> : <Folder className="size-4 shrink-0" aria-hidden="true" />}
              <span className="truncate">{folder.name}</span>
            </button>
          ))}
        </SharedHover>
      </div>
    </div>
  )
}

function getUploaderDisplay(upload: ProjectUpload, unknownLabel: string): string {
  return upload.uploadedByName || upload.uploadedByEmail || unknownLabel
}

function clickAnchorDownload(url: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = ''
  a.rel = 'noopener'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

function InlineVersionPanel({ open, id, children }: { open: boolean; id: string; children: ReactNode }) {
  const panel = useRetainedValue(open ? children : null, 200)
  if (!panel.mounted) return null

  return (
    <div id={id} data-state={panel.state} aria-hidden={!open || undefined} inert={!open || undefined} className={styles.inline}>
      <div className="min-h-0 overflow-hidden">{panel.value}</div>
    </div>
  )
}

export default function ProjectUploadsBlock({ projectId, projectTitle, canPromote, refreshKey, onCountChange, videoTargets, folders, onRefreshProject }: ProjectUploadsBlockProps) {
  const restrictDownload = useDownloadRestriction()
  const t = useTranslations('projects')
  const tc = useTranslations('common')
  const promotionMessage = useCollectionPromotionMessage(projectTitle)

  const [uploads, setUploads] = useState<ProjectUpload[]>([])
  const [loading, setLoading] = useState(true)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkDownloading, setBulkDownloading] = useState(false)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [bulkTranscoding, setBulkTranscoding] = useState(false)
  const [transcodingIds, setTranscodingIds] = useState<Set<string>>(new Set())
  const [promotion, setPromotion] = useState<{ uploadId: string; mode: 'version' | 'new' } | null>(null)
  const [promotingId, setPromotingId] = useState<string | null>(null)
  const [promotionTarget, setPromotionTarget] = useState<OverwriteTargetOption | null>(null)
  const [unavailableTargetId, setUnavailableTargetId] = useState<string | null>(null)
  const [targetQuery, setTargetQuery] = useState('')
  const [targetFolderId, setTargetFolderId] = useState<string | null>(null)
  const [targetNotice, setTargetNotice] = useState('')
  const [newVideoName, setNewVideoName] = useState('')
  const promotionTrigger = useRef<HTMLButtonElement | null>(null)
  const promotionInput = useRef<HTMLInputElement>(null)
  const uploadList = useRef<HTMLDivElement>(null)
  const [thumbnailCache] = useState(() => new Map<string, Promise<string | null>>())
  const [bulkOverwriting, setBulkOverwriting] = useState(false)
  const [overwritePlan, setOverwritePlan] = useState<OverwritePlan | null>(null)
  const retainedPlan = useRetainedValue(overwritePlan, 150)
  const [overwriteProgress, setOverwriteProgress] = useState({ done: 0, total: 0 })

  const fetchUploads = useCallback(async () => {
    try {
      const res = await apiFetch(`/api/projects/${projectId}/project-uploads`)
      if (res.ok) {
        const data = await res.json()
        setUploads(data.uploads || [])
      }
    } catch (error) {
      logError('Error fetching project uploads:', error)
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    fetchUploads()
  }, [fetchUploads, refreshKey])

  useEffect(() => {
    if (!uploads.some((upload) => upload.transcodeStatus === 'PROCESSING')) return
    const timer = window.setInterval(() => {
      fetchUploads()
    }, 2500)
    return () => window.clearInterval(timer)
  }, [uploads, fetchUploads])

  useEffect(() => {
    if (!loading) {
      onCountChange?.(uploads.length)
    }
  }, [uploads, loading, onCountChange])

  const handleDownload = async (upload: ProjectUpload) => {
    setDownloadingId(upload.id)
    try {
      // Mint a single-use download token, then navigate the browser directly.
      // This triggers the native save dialog instantly — the previous
      // fetch-into-Blob approach buffered the entire file in the tab first
      // and felt like "the browser is downloading first".
      const res = await apiFetch(
        `/api/projects/${projectId}/project-uploads/${upload.id}/download-token`,
        { method: 'POST' }
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        if (restrictDownload && data.code === PLAN_ENTITLEMENT_ERROR_CODE) {
          return restrictDownload({ kind: 'file', name: upload.fileName, bytes: Number(upload.fileSize) })
        }
        logError('Download token request failed', data)
        return
      }
      const { url } = await res.json()
      clickAnchorDownload(url)
    } catch (error) {
      logError('Error downloading project upload:', error)
    } finally {
      setDownloadingId(null)
    }
  }

  const handleDelete = async (upload: ProjectUpload) => {
    if (!await appConfirm(t('confirmDeleteUpload'))) return
    setDeletingId(upload.id)
    try {
      const res = await apiFetch(`/api/projects/${projectId}/project-uploads?uploadId=${upload.id}`, {
        method: 'DELETE',
      })
      if (res.ok) {
        setUploads((prev) => prev.filter((u) => u.id !== upload.id))
      }
    } catch (error) {
      logError('Error deleting project upload:', error)
    } finally {
      setDeletingId(null)
    }
  }

  const targetLocation = (target: OverwriteTarget) => target.folderName ?? projectTitle
  const targetPath = (target: OverwriteTarget) => `${targetLocation(target)} / ${target.name}`
  const rootVideos = t('collectionVersion.rootVideos')
  const folderDisplayName = (name: string) => /^\p{Nd}+$/u.test(name) ? t('collectionVersion.numberedFolder', { name }) : name
  const pickerLocation = (target: OverwriteTarget) => target.folderName == null ? rootVideos : folderDisplayName(target.folderName)
  const availableTargets = videoTargets.filter(target => target.videoId !== unavailableTargetId)
  const targetOptions = promotionTarget && !availableTargets.some(target => target.videoId === promotionTarget.videoId || target.name === promotionTarget.name)
    ? [...availableTargets, promotionTarget]
    : availableTargets.map(target => {
        if (promotionTarget && (target.videoId === promotionTarget.videoId || target.name === promotionTarget.name)) {
          return { ...target, ...overwriteTargetPayload(promotionTarget) }
        }
        return target
      })
  const inTargetScope = (target: OverwriteTarget, query: string) => query.trim()
    ? matchesCollectionSearch(query, target.name, pickerLocation(target), target.folderId === null ? projectTitle : null)
    : target.folderId === targetFolderId
  const searching = targetQuery.trim().length > 0
  const sourceUpload = uploads.find(upload => upload.id === promotion?.uploadId)
  const scopedTargets = targetOptions.filter(target => inTargetScope(target, targetQuery))
  const visibleTargets = sourceUpload && promotion?.mode === 'version'
    ? sortCollectionVideoTargets(sourceUpload.fileName, scopedTargets)
    : scopedTargets
  const selectedTarget = visibleTargets.find(target => target.videoId === promotionTarget?.videoId)
  const nextVersion = sourceUpload && !sourceUpload.sourceVideoId ? promotionTarget?.nextVersion : null

  const closePromotion = () => {
    if (promotingId) return
    setPromotion(null)
    promotionTrigger.current?.focus()
  }

  const openPromotion = (upload: ProjectUpload, mode: 'version' | 'new', trigger: HTMLButtonElement) => {
    if (promotingId) return
    if (promotion?.uploadId === upload.id && promotion.mode === mode) {
      closePromotion()
      return
    }
    promotionTrigger.current = trigger
    setPromotion({ uploadId: upload.id, mode })
    setPromotionTarget(null)
    setTargetQuery('')
    setTargetFolderId(null)
    setTargetNotice('')
    setNewVideoName(fileNameWithoutExtension(upload.fileName))
  }

  useEffect(() => {
    if (!promotion) return
    const frame = requestAnimationFrame(() => promotionInput.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [promotion])

  const changeTargetQuery = (query: string) => {
    setTargetQuery(query)
    if (promotionTarget && !inTargetScope(promotionTarget, query)) {
      setPromotionTarget(null)
      setTargetNotice('')
    }
  }

  const changeTargetFolder = (folderId: string | null) => {
    setTargetFolderId(folderId)
    setTargetQuery('')
    if (promotionTarget && promotionTarget.folderId !== folderId) {
      setPromotionTarget(null)
      setTargetNotice('')
    }
  }

  const handlePromote = async () => {
    if (!promotion || !canPromote || !sourceUpload || promotingId) return
    const { uploadId, mode } = promotion
    const payload = mode === 'new'
      ? (newVideoName.trim() ? { newVideoName } : null)
      : (selectedTarget
          ? { target: overwriteTargetPayload(selectedTarget), expectedVersion: nextVersion ?? undefined }
          : null)
    if (!payload) return

    setPromotingId(uploadId)
    setTargetNotice('')
    try {
      const res = await apiFetch(
        `/api/projects/${projectId}/project-uploads/${uploadId}/promote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        if (data.code === 'TARGET_MOVED' && data.target && promotionTarget) {
          setPromotionTarget({ ...promotionTarget, ...data.target })
          setTargetQuery('')
          setTargetFolderId(data.target.folderId)
        }
        if (data.code === 'TARGET_DELETED' && promotionTarget) {
          setUnavailableTargetId(promotionTarget.videoId)
          setPromotionTarget(null)
        }
        if (data.code === 'VERSION_CHANGED' && promotionTarget && Number.isInteger(data.version)) {
          setPromotionTarget({ ...promotionTarget, nextVersion: data.version })
        }
        if (res.status === 409) onRefreshProject?.()
        setTargetNotice(promotionMessage(data, res.status, t('promoteUploadFailed')))
        return
      }

      setUploads(prev => prev.filter(upload => upload.id !== uploadId))
      setSelectedIds(prev => new Set([...prev].filter(id => id !== uploadId)))
      setPromotion(null)
      requestAnimationFrame(() => uploadList.current?.focus({ preventScroll: true }))
      onRefreshProject?.()
      void fetchUploads()
    } catch (error) {
      setTargetNotice(t('promoteUploadFailed'))
      logError('Error promoting project upload:', error)
    } finally {
      setPromotingId(null)
    }
  }

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAll = () => {
    if (selectedIds.size === uploads.length) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(uploads.map(u => u.id)))
    }
  }

  const transcodeUpload = async (upload: ProjectUpload) => {
    const videoName = fileNameWithoutExtension(upload.fileName)
    if (!videoName) return

    setTranscodingIds(prev => new Set(prev).add(upload.id))
    try {
      const res = await apiFetch(
        `/api/projects/${projectId}/project-uploads/${upload.id}/promote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoName }),
        }
      )
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(promotionMessage(data, res.status, t('promoteUploadFailed')))
      }

      setUploads(prev => prev.map(item => item.id === upload.id
        ? { ...item, transcodeStatus: 'PROCESSING', transcodeProgress: 0, transcodeError: null }
        : item
      ))
      setSelectedIds(prev => {
        const next = new Set(prev)
        next.delete(upload.id)
        return next
      })
      onRefreshProject?.()
      void fetchUploads()
    } catch (error) {
      appAlert(error instanceof Error ? error.message : t('promoteUploadFailed'))
      logError('Error transcoding project upload:', error)
    } finally {
      setTranscodingIds(prev => {
        const next = new Set(prev)
        next.delete(upload.id)
        return next
      })
    }
  }

  const handleBulkTranscode = async () => {
    setBulkTranscoding(true)
    const targets = uploads.filter(upload => selectedIds.has(upload.id) && isVideoUpload(upload) && upload.transcodeStatus === 'ERROR')
    for (const upload of targets) {
      await transcodeUpload(upload)
    }
    setBulkTranscoding(false)
  }

  const startBulkOverwrite = () => {
    setOverwritePlan(buildOverwritePlan(uploads.filter(upload => selectedIds.has(upload.id)), videoTargets))
  }

  /**
   * One request per file against the same endpoint the single-file dialog uses, in
   * sequence: the server's per-asset version lock and its 50 promotions/hour guard both
   * stay meaningful, and a rejected file costs only itself.
   */
  const confirmBulkOverwrite = async () => {
    if (!overwritePlan?.matches.length) return
    setBulkOverwriting(true)
    setOverwriteProgress({ done: 0, total: overwritePlan.matches.length })
    const errors: string[] = []
    const overwrittenIds = new Set<string>()
    for (const match of overwritePlan.matches) {
      try {
        const res = await apiFetch(
          `/api/projects/${projectId}/project-uploads/${match.uploadId}/promote`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ target: match.target, matchFileName: true }),
          }
        )
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          errors.push(`${match.fileName} · ${promotionMessage(data, res.status, t('overwriteFailed'))}`)
        } else {
          overwrittenIds.add(match.uploadId)
        }
      } catch (error) {
        logError('Error overwriting video version:', error)
        errors.push(`${match.fileName}：${t('overwriteFailed')}`)
      }
      setOverwriteProgress(prev => ({ done: prev.done + 1, total: prev.total }))
    }
    setBulkOverwriting(false)
    setOverwritePlan(null)
    setSelectedIds(prev => new Set([...prev].filter(id => !overwrittenIds.has(id))))
    setUploads(prev => prev.filter(upload => !overwrittenIds.has(upload.id)))
    onRefreshProject?.()
    void fetchUploads()
    // 只报失败：全过一遍时这几行自己就从面板消失了。
    if (errors.length > 0) {
      await appAlert(`${t('overwritePartial', { done: overwrittenIds.size, failed: errors.length })}\n${errors.join('\n')}`)
    }
  }

  const handleBulkDownload = async () => {
    setBulkDownloading(true)
    // Stagger native browser downloads slightly so each save dialog appears
    // separately. Using token-based URLs means each is a single round-trip
    // to mint the token, then the browser streams directly.
    for (const upload of uploads.filter(u => selectedIds.has(u.id))) {
      try {
        const res = await apiFetch(
          `/api/projects/${projectId}/project-uploads/${upload.id}/download-token`,
          { method: 'POST' }
        )
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          if (restrictDownload && data.code === PLAN_ENTITLEMENT_ERROR_CODE) {
            restrictDownload({ kind: 'files', count: selectedIds.size, bytes: 0 })
            break
          }
          continue
        }
        const { url } = await res.json()
        clickAnchorDownload(url)
        // Browsers will batch simultaneous downloads otherwise; small gap helps.
        await new Promise((r) => setTimeout(r, 200))
      } catch (error) {
        logError('Error downloading project upload:', error)
      }
    }
    setBulkDownloading(false)
  }

  const handleBulkDelete = async () => {
    if (!await appConfirm(t('confirmDeleteUpload'))) return
    setBulkDeleting(true)
    for (const id of Array.from(selectedIds)) {
      try {
        const res = await apiFetch(`/api/projects/${projectId}/project-uploads?uploadId=${id}`, { method: 'DELETE' })
        if (res.ok) {
          setUploads(prev => prev.filter(u => u.id !== id))
          setSelectedIds(prev => { const next = new Set(prev); next.delete(id); return next })
        }
      } catch (error) {
        logError('Error deleting project upload:', error)
      }
    }
    setBulkDeleting(false)
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  const allSelected = uploads.length > 0 && selectedIds.size === uploads.length
  const someSelected = selectedIds.size > 0

  return (
    <div ref={uploadList} tabIndex={-1} className="outline-none">
      {uploads.length === 0 ? (
        <div className="text-center py-8 text-sm text-muted-foreground">
          {t('noClientUploads')}
        </div>
      ) : (
        <div className="space-y-2">
          {/* Bulk action bar */}
          {someSelected && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border bg-muted/60 px-2 py-1.5 text-sm">
              <button type="button" onClick={toggleSelectAll} className="flex items-center gap-1.5 text-muted-foreground hover:text-foreground transition-colors">
                {allSelected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
                <span>{selectedIds.size} / {uploads.length}</span>
              </button>
              <div className="flex-1" />
              <Button type="button" variant="outline" size="sm" onClick={handleBulkDownload} disabled={!!promotingId || bulkDownloading || bulkDeleting || bulkOverwriting}>
                {bulkDownloading ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Download className="h-3.5 w-3.5 mr-1" />}
                {tc('download')}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleBulkTranscode} disabled={!!promotingId || bulkTranscoding || bulkDownloading || bulkDeleting || bulkOverwriting}>
                {bulkTranscoding ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <RefreshCw className="h-3.5 w-3.5 mr-1" />}
                重新转码
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={startBulkOverwrite} disabled={!!promotingId || bulkOverwriting || bulkTranscoding || bulkDownloading || bulkDeleting} title={t('bulkOverwrite')}>
                <Replace className="h-3.5 w-3.5 mr-1" />
                {t('bulkOverwrite')}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleBulkDelete} disabled={!!promotingId || bulkDeleting || bulkDownloading || bulkOverwriting} className="text-destructive hover:text-destructive border-destructive/30 hover:border-destructive/60">
                {bulkDeleting ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Trash2 className="h-3.5 w-3.5 mr-1" />}
                {tc('delete')}
              </Button>
            </div>
          )}

          <div className="space-y-2">
          {uploads.map((upload) => {
            const uploader = getUploaderDisplay(upload, t('unknownUploader'))
            const isSelected = selectedIds.has(upload.id)
            const activePromotion = promotion?.uploadId === upload.id ? promotion : null
            const panelId = `upload-version-${upload.id}`
            const canAdd = canPromote && isVideoUpload(upload) && upload.transcodeStatus !== 'PROCESSING'
            const editingDisabled = !!promotingId || bulkOverwriting || bulkDeleting || bulkTranscoding || transcodingIds.has(upload.id)
            return (
              <div
                key={upload.id}
                className={`overflow-hidden rounded-lg border bg-card ${isSelected ? 'ring-1 ring-primary/30' : ''}`}
                data-collection-upload={upload.id}
              >
                <div className={`grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-2.5 px-3 py-2.5 xl:flex xl:gap-3 ${activePromotion ? 'bg-muted/45' : ''}`}>
                <button
                  type="button"
                  onClick={() => toggleSelect(upload.id)}
                  className="flex-shrink-0 text-muted-foreground hover:text-primary transition-colors"
                  aria-label={tc('select')}
                  aria-pressed={isSelected}
                >
                  {isSelected ? <CheckSquare className="w-4 h-4 text-primary" /> : <Square className="w-4 h-4" />}
                </button>

                <CollectionUploadCover key={String(upload.hasThumbnail)} projectId={projectId} upload={upload} />

                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold [overflow-wrap:anywhere]">{upload.fileName}</p>
                  <p className="text-xs text-muted-foreground">{formatFileSize(Number(upload.fileSize))}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {formatDate(upload.createdAt)}
                  </p>
                  {upload.transcodeStatus === 'READY' && (
                    <p className="mt-1 text-xs font-medium text-success">
                      {t(upload.sourceVideoId ? 'collectionVersion.readyRetained' : 'collectionVersion.ready')}
                    </p>
                  )}
                  {upload.transcodeStatus === 'PROCESSING' && (
                    <p className="mt-1 flex items-center gap-1 text-xs font-medium text-primary">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      正在转码中...
                    </p>
                  )}
                  {upload.transcodeStatus === 'ERROR' && (
                    <p className="mt-1 text-xs text-destructive">{upload.transcodeError || '转码失败，请重试'}</p>
                  )}
                </div>

                <div className="col-span-full flex shrink-0 flex-wrap items-center gap-1">
                  {canAdd && (
                    <>
                      <Button
                        type="button" variant="outline" size="sm" disabled={editingDisabled}
                        aria-expanded={activePromotion?.mode === 'version'} aria-controls={activePromotion ? panelId : undefined}
                        onClick={event => openPromotion(upload, 'version', event.currentTarget)}
                      >
                        <Layers3 />{t('collectionVersion.add')}
                      </Button>
                      <Button
                        type="button" variant="ghost" size="sm" disabled={editingDisabled}
                        aria-expanded={activePromotion?.mode === 'new'} aria-controls={activePromotion ? panelId : undefined}
                        onClick={event => openPromotion(upload, 'new', event.currentTarget)}
                      >
                        <FilePlus2 />{t('collectionVersion.create')}
                      </Button>
                    </>
                  )}
                  {canAdd && upload.transcodeStatus === 'ERROR' && (
                    <Button type="button" size="icon" variant="ghost" onClick={() => void transcodeUpload(upload)} disabled={editingDisabled} aria-label={t('collectionVersion.retryTranscode')} title={t('collectionVersion.retryTranscode')}>
                      <RefreshCw />
                    </Button>
                  )}
                  <Dialog>
                    <DialogTrigger asChild>
                      <button
                        type="button"
                        className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                        title={tc('details')}
                        aria-label={tc('details')}
                      >
                        <Info className="w-4 h-4" />
                      </button>
                    </DialogTrigger>
                    <DialogContent className="sm:max-w-md">
                      <DialogHeader>
                        <DialogTitle>{tc('details')}</DialogTitle>
                      </DialogHeader>
                      <div className="space-y-3 text-sm">
                        <div>
                          <p className="text-xs text-muted-foreground">{tc('name')}</p>
                          <p className="break-all">{upload.fileName}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">{tc('type')}</p>
                          <p>{upload.fileType || getCategoryLabel(upload.category, t('otherCategory'))}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">{tc('details')}</p>
                          <p>{formatFileSize(Number(upload.fileSize))} • {getCategoryLabel(upload.category, t('otherCategory'))}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">{t('uploadedBy')}</p>
                          <p className="break-all">{uploader}</p>
                          {upload.uploadedByEmail && upload.uploadedByName && (
                            <>
                              <p className="text-xs text-muted-foreground mt-2">{tc('email')}</p>
                              <p className="text-xs text-muted-foreground break-all">{upload.uploadedByEmail}</p>
                            </>
                          )}
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground">{t('uploadedAt')}</p>
                          <p>{formatDate(upload.createdAt)}</p>
                        </div>
                      </div>
                    </DialogContent>
                  </Dialog>
                  <button
                    type="button"
                    onClick={() => handleDownload(upload)}
                    disabled={downloadingId === upload.id}
                    className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
                    title={tc('download')}
                  >
                    {downloadingId === upload.id
                      ? <Loader2 className="w-4 h-4 animate-spin" />
                      : <Download className="w-4 h-4" />
                    }
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(upload)}
                    disabled={deletingId === upload.id || promotingId === upload.id}
                    className="p-1.5 rounded hover:bg-destructive-visible text-destructive transition-colors disabled:opacity-50"
                    title={tc('delete')}
                  >
                    {deletingId === upload.id
                      ? <Loader2 className="w-4 h-4 animate-spin" />
                      : <Trash2 className="w-4 h-4" />
                    }
                  </button>
                </div>
                </div>
                <InlineVersionPanel id={panelId} open={!!activePromotion && canAdd}>
                  {activePromotion && (
                    <div className={`border-t border-border bg-background/45 px-3 pb-3 sm:px-5 ${activePromotion.mode === 'version' ? 'space-y-2' : 'space-y-3 pt-3'}`} onKeyDown={event => {
                      if (event.key === 'Escape' && !promotingId) {
                        event.stopPropagation()
                        closePromotion()
                      }
                    }}>
                      {activePromotion.mode === 'version' ? (
                          <CollectionVersionChoices
                            label={t('collectionVersion.chooseVideo')}
                            searchLabel={t('collectionVersion.searchVideos')}
                            query={targetQuery}
                            onQueryChange={changeTargetQuery}
                            searchScope={searching ? t('collectionVersion.searchEntireProject') : ''}
                            folderControls={<CollectionFolderChoices
                              folders={folders.map(folder => ({ ...folder, name: folderDisplayName(folder.name) }))}
                              label={t('collectionVersion.browseFolders')} rootLabel={rootVideos}
                              selectedId={targetFolderId} searching={searching} disabled={!!promotingId} onSelect={changeTargetFolder}
                            />}
                            choices={visibleTargets.map(target => ({
                              id: target.videoId,
                              name: target.name,
                              detail: searching ? pickerLocation(target) : undefined,
                              version: target.versionLabel,
                              cover: <CollectionVideoCover projectId={projectId} videoId={target.coverVideoId} cache={thumbnailCache} />,
                            }))}
                            selectedId={selectedTarget?.videoId ?? null}
                            onSelect={id => {
                              setPromotionTarget(visibleTargets.find(target => target.videoId === id) ?? null)
                              setTargetNotice('')
                            }}
                            empty={t(searching ? 'collectionVersion.noSearchResults' : 'collectionVersion.noVideosInFolder')}
                            disabled={!!promotingId}
                            searchRef={promotionInput}
                          />
                      ) : (
                        <div className="space-y-1.5">
                          <h3 className="text-sm font-semibold">{t('collectionVersion.create')}</h3>
                          <label className="text-sm font-medium" htmlFor={`${panelId}-name`}>{t('newVideoName')}</label>
                          <Input ref={promotionInput} id={`${panelId}-name`} value={newVideoName} onChange={event => setNewVideoName(event.target.value)} maxLength={255} disabled={!!promotingId} className="text-[16px] sm:text-sm" />
                        </div>
                      )}
                      {targetNotice && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{targetNotice}</p>}
                      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3 sm:justify-between">
                        {activePromotion.mode === 'version' && <p className="mr-auto text-sm text-muted-foreground">{t('collectionVersion.keepHistory')}</p>}
                        <div className="ml-auto flex max-w-full flex-wrap justify-end gap-2">
                          <Button type="button" variant="outline" size="sm" onClick={closePromotion} disabled={!!promotingId}>{tc('cancel')}</Button>
                          <Button
                            type="button" size="sm" onClick={() => void handlePromote()}
                            className="h-auto min-h-9 max-w-full whitespace-normal text-left [overflow-wrap:anywhere]"
                            disabled={!!promotingId || (activePromotion.mode === 'version' ? !selectedTarget : !newVideoName.trim())}
                          >
                            {promotingId && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                            {activePromotion.mode === 'new' ? t('collectionVersion.create') : selectedTarget && nextVersion
                              ? t('collectionVersion.addVersionNumber', { version: `v${nextVersion}` })
                              : selectedTarget ? t('collectionVersion.addToTarget', { name: selectedTarget.name }) : t('collectionVersion.add')}
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </InlineVersionPanel>
              </div>
            )
          })}
          </div>
        </div>
      )}

      <Dialog open={!!overwritePlan} onOpenChange={(open) => !open && !bulkOverwriting && setOverwritePlan(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('overwriteConfirmTitle')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {retainedPlan.value?.matches.length
                ? t('overwriteConfirmDescription', { count: retainedPlan.value.matches.length })
                : t('overwriteNothingMatched')}
            </p>
            <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
              {retainedPlan.value?.matches.map(match => (
                <li key={match.uploadId} className="px-3 py-2">
                  <p className="break-all text-sm">{match.fileName}</p>
                  <p className="mt-0.5 break-all text-xs text-muted-foreground">
                    {t('overwriteInto')}{' '}
                    <span className="font-medium text-foreground">{targetPath(match.target)}</span>
                  </p>
                </li>
              ))}
              {retainedPlan.value?.skipped.map(file => (
                <li key={file.uploadId} className="px-3 py-2">
                  <p className="break-all text-sm">{file.fileName}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{t(`overwriteSkip.${file.reason}`)}</p>
                </li>
              ))}
            </ul>
            {!!retainedPlan.value?.skipped.length && (
              <p className="text-xs text-muted-foreground">
                {t('overwriteSkipped', { count: retainedPlan.value.skipped.length })}
              </p>
            )}
            <div data-dialog-actions="" className="flex flex-wrap justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setOverwritePlan(null)} disabled={bulkOverwriting}>{tc('cancel')}</Button>
              <Button onClick={confirmBulkOverwrite} disabled={bulkOverwriting || !overwritePlan?.matches.length}>
                {bulkOverwriting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Replace className="h-4 w-4" />}
                {bulkOverwriting
                  ? t('overwriteProgress', { done: overwriteProgress.done, total: overwriteProgress.total })
                  : t('bulkOverwrite')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
