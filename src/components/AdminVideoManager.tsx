'use client'

import { appAlert, appConfirm } from '@/components/AppDialogProvider'

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { Card, CardContent, CardHeader, CardTitle } from './ui/card'
import { Button } from './ui/button'
import { ChevronRight, ChevronUp, Video, Check, CheckCircle2, Loader2, Pencil, Trash2, Upload, GitCompareArrows, MessageSquare, Play, ExternalLink, Layers3, FolderInput, Clock3, Share2, ListChecks, CircleOff } from 'lucide-react'
import VideoUpload from './VideoUpload'
import VideoList from './VideoList'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import motion from '@/components/ui/surface-motion.module.css'
import { Input } from './ui/input'
import { VideoUploadModal } from './VideoUploadModal'
import { cn, formatFileSize } from '@/lib/utils'
import { groupBy, toSorted } from '@/lib/array-compat'
import { useRouter } from 'next/navigation'
import { apiPatch, apiFetch, apiDelete } from '@/lib/api-client'
import { FILE_LIMITS } from '@/lib/file-validation'
import { useTranslations } from 'next-intl'
import VideoComparison, { type VideoComparisonComment } from './VideoComparison'
import { useHlsSource, type PlaybackFailureCause } from '@/hooks/useHlsSource'
import { useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { usePresence, useRetainedValue } from '@/hooks/usePresence'
import { useSubmenuClamp } from '@/hooks/useSubmenuClamp'
import OverlayMenu from '@/components/OverlayMenu'
import { SharedHover } from '@/components/ui/SharedHover'
import { isEditableContextTarget, contextMenuPoint as contextMenuPointFromEvent, elementContextPoint, type ContextMenuPoint } from '@/lib/context-menu'
import { pickQuickPreviewSource, type QuickPreviewSource } from '@/lib/video-playback'
import { getLatestVideo } from '@/lib/video-comment-counts'
import VideoReviewStatusBadge from './VideoReviewStatusBadge'
import { VideoReviewStatusControl } from './VideoReviewStatusSelect'
import ProjectGroupHeader from '@/components/projects/ProjectGroupHeader'
import FrameioMetaTooltip from '@/components/projects/FrameioMetaTooltip'
import selectionBarStyles from './projects/VideoSelectionBar.module.css'
import {
  SelectionIconDownload,
  SelectionIconFolder,
  SelectionIconMore,
  SelectionIconTrash,
  SelectionIconX,
} from './projects/FrameioSelectionIcons'
import videoGridStyles from './VideoGridCard.module.css'
import { VIDEO_REVIEW_STATUS_OPTIONS, getEffectiveVideoReviewStatus, type VideoReviewStatus } from '@/lib/video-review-status'
import {
  VIDEO_GRID_TEMPLATE,
  VIDEO_THUMB_ASPECT_RATIO,
  type VideoCardSize,
  type VideoSortDir,
  type VideoSortField,
  type VideoThumbAspect,
  type VideoTitleLines,
  type VideoThumbFit,
} from '@/lib/video-view-prefs'
import type { SharePreset, ShareTarget } from '@/components/CreateShareDialog'

function isVideoFile(file: File): boolean {
  const name = file.name.toLowerCase()
  return FILE_LIMITS.ALLOWED_EXTENSIONS.includes(name.slice(name.lastIndexOf('.')))
}

function formatVideoUploadTime(...candidates: unknown[]): string {
  const rawTimestamp = candidates.find((candidate) => candidate !== null && candidate !== undefined && candidate !== '')
  if (!rawTimestamp) return '时间未知'

  let date: Date
  if (typeof rawTimestamp === 'object' && rawTimestamp !== null && '$date' in rawTimestamp) {
    date = new Date(String((rawTimestamp as { $date?: unknown }).$date))
  } else if (typeof rawTimestamp === 'number' && rawTimestamp > 0 && rawTimestamp < 10_000_000_000) {
    date = new Date(rawTimestamp * 1000)
  } else {
    date = new Date(rawTimestamp as string | number | Date)
  }
  if (Number.isNaN(date.getTime())) return '时间未知'

  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value || ''
  return `${value('year')}年${value('month')}月${value('day')}日 ${value('hour')}:${value('minute')}`
}

function QuickPreviewPlayer({
  progressiveUrl,
  hlsUrl,
  onPlaybackError,
}: {
  progressiveUrl?: string
  hlsUrl?: string
  onPlaybackError: (cause: PlaybackFailureCause) => void
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  // The video lives in a Dialog portal; this component owns both the element
  // and the source attach so the ref is ready before the HLS effect runs.
  useHlsSource({
    videoRef,
    hlsUrl: hlsUrl || null,
    fallbackUrl: progressiveUrl || null,
    enabled: Boolean(hlsUrl || progressiveUrl),
    attachmentKey: `${hlsUrl || ''}:${progressiveUrl || ''}`,
    onPlaybackError: (info) => onPlaybackError(info.cause),
  })
  return (
    <video
      ref={videoRef}
      src={progressiveUrl}
      controls
      autoPlay
      playsInline
      className="w-full max-h-[70vh] bg-black rounded-lg"
    />
  )
}

interface AdminVideoManagerProps {
  projectId: string
  videos: any[]
  projectStatus: string
  canUpload?: boolean
  canDelete?: boolean
  restrictToLatestVersion?: boolean
  companyName?: string
  onRefresh?: () => void | Promise<void>
  sortMode?: 'status' | 'alphabetical'
  sortField?: VideoSortField
  sortDir?: VideoSortDir
  cardSize?: VideoCardSize
  thumbAspect?: VideoThumbAspect
  thumbFit?: VideoThumbFit
  showStatusField?: boolean
  showCardInfo?: boolean
  titleLines?: VideoTitleLines
  emptyMessage?: string
  folders?: Array<{ id: string; name: string }>
  onMoveSelection?: (groupNames: string[], folderId: string | null) => Promise<void>
  viewMode?: 'list' | 'grid'
  maxRevisions?: number
  enableRevisions?: boolean
  comments?: VideoComparisonComment[]
  uploadRequestKey?: number
  uploadRequestFiles?: File[]
  uploadRequestFolderId?: string | null
  onShowVideoInfo?: (videoGroup: { name: string; videos: any[] }) => void
  onOpenInPlayerPane?: (videoGroup: { name: string; videos: any[] }) => void
  onCreateShare?: (preset: SharePreset, target: ShareTarget) => void
  selectionToolbarTargetId?: string
  folderSelection?: {
    selectedIds: Set<string>
    totalCount: number
    selectedVideos: any[]
    canDelete?: boolean
    onClear: () => void
    onSelectAll: () => void
    onDeleteSelected?: (folderIds: string[], skipConfirm?: boolean) => Promise<boolean>
    onDownloadSingleFolderZip?: (folderId: string) => Promise<void>
  }
}

interface CollectedUpload {
  id: string
  fileName: string
  fileSize: string
  fileType: string
  uploadedByName: string | null
  uploadedByEmail: string | null
  createdAt: string
}


function formatVideoTimecode(duration?: number): string {
  const total = Math.max(0, Math.round(Number(duration) || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

export default function AdminVideoManager({
  projectId,
  videos,
  projectStatus,
  restrictToLatestVersion: _restrictToLatestVersion = false,
  companyName: _companyName = 'Studio',
  onRefresh,
  sortMode = 'alphabetical',
  sortField = 'updated',
  sortDir = 'desc',
  cardSize = 'sm',
  thumbAspect = '16:9',
  thumbFit = 'fit',
  showStatusField = true,
  showCardInfo = true,
  titleLines = 1,
  emptyMessage,
  folders = [],
  onMoveSelection,
  viewMode = 'grid',
  comments = [],
  uploadRequestKey = 0,
  uploadRequestFiles,
  uploadRequestFolderId = null,
  onShowVideoInfo,
  onOpenInPlayerPane,
  onCreateShare,
  selectionToolbarTargetId,
  folderSelection,
  canUpload = true,
  canDelete = true,
}: AdminVideoManagerProps) {
  const t = useTranslations('videos')
  const tc = useTranslations('common')
  const tu = useTranslations('videoUi')
  const router = useRouter()

  // Group videos by name and order each group's versions here. Memoised on the videos
  // prop so a parent re-render keeps the same arrays — VideoList resets its local state
  // when it sees a new array identity, and the version list used to be a fresh sort.
  const videoGroups = useMemo(() => {
    const grouped = groupBy(videos, (video) => video.name) as Record<string, any[]>

    for (const groupVideos of Object.values(grouped)) {
      groupVideos.sort((a, b) => {
        if (sortMode === 'alphabetical') {
          // Alphabetical by version label
          return a.versionLabel.localeCompare(b.versionLabel)
        } else {
          // Status sorting: approved first, then by version descending
          if (a.approved !== b.approved) {
            return a.approved ? -1 : 1
          }
          return b.version - a.version
        }
      })
    }

    return grouped
  }, [videos, sortMode])

  // A search/filter can hide a selected card; dropping it keeps the bottom bar
  // from acting on rows the user can no longer see.
  useEffect(() => {
    setSelectedGroups((current) => {
      if (current.size === 0) return current
      const names = new Set(videos.map((video) => video.name))
      let changed = false
      const next = new Set<string>()
      for (const name of current) {
        if (names.has(name)) next.add(name)
        else changed = true
      }
      return changed ? next : current
    })
  }, [videos])

  // Only allow one video expanded at a time - default collapsed
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null)
  const [videosSectionCollapsed, setVideosSectionCollapsed] = useState(false)
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false)
  const [droppedFiles, setDroppedFiles] = useState<File[]>([])
  const localVersionInputRef = useRef<HTMLInputElement>(null)
  const [localVersionTargetGroup, setLocalVersionTargetGroup] = useState<string | null>(null)
  const [localVersionFile, setLocalVersionFile] = useState<File | null>(null)
  const [editingGroupName, setEditingGroupName] = useState<string | null>(null)
  const [editGroupValue, setEditGroupValue] = useState('')
  const [savingGroupName, setSavingGroupName] = useState<string | null>(null)
  const [deletingGroup, setDeletingGroup] = useState<string | null>(null)
  const [duplicatingVideoId, setDuplicatingVideoId] = useState<string | null>(null)
  const [dropTargetGroup, setDropTargetGroup] = useState<string | null>(null)
  const [preview, setPreview] = useState<{
    name: string
    label: string
    source: QuickPreviewSource
    progressiveUrl?: string
    hlsUrl?: string
    failure?: 'hls-unsupported' | 'playback'
  } | null>(null)
  const [previewingGroup, setPreviewingGroup] = useState<string | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)
  const previewGenerationRef = useRef(0)
  const previewTriggerRef = useRef<HTMLElement | null>(null)
  const [comparisonVideos, setComparisonVideos] = useState<any[] | null>(null)
  const [comparisonComments, setComparisonComments] = useState<VideoComparisonComment[]>([])
  const [actionMenuGroup, setActionMenuGroup] = useState<string | null>(null)
  const [actionMenuRenderedGroup, setActionMenuRenderedGroup] = useState<string | null>(null)
  const [actionMenuContent, setActionMenuContent] = useState<HTMLDivElement | null>(null)
  const [actionMenuPoint, setActionMenuPoint] = useState<ContextMenuPoint | null>(null)
  const actionMenuRef = useRef<HTMLDivElement | null>(null)
  const actionMenuCloseTimer = useRef<number | null>(null)
  const actionSubmenuCloseTimer = useRef<number | null>(null)
  const shareSubmenuRef = useRef<HTMLDivElement | null>(null)
  const statusSubmenuRef = useRef<HTMLDivElement | null>(null)
  const versionSubmenuRef = useRef<HTMLDivElement | null>(null)
  const actionMenuTriggerRef = useRef<HTMLButtonElement | null>(null)
  const actionMenuReturnRef = useRef<HTMLElement | null>(null)
  const outsideMenuRef = useRef(false)
  const attachActionMenuContent = useCallback((node: HTMLDivElement | null) => {
    actionMenuRef.current = node
    setActionMenuContent(node)
  }, [])
  const [shareTypeMenuGroup, setShareTypeMenuGroup] = useState<string | null>(null)
  const [versionSourceMenuGroup, setVersionSourceMenuGroup] = useState<string | null>(null)
  const [reviewStatusMenuGroup, setReviewStatusMenuGroup] = useState<string | null>(null)
  const [collectionTargetGroup, setCollectionTargetGroup] = useState<string | null>(null)
  const [collectionUploads, setCollectionUploads] = useState<CollectedUpload[]>([])
  const [collectionLoading, setCollectionLoading] = useState(false)
  const [selectedCollectionUploadId, setSelectedCollectionUploadId] = useState<string | null>(null)
  const [promotingCollectionUploadId, setPromotingCollectionUploadId] = useState<string | null>(null)
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({})
  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(() => new Set())
  const [bulkStatusLoading, setBulkStatusLoading] = useState(false)
  const [reviewStatusUpdatingVideoId, setReviewStatusUpdatingVideoId] = useState<string | null>(null)
  const [reviewStatusOverrides, setReviewStatusOverrides] = useState<Record<string, VideoReviewStatus | null>>({})
  const [downloadingSelection, setDownloadingSelection] = useState(false)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [bulkMoving, setBulkMoving] = useState(false)
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false)
  const [selectionOverflowOpen, setSelectionOverflowOpen] = useState(false)
  const bulkMoveTriggerRef = useRef<HTMLButtonElement | null>(null)
  const selectionOverflowTriggerRef = useRef<HTMLButtonElement | null>(null)
  const selectedFolderCount = folderSelection?.selectedIds.size ?? 0
  const totalSelectedCount = selectedGroups.size + selectedFolderCount
  const [selectionToolbarTarget, setSelectionToolbarTarget] = useState<HTMLElement | null>(null)
  const retainedPreview = useRetainedValue(preview, 150)
  const comparisonPresence = useRetainedValue(comparisonVideos, 160)
  const selectionBarPresence = usePresence(totalSelectedCount > 0, 145)
  const retainedSelectedCount = useRetainedValue(totalSelectedCount > 0 ? totalSelectedCount : null, 145)
  const selectionOverflowPresence = usePresence(selectionOverflowOpen, 120)
  const bulkMovePresence = usePresence(bulkMoveOpen, 120)
  const retainedShareGroup = useRetainedValue(shareTypeMenuGroup, 120)
  const retainedStatusGroup = useRetainedValue(reviewStatusMenuGroup, 120)
  const retainedVersionGroup = useRetainedValue(versionSourceMenuGroup, 120)

  const closeActionMenus = useCallback((restoreFocus = true) => {
    setActionMenuGroup(null)
    // Keep the popup mounted long enough to play its exit animation.
    setShareTypeMenuGroup(null)
    setVersionSourceMenuGroup(null)
    setReviewStatusMenuGroup(null)
    if (actionMenuCloseTimer.current) window.clearTimeout(actionMenuCloseTimer.current)
    if (actionSubmenuCloseTimer.current) {
      window.clearTimeout(actionSubmenuCloseTimer.current)
      actionSubmenuCloseTimer.current = null
    }
    actionMenuCloseTimer.current = window.setTimeout(() => {
      setActionMenuRenderedGroup(null)
      setActionMenuPoint(null)
      actionMenuCloseTimer.current = null
    }, 180)
    if (restoreFocus) (actionMenuReturnRef.current ?? actionMenuTriggerRef.current)?.focus()
  }, [])

  const cancelActionSubmenuClose = useCallback(() => {
    if (actionSubmenuCloseTimer.current) {
      window.clearTimeout(actionSubmenuCloseTimer.current)
      actionSubmenuCloseTimer.current = null
    }
  }, [])

  const scheduleActionSubmenuClose = useCallback(() => {
    if (actionSubmenuCloseTimer.current) window.clearTimeout(actionSubmenuCloseTimer.current)
    actionSubmenuCloseTimer.current = window.setTimeout(() => {
      setShareTypeMenuGroup(null)
      setVersionSourceMenuGroup(null)
      setReviewStatusMenuGroup(null)
      actionSubmenuCloseTimer.current = null
    }, 180)
  }, [])

  useEffect(() => () => {
    if (actionMenuCloseTimer.current) window.clearTimeout(actionMenuCloseTimer.current)
    if (actionSubmenuCloseTimer.current) window.clearTimeout(actionSubmenuCloseTimer.current)
  }, [])

  const actionMenuPosition = useAnchoredPosition({
    open: actionMenuGroup !== null && actionMenuPoint === null,
    anchorRef: actionMenuTriggerRef,
    content: actionMenuContent,
    placement: { side: 'bottom', align: 'end', gap: 6, padding: 8 },
    onDismiss: () => closeActionMenus(false),
  })

  // A pointer menu opens toward the middle of the screen so its side submenus have room.
  const activeSubmenuSide: 'left' | 'right' = actionMenuPoint && actionMenuPoint.x > window.innerWidth / 2
    ? 'left'
    : actionMenuPoint ? 'right' : actionMenuPosition.submenuSide

  useSubmenuClamp(shareSubmenuRef, shareTypeMenuGroup !== null, activeSubmenuSide)
  useSubmenuClamp(statusSubmenuRef, reviewStatusMenuGroup !== null, activeSubmenuSide)
  useSubmenuClamp(versionSubmenuRef, versionSourceMenuGroup !== null, activeSubmenuSide)

  const openActionMenuAt = (groupName: string, point: ContextMenuPoint, focusTarget: HTMLElement | null) => {
    if (actionMenuCloseTimer.current) {
      window.clearTimeout(actionMenuCloseTimer.current)
      actionMenuCloseTimer.current = null
    }
    cancelActionSubmenuClose()
    setShareTypeMenuGroup(null)
    setVersionSourceMenuGroup(null)
    setReviewStatusMenuGroup(null)
    actionMenuTriggerRef.current = null
    actionMenuReturnRef.current = focusTarget
    setActionMenuPoint(point)
    setActionMenuRenderedGroup(groupName)
    setActionMenuGroup(groupName)
    setSelectedGroups((current) => (current.has(groupName) ? current : new Set([groupName])))
  }

  // Keyboard focus enters the menu with the first action instead of staying on
  // the trigger behind the overlay.
  useEffect(() => {
    if (!actionMenuGroup) return
    const frame = requestAnimationFrame(() => {
      const menu = actionMenuRef.current
      if (!menu) return
      menu.querySelector<HTMLElement>('[role="menuitem"], button:not([disabled])')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [actionMenuGroup])

  const focusSubmenuFirstItem = (key: string, afterRender = false) => {
    const run = () => {
      actionMenuRef.current
        ?.querySelector<HTMLElement>(`[data-submenu-panel="${key}"]`)
        ?.querySelector<HTMLElement>('[role="menuitem"], button')
        ?.focus()
    }
    if (afterRender) requestAnimationFrame(() => requestAnimationFrame(run))
    else run()
  }

  const handleActionMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      const openSubmenu = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-submenu-panel]')
        ?? actionMenuRef.current?.querySelector<HTMLElement>('[data-submenu-panel]')
      if (openSubmenu) {
        const key = openSubmenu.dataset.submenuPanel
        if (key === 'share') setShareTypeMenuGroup(null)
        else if (key === 'status') setReviewStatusMenuGroup(null)
        else if (key === 'version') setVersionSourceMenuGroup(null)
        actionMenuRef.current?.querySelector<HTMLElement>(`[data-submenu-trigger="${key}"]`)?.focus()
        return
      }
      closeActionMenus()
      return
    }
    if (event.key === 'ArrowRight') {
      const active = document.activeElement as HTMLElement | null
      const key = active?.getAttribute('data-submenu-trigger')
      if (active && key) {
        event.preventDefault()
        if (active.getAttribute('aria-expanded') === 'true') focusSubmenuFirstItem(key)
        else active.click()
      }
      return
    }
    if (event.key === 'ArrowLeft') {
      const active = document.activeElement as HTMLElement | null
      const panel = active?.closest('[data-submenu-panel]') as HTMLElement | null
      const key = panel?.dataset.submenuPanel
      if (key) {
        event.preventDefault()
        if (key === 'share') setShareTypeMenuGroup(null)
        else if (key === 'status') setReviewStatusMenuGroup(null)
        else if (key === 'version') setVersionSourceMenuGroup(null)
        actionMenuRef.current?.querySelector<HTMLElement>(`[data-submenu-trigger="${key}"]`)?.focus()
      }
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return

    event.preventDefault()
    const menu = actionMenuRef.current
    if (!menu) return
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], button:not([disabled])')]
      .filter((el) => !el.hasAttribute('disabled') && el.closest('[role="menu"]') === menu)
    if (items.length === 0) return

    const current = items.indexOf(document.activeElement as HTMLElement)
    let next = 0
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
    else if (event.key === 'ArrowUp') next = current <= 0 ? items.length - 1 : current - 1
    else if (event.key === 'End') next = items.length - 1
    items[next]?.focus()
  }

  const videoTokenUrl = useCallback((videoId: string, quality: string) => {
    const params = new URLSearchParams({ videoId, projectId, quality })
    return `/api/studio/video-token?${params.toString()}`
  }, [projectId])

  useEffect(() => {
    if (uploadRequestKey > 0 && projectStatus !== 'APPROVED') {
      setDroppedFiles(uploadRequestFiles || [])
      setIsUploadModalOpen(true)
    }
  }, [uploadRequestKey, uploadRequestFiles, projectStatus])

  useEffect(() => {
    const currentNames = new Set(videos.map(video => video.name))
    setSelectedGroups(current => new Set([...current].filter(name => currentNames.has(name))))
    setReviewStatusOverrides({})
  }, [videos])

  useEffect(() => {
    setSelectionToolbarTarget(
      selectionToolbarTargetId ? document.getElementById(selectionToolbarTargetId) : null
    )
  }, [selectionToolbarTargetId, totalSelectedCount])

  useEffect(() => {
    if (!selectionOverflowOpen && !bulkMoveOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (selectionOverflowOpen) {
        setSelectionOverflowOpen(false)
        selectionOverflowTriggerRef.current?.focus()
      }
      if (bulkMoveOpen) {
        setBulkMoveOpen(false)
        bulkMoveTriggerRef.current?.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [selectionOverflowOpen, bulkMoveOpen])

  useEffect(() => {
    if (totalSelectedCount > 0) return
    setSelectionOverflowOpen(false)
    setBulkMoveOpen(false)
  }, [totalSelectedCount])

  useEffect(() => {
    if (!selectionOverflowOpen) return
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-selection-overflow-menu] [role^="menuitem"]')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [selectionOverflowOpen])

  // Fetch a thumbnail per video group (latest version that has one)
  useEffect(() => {
    let cancelled = false

    const fetchThumbnails = async () => {
      const groups = videos.reduce((acc: Record<string, any[]>, video) => {
        ;(acc[video.name] = acc[video.name] || []).push(video)
        return acc
      }, {})

      const entries = await Promise.all(
        Object.entries(groups).map(async ([name, groupVideos]) => {
          const videoWithThumb = toSorted(groupVideos as any[], (a, b) => b.version - a.version)
            .find(v => v.thumbnailPath)
          if (!videoWithThumb) return null

          try {
            const res = await apiFetch(
              videoTokenUrl(videoWithThumb.id, 'thumbnail'),
              { cache: 'no-store' }
            )
            if (!res.ok) return null
            const data = await res.json()
            return data.token ? ([name, `/api/content/${data.token}`] as const) : null
          } catch {
            return null
          }
        })
      )

      if (!cancelled) {
        setThumbnails(Object.fromEntries(entries.filter(Boolean) as Array<readonly [string, string]>))
      }
    }

    fetchThumbnails()
    return () => { cancelled = true }
  }, [videos, videoTokenUrl])

  // Handle upload completion from modal - refresh to show processing inline
  const handleUploadComplete = async (_videoName?: string, videoId?: string) => {
    let folderAssigned = true
    if (videoId && uploadRequestFolderId) {
      const response = await apiFetch(`/api/videos/${videoId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId: uploadRequestFolderId }),
      })
      folderAssigned = response.ok
    }
    await onRefresh?.()
    // The file is already stored, so a failed PATCH only loses the folder
    // attribution - say so instead of letting the upload look successful.
    if (!folderAssigned) appAlert(t('moveToFolderFailed'))
  }

  // Preview the latest READY version's transcoded preview (never the original file)
  const handlePreview = async (groupName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    const latest = toSorted(videoGroups[groupName], (a, b) => b.version - a.version)
      .find(v => v.status === 'READY')
    if (!latest) return

    const source = pickQuickPreviewSource(latest)
    const label = latest.versionLabel || `v${latest.version}`

    if (source === 'unavailable') {
      setPreview({ name: groupName, label, source })
      return
    }

    // Esc or another click while the token is in flight must win over this
    // request; the dialog may only open for the latest preview intent.
    previewAbortRef.current?.abort()
    const controller = new AbortController()
    previewAbortRef.current = controller
    const generation = ++previewGenerationRef.current
    previewTriggerRef.current = e.currentTarget as HTMLElement
    setPreviewingGroup(groupName)

    try {
      const quality = source === 'hls' ? 'hls' : '720p'
      const res = await apiFetch(videoTokenUrl(latest.id, quality), { cache: 'no-store', signal: controller.signal })
      if (controller.signal.aborted || generation !== previewGenerationRef.current) return
      const data = res.ok ? await res.json() : null
      if (controller.signal.aborted || generation !== previewGenerationRef.current) return
      if (!data?.token) {
        setPreview({ name: groupName, label, source, failure: 'playback' })
        return
      }
      setPreview({
        name: groupName,
        label,
        source,
        ...(source === 'hls'
          ? { hlsUrl: `/api/content/${data.token}` }
          : { progressiveUrl: `/api/content/${data.token}` }),
      })
    } catch (error) {
      if (controller.signal.aborted || generation !== previewGenerationRef.current) return
      setPreview({ name: groupName, label, source, failure: 'playback' })
    } finally {
      if (generation === previewGenerationRef.current) setPreviewingGroup(null)
      if (previewAbortRef.current === controller) previewAbortRef.current = null
    }
  }

  // While the preview token is pending there is no dialog yet, so Esc has to
  // cancel the request itself and put the button back to its idle state.
  useEffect(() => {
    if (!previewingGroup) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      previewAbortRef.current?.abort()
      previewAbortRef.current = null
      previewGenerationRef.current += 1
      setPreviewingGroup(null)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [previewingGroup])

  useEffect(() => () => {
    previewAbortRef.current?.abort()
  }, [])


  const handleCompare = async (groupName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    const readyVersions = [...videoGroups[groupName]]
      .filter(video => video.status === 'READY')
      .sort((a, b) => a.version - b.version)
    if (readyVersions.length < 2) return

    try {
      const [versionsWithStreams, commentsResponse] = await Promise.all([
        Promise.all(readyVersions.map(async video => {
          const source = pickQuickPreviewSource(video)
          if (source === 'unavailable') throw new Error(t('failedToLoadData'))
          const quality = source === 'hls' ? 'hls' : '720p'
          const response = await apiFetch(
            videoTokenUrl(video.id, quality),
            { cache: 'no-store' }
          )
          if (!response.ok) throw new Error(t('failedToLoadData'))
          const data = await response.json()
          return {
            ...video,
            streamUrl720p: source === 'progressive' ? `/api/content/${data.token}` : '',
            hlsUrl720p: source === 'hls' ? `/api/content/${data.token}` : '',
          }
        })),
        apiFetch(`/api/comments?projectId=${projectId}`, { cache: 'no-store' }),
      ])

      const fetchedComments = commentsResponse.ok
        ? await commentsResponse.json() as VideoComparisonComment[]
        : []
      const mergedComments = [...comments, ...fetchedComments]
        .filter((comment, index, all) => all.findIndex(candidate => candidate.id === comment.id) === index)
      setComparisonComments(mergedComments)
      setComparisonVideos(versionsWithStreams)
    } catch {
      appAlert(t('failedToLoadData'))
    }
  }

  const handleOpenReview = (groupName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setActionMenuGroup(null)
    setVersionSourceMenuGroup(null)
    setReviewStatusMenuGroup(null)
    const url = `/studio/projects/${projectId}/share?video=${encodeURIComponent(groupName)}`
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  const toggleGroupSelection = (groupName: string) => {
    setSelectedGroups(current => {
      const next = new Set(current)
      if (next.has(groupName)) next.delete(groupName)
      else next.add(groupName)
      return next
    })
  }

  // 单击卡片 = 选中这条素材（页内播放器开着就地播，关着只把版本信息拉出来）；多选一律走卡片左上角那枚圆圈。
  const openCard = (groupName: string) => {
    const videoGroup = {
      name: groupName,
      videos: videos.filter((video) => video.name === groupName).sort((a, b) => b.version - a.version),
    }
    if (onOpenInPlayerPane) {
      onOpenInPlayerPane(videoGroup)
      return
    }
    onShowVideoInfo?.(videoGroup)
  }

  const handleCardClick = (groupName: string, event: React.MouseEvent) => {
    event.stopPropagation()
    // detail>1 是同一枚双击里的第二下：那一跳归 handleCardDoubleClick 管，这里别再选一遍。
    // 不用定时器把第一下也压住（旧做法要等 220ms），单击才仍然是立刻播。
    if (event.detail > 1) return
    if ((event.target as HTMLElement).closest('button, a, input, textarea, select, [role="menuitem"]')) return
    openCard(groupName)
  }

  const handleCardKeyDown = (groupName: string, event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      if (isEditableContextTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      openActionMenuAt(groupName, elementContextPoint(event.currentTarget), event.currentTarget)
      return
    }
    if (event.target !== event.currentTarget) return
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    openCard(groupName)
  }

  // 双击卡片 = 整页打开审片界面（和圆圈多选、更多菜单都不冲突：那两处的事件先被 closest 守卫挡掉）。
  const handleCardDoubleClick = (groupName: string, event: React.MouseEvent) => {
    event.stopPropagation()
    if ((event.target as HTMLElement).closest('button, a, input, textarea, select, [role="menuitem"]')) return
    router.push(`/studio/projects/${projectId}/share?video=${encodeURIComponent(groupName)}`)
  }

  const handleVersionDragStart = (event: React.DragEvent, video: any) => {
    event.stopPropagation()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('application/x-vitransfer-video-id', video.id)
    event.dataTransfer.setData('text/plain', video.id)
  }

  const handleVersionDrop = async (event: React.DragEvent, targetGroup: string) => {
    event.preventDefault()
    event.stopPropagation()
    setDropTargetGroup(null)
    const sourceId = event.dataTransfer.getData('application/x-vitransfer-video-id')
    if (!sourceId || projectStatus === 'APPROVED') return
    const source = videos.find((video) => video.id === sourceId)
    if (!source || source.name === targetGroup || source.status !== 'READY') return
    if (!await appConfirm(t('dragVersionConfirm', { source: source.name, target: targetGroup }))) return
    setDuplicatingVideoId(sourceId)
    try {
      const response = await apiFetch(`/api/videos/${sourceId}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetName: targetGroup }),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || t('dragVersionFailed'))
      }
      await onRefresh?.()
    } catch (error) {
      appAlert(error instanceof Error ? error.message : t('dragVersionFailed'))
    } finally {
      setDuplicatingVideoId(null)
    }
  }

  const getDisplayVideo = (video: any) => {
    if (!Object.prototype.hasOwnProperty.call(reviewStatusOverrides, video.id)) return video
    const reviewStatus = reviewStatusOverrides[video.id]
    return { ...video, approved: reviewStatus === 'APPROVED', reviewStatus }
  }

  const selectedFolderLatestVideos = folderSelection?.selectedVideos?.length
    ? Object.values(
        groupBy(folderSelection.selectedVideos, (video: any) => `${video.folderId ?? ''}:${video.name}`) as Record<string, any[]>
      )
        .map((group) => getLatestVideo(group))
        .filter((video): video is any => Boolean(video))
    : []

  const selectedLatestRawVideos = Array.from(
    new Map<string, any>(
      [
        ...[...selectedGroups]
          .map(name => getLatestVideo(videoGroups[name] || []))
          .filter((video): video is any => Boolean(video)),
        ...selectedFolderLatestVideos,
      ].map((video) => [video.id, video])
    ).values()
  )

  const handleBulkReviewStatus = async (reviewStatus: VideoReviewStatus | null) => {
    if (bulkStatusLoading || totalSelectedCount === 0) return
    const selectedVideos = selectedLatestRawVideos
      .filter(video => getEffectiveVideoReviewStatus(getDisplayVideo(video)) !== reviewStatus)

    if (selectedVideos.length === 0) return

    setReviewStatusOverrides(current => ({
      ...current,
      ...Object.fromEntries(selectedVideos.map(video => [video.id, reviewStatus])),
    }))
    setBulkStatusLoading(true)

    try {
      for (const video of selectedVideos) {
        const isApproving = reviewStatus === 'APPROVED'
        const response = await apiFetch(
          isApproving
            ? `/api/projects/${projectId}/approve`
            : `/api/projects/${projectId}/review-status`,
          {
            method: isApproving ? 'POST' : 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              selectedVideoId: video.id,
              ...(!isApproving && { reviewStatus }),
            }),
          }
        )

        if (!response.ok) {
          const errorData = await response.json().catch(() => null)
          throw new Error(errorData?.error || t('failedToUpdateReviewStatus'))
        }
      }
      await onRefresh?.()
    } catch (error) {
      // Roll back optimistic badges when one of the requests fails. Keeping
      // the override here can make the menu appear to have succeeded even
      // though the server rejected the update.
      setReviewStatusOverrides(current => {
        const next = { ...current }
        selectedVideos.forEach(video => delete next[video.id])
        return next
      })
      await onRefresh?.()
      appAlert(error instanceof Error ? error.message : t('failedToUpdateReviewStatus'))
    } finally {
      setBulkStatusLoading(false)
    }
  }

  const handleVideoReviewStatus = async (video: any, reviewStatus: VideoReviewStatus | null) => {
    if (
      reviewStatusUpdatingVideoId ||
      getEffectiveVideoReviewStatus(getDisplayVideo(video)) === reviewStatus
    ) return

    setReviewStatusOverrides(current => ({ ...current, [video.id]: reviewStatus }))
    setReviewStatusUpdatingVideoId(video.id)
    setActionMenuGroup(null)
    setReviewStatusMenuGroup(null)
    setVersionSourceMenuGroup(null)

    try {
      const isApproving = reviewStatus === 'APPROVED'
      const response = await apiFetch(
        isApproving
          ? `/api/projects/${projectId}/approve`
          : `/api/projects/${projectId}/review-status`,
        {
          method: isApproving ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            selectedVideoId: video.id,
            ...(!isApproving && { reviewStatus }),
          }),
        }
      )

      if (!response.ok) {
        const errorData = await response.json().catch(() => null)
        throw new Error(errorData?.error || t('failedToUpdateReviewStatus'))
      }
      await onRefresh?.()
    } catch (error) {
      setReviewStatusOverrides(current => {
        const next = { ...current }
        delete next[video.id]
        return next
      })
      await onRefresh?.()
      appAlert(error instanceof Error ? error.message : t('failedToUpdateReviewStatus'))
    } finally {
      setReviewStatusUpdatingVideoId(null)
    }
  }

  const openLocalVersionPicker = (groupName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setActionMenuGroup(null)
    setVersionSourceMenuGroup(null)
    setReviewStatusMenuGroup(null)
    setLocalVersionTargetGroup(groupName)
    setLocalVersionFile(null)
    localVersionInputRef.current?.click()
  }

  const handleLocalVersionFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = event.target.files?.[0] || null
    event.target.value = ''
    if (!selectedFile) return
    if (!isVideoFile(selectedFile)) {
      appAlert(t('invalidVideoShort'))
      setLocalVersionTargetGroup(null)
      return
    }
    setLocalVersionFile(selectedFile)
  }

  const clearLocalVersionUpload = () => {
    setLocalVersionTargetGroup(null)
    setLocalVersionFile(null)
  }

  const isCollectedVideo = (upload: CollectedUpload) => {
    const lowerName = upload.fileName.toLowerCase()
    const extension = lowerName.includes('.') ? lowerName.slice(lowerName.lastIndexOf('.')) : ''
    return upload.fileType?.toLowerCase().startsWith('video/') || FILE_LIMITS.ALLOWED_EXTENSIONS.includes(extension)
  }

  const formatCollectedUploadTime = (createdAt: string) => new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(createdAt))

  const openCollectionVersionPicker = async (groupName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setActionMenuGroup(null)
    setVersionSourceMenuGroup(null)
    setReviewStatusMenuGroup(null)
    setCollectionTargetGroup(groupName)
    setCollectionUploads([])
    setSelectedCollectionUploadId(null)
    setCollectionLoading(true)

    try {
      const response = await apiFetch(`/api/projects/${projectId}/project-uploads`, { cache: 'no-store' })
      if (!response.ok) throw new Error(t('collectionLoadFailed'))
      const data = await response.json()
      setCollectionUploads((data.uploads || []).filter(isCollectedVideo))
    } catch (error) {
      appAlert(error instanceof Error ? error.message : t('collectionLoadFailed'))
      setCollectionTargetGroup(null)
    } finally {
      setCollectionLoading(false)
    }
  }

  const promoteCollectedUpload = async () => {
    if (!collectionTargetGroup || !selectedCollectionUploadId) return
    setPromotingCollectionUploadId(selectedCollectionUploadId)

    try {
      const response = await apiFetch(
        `/api/projects/${projectId}/project-uploads/${selectedCollectionUploadId}/promote`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoName: collectionTargetGroup }),
        }
      )
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || t('collectionReplaceFailed'))
      }

      setCollectionTargetGroup(null)
      setSelectedCollectionUploadId(null)
      await onRefresh?.()
      router.refresh()
    } catch (error) {
      appAlert(error instanceof Error ? error.message : t('collectionReplaceFailed'))
    } finally {
      setPromotingCollectionUploadId(null)
    }
  }

  // Delete a video group: removes every version of the video
  const handleDeleteGroup = async (groupName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    if (deletingGroup) return
    if (!await appConfirm(t('deleteGroupConfirm'))) return

    setDeletingGroup(groupName)
    let failed = false
    let failureMessage = ''
    try {
      for (const video of videoGroups[groupName]) {
        await apiDelete(`/api/videos/${video.id}`)
      }
    } catch (error) {
      failed = true
      failureMessage = error instanceof Error && error.message ? error.message : ''
    } finally {
      setDeletingGroup(null)
      // Deleting stops at the first failure, so refresh even then: without it
      // the versions already removed on the server stayed on screen as ghosts.
      router.refresh()
      onRefresh?.()
      if (failed) appAlert(failureMessage || t('deleteGroupFailed'))
    }
  }

  const handleStartEditGroupName = (oldName: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setEditingGroupName(oldName)
    setEditGroupValue(oldName)
  }

  const handleCancelEditGroupName = () => {
    setEditingGroupName(null)
    setEditGroupValue('')
  }

  const handleSaveGroupName = async (oldName: string) => {
    if (!editGroupValue.trim()) {
      appAlert(t('videoNameEmpty'))
      return
    }

    setSavingGroupName(oldName)

    const videosInGroup = videoGroups[oldName]
    const videoIds = videosInGroup.map(v => v.id)

    // Single batch update for all videos (non-blocking)
    apiPatch('/api/videos/batch', { videoIds, name: editGroupValue.trim() })
      .then(() => {
        setEditingGroupName(null)
        setEditGroupValue('')
        // Refresh in background
        onRefresh?.()
        router.refresh()
      })
      .catch((error: unknown) => {
        // The batch route localizes its rejection (a name clash is 409), so prefer
        // the server's wording over the generic fallback.
        appAlert(error instanceof Error && error.message ? error.message : t('failedToUpdateName'))
      })
      .finally(() => {
        setSavingGroupName(null)
      })
  }

  const commentCountByGroup = useMemo(() => {
    const countByVideo = new Map<string, number>()
    for (const comment of comments as any[]) {
      if (!comment.videoId) continue
      countByVideo.set(comment.videoId, (countByVideo.get(comment.videoId) || 0) + 1)
    }
    const counts = new Map<string, number>()
    for (const [name, group] of Object.entries(videoGroups)) {
      const latest = getLatestVideo(group)
      counts.set(name, latest ? countByVideo.get(latest.id) || 0 : 0)
    }
    return counts
  }, [comments, videoGroups])

  const sortedGroupNames = Object.keys(videoGroups).sort((nameA, nameB) => {
    const latestA = getLatestVideo(videoGroups[nameA])
    const latestB = getLatestVideo(videoGroups[nameB])
    let comparison = 0

    if (sortField === 'name') {
      comparison = nameA.localeCompare(nameB)
    } else if (sortField === 'comments') {
      comparison = (commentCountByGroup.get(nameA) || 0) - (commentCountByGroup.get(nameB) || 0)
    } else if (sortField === 'status') {
      const statusOrder = (video: any) => {
        if (!video) return -1
        const status = getEffectiveVideoReviewStatus(getDisplayVideo(video))
        return status ? VIDEO_REVIEW_STATUS_OPTIONS.findIndex(option => option.value === status) : -1
      }
      comparison = statusOrder(latestA) - statusOrder(latestB)
    } else {
      const updatedAt = (video: any) => new Date(
        video?.updatedAt || video?.updated_at || video?.createdAt || video?.created_at || video?.uploadedAt || 0
      ).getTime()
      comparison = updatedAt(latestA) - updatedAt(latestB)
    }

    if (comparison === 0) comparison = nameA.localeCompare(nameB)
    return sortDir === 'asc' ? comparison : -comparison
  })

  const assetsFileSize = Object.values(videoGroups).reduce((sum, group) => (
    sum + group.reduce((groupSum, video: any) => groupSum + Number(video.originalFileSize || video.fileSize || 0), 0)
  ), 0)
  const allGroupsSelected = sortedGroupNames.length > 0 && sortedGroupNames.every((name) => selectedGroups.has(name))
  const someGroupsSelected = sortedGroupNames.some((name) => selectedGroups.has(name))
  const allFoldersSelectedInToolbar = !folderSelection || folderSelection.totalCount === 0 || selectedFolderCount >= folderSelection.totalCount
  const allItemsSelected = (sortedGroupNames.length === 0 || allGroupsSelected) && allFoldersSelectedInToolbar
  const canDeleteSelection = (selectedGroups.size > 0 && canDelete) || (selectedFolderCount > 0 && Boolean(folderSelection?.canDelete))
  const selectedLatestVideos = selectedLatestRawVideos.map(getDisplayVideo)
  const selectedStatuses = selectedLatestVideos.map(getEffectiveVideoReviewStatus)
  const selectedStatusesAreUniform = selectedStatuses.length > 0 && selectedStatuses.every(status => status === selectedStatuses[0])
  const bulkStatusValue = selectedStatusesAreUniform
    ? selectedStatuses[0]
    : null
  const selectedFileSize = selectedLatestVideos.reduce(
    (sum, video: any) => sum + Number(video.originalFileSize || video.fileSize || 0),
    0
  )
  const selectedDuration = selectedLatestVideos.reduce(
    (sum, video: any) => sum + Number(video.duration || 0),
    0
  )
  const selectedMetaText = [
    selectedFileSize > 0 ? formatFileSize(selectedFileSize).replace(' KB', ' kB') : null,
    selectedDuration > 0 ? t('selectionBarRuntime', { time: formatVideoTimecode(selectedDuration) }) : null,
  ].filter(Boolean).join(' • ')
  const selectionMode = selectedGroups.size > 0
  const handleDownloadSelection = async () => {
    if (selectedGroups.size === 0 && selectedFolderCount === 1 && folderSelection?.onDownloadSingleFolderZip) {
      const [onlyFolderId] = [...folderSelection.selectedIds]
      setDownloadingSelection(true)
      try {
        await folderSelection.onDownloadSingleFolderZip(onlyFolderId)
      } finally {
        setDownloadingSelection(false)
      }
      return
    }
    const targets = selectedLatestVideos
    setDownloadingSelection(true)
    try {
      const response = targets.length === 1
        ? await apiFetch(`/api/videos/${targets[0].id}/download-token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        : await apiFetch(`/api/projects/${projectId}/videos/download-zip-token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ videoIds: targets.map((video: any) => video.id) }),
        })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.url) {
        appAlert(data.error || t('failedToGenerateDownload'))
        return
      }
      const link = document.createElement('a')
      link.href = data.url
      link.download = ''
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
      // The archive itself cannot say which videos were missing, so the count
      // reported when the token was issued is surfaced here instead.
      if (typeof data.skipped === 'number' && data.skipped > 0) {
        appAlert(t('downloadSkippedFiles', { count: data.skipped }))
      }
    } catch {
      appAlert(tc('errorTryAgain'))
    } finally {
      setDownloadingSelection(false)
    }
  }
  const handleBulkDelete = async () => {
    if (bulkDeleting || totalSelectedCount === 0) return
    if (selectedGroups.size === 0 && selectedFolderCount > 0 && folderSelection?.onDeleteSelected) {
      setBulkDeleting(true)
      try {
        await folderSelection.onDeleteSelected([...folderSelection.selectedIds], false)
      } finally {
        setBulkDeleting(false)
      }
      return
    }
    if (!await appConfirm(tu('deleteSelectionConfirm', { count: totalSelectedCount }))) return
    setBulkDeleting(true)
    let failed = false
    let failureMessage = ''
    try {
      for (const groupName of [...selectedGroups]) {
        for (const video of videoGroups[groupName] || []) {
          try {
            await apiDelete(`/api/videos/${video.id}`)
          } catch (error) {
            failed = true
            if (!failureMessage) {
              failureMessage = error instanceof Error && error.message ? error.message : ''
            }
          }
        }
      }
      setSelectedGroups(new Set())
      if (selectedFolderCount > 0 && folderSelection?.onDeleteSelected) {
        await folderSelection.onDeleteSelected([...folderSelection.selectedIds], true)
      } else {
        onRefresh?.()
        router.refresh()
      }
    } finally {
      setBulkDeleting(false)
      if (failed) appAlert(failureMessage || t('deleteGroupFailed'))
    }
  }

  useEffect(() => {
    if (!bulkMoveOpen) return
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-bulk-move-menu] [role="menuitem"]')?.focus()
    })
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setBulkMoveOpen(false)
      bulkMoveTriggerRef.current?.focus()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [bulkMoveOpen])

  const handleBulkMove = async (folderId: string | null) => {
    if (bulkMoving || selectedGroups.size === 0 || !onMoveSelection) return
    setBulkMoving(true)
    try {
      await onMoveSelection([...selectedGroups], folderId)
      setSelectedGroups(new Set())
      setBulkMoveOpen(false)
    } catch {
      appAlert(t('moveToFolderFailed'))
    } finally {
      setBulkMoving(false)
    }
  }

  const selectionToolbar = selectionBarPresence.mounted ? (
    <section
      className={selectionBarStyles.bar}
      data-selection-bar
      data-state={selectionBarPresence.state}
      aria-hidden={totalSelectedCount === 0 || undefined}
      inert={totalSelectedCount === 0 || undefined}
      aria-atomic="true"
      aria-live="polite"
    >
      <div className={selectionBarStyles.info}>
        <button
          type="button"
          className={selectionBarStyles.dismiss}
          aria-label={tu('clearSelection')}
          title={tu('clearSelection')}
          onClick={() => {
            setSelectionOverflowOpen(false)
            setBulkMoveOpen(false)
            setSelectedGroups(new Set())
            folderSelection?.onClear()
          }}
        >
          <SelectionIconX />
        </button>
        <div className={selectionBarStyles.text}>
          <span className={selectionBarStyles.primary}>
            {t('selectionBarAssets', { count: retainedSelectedCount.value ?? totalSelectedCount })}
          </span>
          {selectedMetaText && (
            <span className={selectionBarStyles.secondary}>&nbsp; • {selectedMetaText}</span>
          )}
        </div>
      </div>
      <div className={selectionBarStyles.actions}>
        <div className={selectionBarStyles.menuWrap}>
          <button
            ref={selectionOverflowTriggerRef}
            type="button"
            className={selectionBarStyles.iconAction}
            aria-label={tu('more')}
            title={tu('more')}
            aria-expanded={selectionOverflowOpen}
            aria-haspopup="menu"
            onClick={() => {
              setBulkMoveOpen(false)
              setSelectionOverflowOpen((current) => !current)
            }}
          >
            {bulkStatusLoading
              ? <Loader2 className={selectionBarStyles.spinner} />
              : <SelectionIconMore />}
          </button>
          {selectionOverflowPresence.mounted && (
            <>
              <div aria-hidden className={cn('fixed inset-0 z-[80] cursor-default', !selectionOverflowOpen && 'pointer-events-none')} onClick={() => setSelectionOverflowOpen(false)} />
              <div
                role="menu"
                data-selection-overflow-menu
                data-state={selectionOverflowPresence.state}
                aria-hidden={!selectionOverflowOpen || undefined}
                inert={!selectionOverflowOpen || undefined}
                className={selectionBarStyles.menu}
              >
                <SharedHover radius={4} graceMs={80}>
                  <button
                    type="button"
                    role="menuitem"
                    data-hover-item={allItemsSelected ? undefined : ''}
                    className={selectionBarStyles.menuItem}
                    disabled={allItemsSelected}
                    onClick={() => {
                      setSelectionOverflowOpen(false)
                      setSelectedGroups(new Set(sortedGroupNames))
                      folderSelection?.onSelectAll()
                    }}
                  >
                    {tc('selectAll')}
                    {allItemsSelected && <Check className={selectionBarStyles.menuCheck} />}
                  </button>
                  <div className={selectionBarStyles.menuSeparator} />
                  <div className={selectionBarStyles.menuLabel}>{tc('status')}</div>
                  {VIDEO_REVIEW_STATUS_OPTIONS.map((option) => {
                    const checked = selectedStatusesAreUniform && bulkStatusValue === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="menuitemradio"
                        aria-checked={checked}
                        data-hover-item={bulkStatusLoading ? undefined : ''}
                        className={selectionBarStyles.menuItem}
                        disabled={bulkStatusLoading}
                        onClick={() => {
                          setSelectionOverflowOpen(false)
                          void handleBulkReviewStatus(option.value)
                        }}
                      >
                        <span
                          className={selectionBarStyles.statusDot}
                          style={{ backgroundColor: option.dotColor }}
                          aria-hidden="true"
                        />
                        <span>{t(option.labelKey)}</span>
                        {checked && <Check className={selectionBarStyles.menuCheck} />}
                      </button>
                    )
                  })}
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={selectedStatusesAreUniform && bulkStatusValue === null}
                    data-hover-item={bulkStatusLoading ? undefined : ''}
                    className={selectionBarStyles.menuItem}
                    disabled={bulkStatusLoading}
                    onClick={() => {
                      setSelectionOverflowOpen(false)
                      void handleBulkReviewStatus(null)
                    }}
                  >
                    <span
                      className={`${selectionBarStyles.statusDot} ${selectionBarStyles.statusDotEmpty}`}
                      aria-hidden="true"
                    />
                    <span>{t('removeReviewStatus')}</span>
                    {selectedStatusesAreUniform && bulkStatusValue === null && (
                      <Check className={selectionBarStyles.menuCheck} />
                    )}
                  </button>
                </SharedHover>
                {canDeleteSelection && (
                  <>
                    <div className={selectionBarStyles.menuSeparator} />
                    <button
                      type="button"
                      role="menuitem"
                      className={`${selectionBarStyles.menuItem} ${selectionBarStyles.menuItemDanger}`}
                      disabled={bulkDeleting || downloadingSelection}
                      onClick={() => {
                        setSelectionOverflowOpen(false)
                        void handleBulkDelete()
                      }}
                    >
                      {bulkDeleting
                        ? <Loader2 className={selectionBarStyles.spinner} />
                        : <SelectionIconTrash />}
                      <span>{tc('delete')}</span>
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
        {onMoveSelection && (
          <div className={selectionBarStyles.menuWrap}>
            <button
              type="button"
              className={selectionBarStyles.actionButton}
              ref={bulkMoveTriggerRef}
              onClick={() => {
                setSelectionOverflowOpen(false)
                setBulkMoveOpen((current) => !current)
              }}
              disabled={bulkMoving || selectedGroups.size === 0}
              aria-expanded={bulkMoveOpen}
              aria-haspopup="menu"
              aria-label={tu('moveTo')}
              title={tu('moveTo')}
            >
              {bulkMoving
                ? <Loader2 className={selectionBarStyles.spinner} />
                : <SelectionIconFolder />}
              <span className={selectionBarStyles.actionText}>{tu('moveTo')}</span>
            </button>
            {bulkMovePresence.mounted && (
              <>
                {/* 点外关闭的捕获面：铺满整屏，所以不进 Tab 顺序、也不报给读屏。
                    键盘出口在 bulkMoveOpen 那条文档级 Esc 上。 */}
                <div aria-hidden className={cn('fixed inset-0 z-[80] cursor-default', !bulkMoveOpen && 'pointer-events-none')} onClick={() => setBulkMoveOpen(false)} />
                <div
                  role="menu"
                  data-bulk-move-menu
                  data-state={bulkMovePresence.state}
                  aria-hidden={!bulkMoveOpen || undefined}
                  inert={!bulkMoveOpen || undefined}
                  className={selectionBarStyles.menu}
                >
                  <SharedHover radius={4} graceMs={80}>
                    <button type="button" role="menuitem" data-hover-item="" onClick={() => void handleBulkMove(null)} className={selectionBarStyles.menuItem}>{tu('rootFolder')}</button>
                    {folders.map((folder) => (
                      <button key={folder.id} type="button" role="menuitem" data-hover-item="" onClick={() => void handleBulkMove(folder.id)} className={selectionBarStyles.menuItem}>{folder.name}</button>
                    ))}
                  </SharedHover>
                </div>
              </>
            )}
          </div>
        )}
        <button
          type="button"
          className={selectionBarStyles.actionButton}
          onClick={handleDownloadSelection}
          disabled={downloadingSelection || (selectedLatestVideos.length === 0 && !(selectedGroups.size === 0 && selectedFolderCount === 1 && folderSelection?.onDownloadSingleFolderZip))}
          aria-label={tc('download')}
          title={tc('download')}
        >
          {downloadingSelection
            ? <Loader2 className={selectionBarStyles.spinner} />
            : <SelectionIconDownload />}
          <span className={selectionBarStyles.actionText}>{tc('download')}</span>
        </button>
      </div>
    </section>
  ) : null

  // 4:3 下统一采用项目里最高封面的比例，保证所有卡片同形；横版封面居中留边。
  const gridThumbAspect = thumbAspect === '4:3' && viewMode === 'grid'
    ? sortedGroupNames.reduce((aspect, groupName) => {
        const latest = getLatestVideo(videoGroups[groupName])
        return latest && latest.width > 0 && latest.height > 0
          ? Math.min(aspect, latest.width / latest.height)
          : aspect
      }, VIDEO_THUMB_ASPECT_RATIO['4:3'])
    : VIDEO_THUMB_ASPECT_RATIO[thumbAspect]

  return (
    <div className={cn('space-y-4 rounded-lg', selectionBarPresence.mounted && 'pb-14')}>
      {/* Upload Modal - handles full upload with TUS, processing shows inline after */}
      <VideoUploadModal
        isOpen={isUploadModalOpen}
        onClose={() => { setIsUploadModalOpen(false); setDroppedFiles([]) }}
        projectId={projectId}
        onUploadComplete={handleUploadComplete}
        initialFiles={droppedFiles}
      />
      <input
        ref={localVersionInputRef}
        type="file"
        accept={`video/*,${FILE_LIMITS.ALLOWED_EXTENSIONS.join(',')}`}
        className="hidden"
        onChange={handleLocalVersionFile}
      />
      {localVersionTargetGroup && localVersionFile && (
        <VideoUpload
          key={`${localVersionTargetGroup}:${localVersionFile.name}:${localVersionFile.lastModified}`}
          projectId={projectId}
          videoName={localVersionTargetGroup}
          initialFile={localVersionFile}
          autoStart
          compact
          onCancel={clearLocalVersionUpload}
          onUploadComplete={() => {
            clearLocalVersionUpload()
            handleUploadComplete()
          }}
        />
      )}

      {selectionToolbar && (() => {
        const portalTarget = selectionToolbarTargetId
          ? (selectionToolbarTarget?.isConnected ? selectionToolbarTarget : document.getElementById(selectionToolbarTargetId))
          : null
        return portalTarget
          ? createPortal(selectionToolbar, portalTarget)
          : <div className="border-y border-border py-2.5">{selectionToolbar}</div>
      })()}

      {sortedGroupNames.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center space-y-3">
            <Video className="w-8 h-8 mx-auto text-muted-foreground" />
            <p className="text-sm text-muted-foreground">{emptyMessage || t('noVideosYet')}</p>
            {!emptyMessage && canUpload && projectStatus !== 'APPROVED' && (
              <Button variant="outline" size="sm" onClick={() => setIsUploadModalOpen(true)}>
                <Upload className="w-3.5 h-3.5 mr-1" />
                {t('uploadFirstVideo')}
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {sortedGroupNames.length > 0 && (
        <ProjectGroupHeader
          countLabel={`${sortedGroupNames.length} 个资产`}
          sizeLabel={formatFileSize(assetsFileSize).replace(' KB', ' kB')}
          collapsed={videosSectionCollapsed}
          onToggleCollapsed={() => setVideosSectionCollapsed((current) => !current)}
          checked={allGroupsSelected}
          indeterminate={!allGroupsSelected && someGroupsSelected}
          onToggleChecked={() => setSelectedGroups(allGroupsSelected ? new Set() : new Set(sortedGroupNames))}
          selectAllLabel="选择全部资产"
          collapseLabel={videosSectionCollapsed ? `展开 ${sortedGroupNames.length} 个资产` : `折叠 ${sortedGroupNames.length} 个资产`}
        />
      )}

      {!videosSectionCollapsed && (
      <div
        className={viewMode === 'grid' ? 'grid content-start items-start gap-[16px]' : 'space-y-4'}
        style={viewMode === 'grid' ? { gridTemplateColumns: VIDEO_GRID_TEMPLATE[cardSize] } : undefined}
      >
      {sortedGroupNames.map((groupName) => {
        const groupVideos = videoGroups[groupName]
        const isExpanded = expandedGroup === groupName
        const latestVideo = getLatestVideo(groupVideos)!
        const displayLatestVideo = getDisplayVideo(latestVideo)
        const isSelected = selectedGroups.has(groupName)
        const processingCount = groupVideos.filter(v => v.status === 'PROCESSING').length
        const hasProcessingVideos = processingCount > 0
        const errorCount = groupVideos.filter(v => v.status === 'ERROR').length
        const hasErrorVideos = errorCount > 0
        const feedbackCount = comments.filter(comment => comment.videoId === latestVideo.id).length
        const uploadTimeLabel = formatVideoUploadTime(latestVideo.createdAt, latestVideo.updatedAt, latestVideo.created_at, latestVideo.uploadedAt)
        const uploaderName = displayLatestVideo.uploadedByName || latestVideo.uploadedByName || ''
        const uploadMetaText = `${uploaderName ? `${uploaderName}  •  ` : ''}${t('uploadedAt', { date: uploadTimeLabel })}`
        const isGridCard = viewMode === 'grid' && !isExpanded
        const titleClass = cn(
          'min-w-0',
          isGridCard
            ? cn(videoGridStyles.name, titleLines === 2 && videoGridStyles.nameClamp2)
            : 'text-lg'
        )
        const renderActionMenuItems = (submenuSide: 'left' | 'right') => (
          <SharedHover radius={4} graceMs={80}>
            <div className="relative" onMouseEnter={() => { cancelActionSubmenuClose(); setVersionSourceMenuGroup(null); setReviewStatusMenuGroup(null); setShareTypeMenuGroup(groupName) }} onMouseLeave={scheduleActionSubmenuClose}>
              <button type="button" role="menuitem" data-hover-item="" onClick={(event) => { event.stopPropagation(); setShareTypeMenuGroup(groupName); focusSubmenuFirstItem('share', true) }} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent" aria-haspopup="menu" aria-expanded={shareTypeMenuGroup === groupName} data-submenu-trigger="share">
                <Share2 className="h-4 w-4" /><span className="flex-1">分享</span><ChevronRight className="h-4 w-4 text-muted-foreground" />
              </button>
              {retainedShareGroup.value === groupName && (
                <div
                  ref={shareSubmenuRef}
                  role="menu"
                  aria-label={`${groupName} 分享类型`}
                  aria-hidden={shareTypeMenuGroup !== groupName || undefined}
                  inert={shareTypeMenuGroup !== groupName || undefined}
                  data-submenu-panel="share"
                  data-submenu-state={shareTypeMenuGroup === groupName ? 'open' : 'closed'}
                  data-submenu-side={submenuSide === 'left' ? 'left' : undefined}
                  onMouseEnter={cancelActionSubmenuClose}
                  onMouseLeave={scheduleActionSubmenuClose}
                  className={cn(motion.submenu, 'absolute top-0 z-[100] w-40 rounded-[8px] border border-border bg-popover p-1 text-popover-foreground shadow-md', submenuSide === 'left' ? 'right-full mr-[8.25px]' : 'left-full ml-[8.25px]')}
                >
                <SharedHover radius={4} graceMs={80}>
                  <button type="button" role="menuitem" data-hover-item="" onClick={(event) => { event.stopPropagation(); setActionMenuGroup(null); setShareTypeMenuGroup(null); onCreateShare?.('REVIEW', { scopeType: 'VIDEO', scopeId: latestVideo.id, name: groupName, versions: groupVideos.map(video => ({ id: video.id, version: video.version, versionLabel: video.versionLabel })) }) }} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent"><MessageSquare className="h-4 w-4" />审阅分享</button>
                  <button type="button" role="menuitem" data-hover-item="" onClick={(event) => { event.stopPropagation(); setActionMenuGroup(null); setShareTypeMenuGroup(null); onCreateShare?.('DELIVERY', { scopeType: 'VIDEO', scopeId: latestVideo.id, name: groupName, versions: groupVideos.map(video => ({ id: video.id, version: video.version, versionLabel: video.versionLabel })) }) }} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent"><CheckCircle2 className="h-4 w-4" />交付分享</button>
                </SharedHover>
              </div>
              )}
            </div>
            <button type="button" role="menuitem" data-hover-item="" disabled={previewingGroup === groupName} aria-busy={previewingGroup === groupName} onClick={(e) => { setActionMenuGroup(null); setVersionSourceMenuGroup(null); setReviewStatusMenuGroup(null); handlePreview(groupName, e) }} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent disabled:cursor-wait disabled:opacity-70">
              {previewingGroup === groupName ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}{t('previewVideo')}
            </button>
            <button type="button" role="menuitem" data-hover-item="" onClick={(e) => handleOpenReview(groupName, e)} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent">
              <ExternalLink className="h-4 w-4" />{t('openReviewPage')}
            </button>
            <button
              type="button"
              role="menuitem"
              data-hover-item=""
              onClick={(e) => {
                e.stopPropagation()
                setActionMenuGroup(null)
                setVersionSourceMenuGroup(null)
                setReviewStatusMenuGroup(null)
                onShowVideoInfo?.({
                  name: groupName,
                  videos: toSorted(groupVideos, (a, b) => b.version - a.version),
                })
              }}
              className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent"
            >
              <Layers3 className="h-4 w-4" />{t('versionInfo')}
            </button>
            <div
              className="relative"
              onMouseEnter={() => {
                cancelActionSubmenuClose()
                setShareTypeMenuGroup(null)
                setVersionSourceMenuGroup(null)
                setReviewStatusMenuGroup(groupName)
              }}
              onMouseLeave={scheduleActionSubmenuClose}
            >
              <button
                type="button"
                role="menuitem"
                data-hover-item=""
                onClick={(e) => {
                  e.stopPropagation()
                  setVersionSourceMenuGroup(null)
                  setReviewStatusMenuGroup(groupName)
                  focusSubmenuFirstItem('status', true)
                }}
                className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent"
                aria-haspopup="menu"
                aria-expanded={reviewStatusMenuGroup === groupName}
                data-submenu-trigger="status"
              >
                <ListChecks className="h-4 w-4" />
                <span className="flex-1">{t('setReviewStatus')}</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </button>
              {retainedStatusGroup.value === groupName && (
                <div
                  ref={statusSubmenuRef}
                  data-submenu-panel="status"
                  data-submenu-state={reviewStatusMenuGroup === groupName ? 'open' : 'closed'}
                  data-submenu-side={submenuSide === 'left' ? 'left' : undefined}
                  aria-hidden={reviewStatusMenuGroup !== groupName || undefined}
                  inert={reviewStatusMenuGroup !== groupName || undefined}
                  onMouseEnter={cancelActionSubmenuClose}
                  onMouseLeave={scheduleActionSubmenuClose}
                  className={cn(motion.submenu, 'absolute top-0 z-[100] w-44 overflow-hidden rounded-[8px] border border-border bg-popover p-1 text-popover-foreground shadow-md', submenuSide === 'left' ? 'right-full mr-[8.25px]' : 'left-full ml-[8.25px]')}
                  role="menu"
                >
                  <SharedHover radius={4} graceMs={80}>
                    {VIDEO_REVIEW_STATUS_OPTIONS.map(option => {
                      const isCurrent = getEffectiveVideoReviewStatus(displayLatestVideo) === option.value
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="menuitem"
                          data-hover-item=""
                          disabled={reviewStatusUpdatingVideoId === latestVideo.id || isCurrent}
                          onClick={(e) => {
                            e.stopPropagation()
                            void handleVideoReviewStatus(latestVideo, option.value)
                          }}
                          className="flex w-full items-center gap-2.5 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent disabled:cursor-wait disabled:opacity-60"
                        >
                          <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: option.dotColor }} />
                          <span className="flex-1">{t(option.labelKey)}</span>
                          {isCurrent && <Check className="h-4 w-4 text-primary" aria-hidden="true" />}
                        </button>
                      )
                    })}
                    <div className="my-1 border-t border-border" />
                    <button
                      type="button"
                      role="menuitem"
                      data-hover-item=""
                      disabled={reviewStatusUpdatingVideoId === latestVideo.id || getEffectiveVideoReviewStatus(displayLatestVideo) === null}
                      onClick={async (e) => {
                        e.stopPropagation()
                        if (!(await appConfirm(t('removeReviewStatusConfirm')))) return
                        void handleVideoReviewStatus(latestVideo, null)
                      }}
                      className="flex w-full items-center gap-2.5 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <CircleOff className="h-4 w-4 text-muted-foreground" />
                      {t('removeReviewStatus')}
                    </button>
                  </SharedHover>
                </div>
              )}
            </div>
            <div className="my-1 border-t border-border" />
            {projectStatus !== 'APPROVED' && (
              <div
                className="relative"
                onMouseEnter={() => {
                  cancelActionSubmenuClose()
                  setShareTypeMenuGroup(null)
                  setReviewStatusMenuGroup(null)
                  setVersionSourceMenuGroup(groupName)
                }}
                onMouseLeave={scheduleActionSubmenuClose}
              >
                <button
                  type="button"
                  role="menuitem"
                  data-hover-item=""
                  onClick={(e) => {
                    e.stopPropagation()
                    setReviewStatusMenuGroup(null)
                    setVersionSourceMenuGroup(groupName)
                    focusSubmenuFirstItem('version', true)
                  }}
                  className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent"
                  aria-haspopup="menu"
                  aria-expanded={versionSourceMenuGroup === groupName}
                  data-submenu-trigger="version"
                >
                  <Upload className="h-4 w-4" />
                  <span className="flex-1">{t('uploadNewVersion')}</span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </button>
                {retainedVersionGroup.value === groupName && (
                  <div
                    ref={versionSubmenuRef}
                    data-submenu-panel="version"
                    data-submenu-state={versionSourceMenuGroup === groupName ? 'open' : 'closed'}
                    data-submenu-side={submenuSide === 'left' ? 'left' : undefined}
                    aria-hidden={versionSourceMenuGroup !== groupName || undefined}
                    inert={versionSourceMenuGroup !== groupName || undefined}
                    onMouseEnter={cancelActionSubmenuClose}
                    onMouseLeave={scheduleActionSubmenuClose}
                    className={cn(motion.submenu, 'absolute top-0 z-[100] w-40 overflow-hidden rounded-[8px] border border-border bg-popover p-1 text-popover-foreground shadow-md', submenuSide === 'left' ? 'right-full mr-[8.25px]' : 'left-full ml-[8.25px]')}
                    role="menu"
                  >
                    <SharedHover radius={4} graceMs={80}>
                      <button type="button" data-hover-item="" onClick={(e) => openLocalVersionPicker(groupName, e)} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent">
                        <Upload className="h-4 w-4" />{t('localUpload')}
                      </button>
                      <button type="button" data-hover-item="" onClick={(e) => openCollectionVersionPicker(groupName, e)} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent">
                        <FolderInput className="h-4 w-4" />{t('collectionReplace')}
                      </button>
                    </SharedHover>
                  </div>
                )}
              </div>
            )}
            <button
              type="button"
              data-hover-item=""
              disabled={groupVideos.filter(v => v.status === 'READY').length < 2}
              onClick={(e) => { setActionMenuGroup(null); setVersionSourceMenuGroup(null); setReviewStatusMenuGroup(null); handleCompare(groupName, e) }}
              className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent disabled:cursor-not-allowed disabled:opacity-40"
            >
              <GitCompareArrows className="h-4 w-4" />{t('compareVersions')}
            </button>
            {projectStatus !== 'APPROVED' && (
              <>
                <button type="button" data-hover-item="" onClick={(e) => { setActionMenuGroup(null); setVersionSourceMenuGroup(null); setReviewStatusMenuGroup(null); handleStartEditGroupName(groupName, e) }} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent">
                  <Pencil className="h-4 w-4" />{t('editVideoName')}
                </button>
                {canDelete && (
                  <>
                    <div className="my-1 border-t border-border" />
                    <button type="button" onClick={(e) => { setActionMenuGroup(null); setVersionSourceMenuGroup(null); setReviewStatusMenuGroup(null); handleDeleteGroup(groupName, e) }} className="flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm text-destructive transition-colors hover:bg-destructive/10">
                      <Trash2 className="h-4 w-4" />{t('deleteVideo')}
                    </button>
                  </>
                )}
              </>
            )}
          </SharedHover>
        )

        return (
          <Card
            key={groupName}
            data-video-card
            data-card-context
            onContextMenu={(event) => {
              if (isEditableContextTarget(event.target)) return
              event.preventDefault()
              event.stopPropagation()
              const focusTarget = event.currentTarget.querySelector<HTMLElement>('[role="button"]') ?? event.currentTarget
              const point = contextMenuPointFromEvent(event, focusTarget)
              if (point) openActionMenuAt(groupName, point, focusTarget)
            }}
            draggable={latestVideo.status === 'READY'}
            onDragStart={(event) => handleVersionDragStart(event, latestVideo)}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('application/x-vitransfer-video-id')) {
                event.preventDefault()
                setDropTargetGroup(groupName)
              }
            }}
            onDragLeave={() => setDropTargetGroup(null)}
            onDrop={(event) => void handleVersionDrop(event, groupName)}
            className={cn(
              'group relative',
              isGridCard && videoGridStyles.card,
              isGridCard && isSelected && videoGridStyles.cardSelected,
              viewMode === 'grid' && isExpanded && 'col-span-full',
              !isGridCard && isSelected && 'border-primary ring-1 ring-primary shadow-elevation-lg',
              dropTargetGroup === groupName && 'border-primary ring-2 ring-primary/50'
            )}
          >
            <CardHeader
              className={cn(
                'relative cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset',
                isGridCard
                  ? videoGridStyles.header
                  : 'flex flex-row items-center justify-between space-y-0 py-3 px-3 sm:px-6 hover:bg-accent/50 active:bg-accent transition-colors'
              )}
              data-selected={isSelected || undefined}
              role="button"
              tabIndex={0}
              aria-label={groupName}
              onClick={(event) => handleCardClick(groupName, event)}
              onDoubleClick={(event) => handleCardDoubleClick(groupName, event)}
              onKeyDown={(event) => handleCardKeyDown(groupName, event)}
            >
              <button
                type="button"
                className={cn(
                  'absolute z-20 flex items-center justify-center text-white transition-[opacity,background-color,border-color,color,transform] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
                  isGridCard
                    ? videoGridStyles.checkbox
                    : 'left-3 top-3 h-5 w-5 rounded-[4px] border border-white/80 bg-black/25 shadow-sm',
                  !isGridCard && isSelected
                    ? 'scale-100 border-primary bg-primary text-primary-foreground opacity-100'
                    : !isGridCard && selectionMode
                      ? 'scale-100 border-muted-foreground/55 text-transparent opacity-100'
                      : !isGridCard
                        ? 'scale-100 border-white/80 bg-black/25 text-transparent opacity-100'
                        : null,
                  isGridCard && isSelected && videoGridStyles.checkboxSelected
                )}
                onClick={(event) => {
                  event.stopPropagation()
                  toggleGroupSelection(groupName)
                }}
                aria-label={isSelected ? t('deselectVideo') : t('selectVideo')}
                aria-pressed={isSelected}
              >
                <Check className={cn(isGridCard ? 'h-3 w-3' : 'h-3.5 w-3.5')} strokeWidth={3} />
              </button>
              <div className={cn('relative flex flex-1 min-w-0', isGridCard ? 'flex-col items-stretch' : 'items-center gap-3')}>
                {thumbnails[groupName] ? (
                  <div
                    className={cn(
                      'relative flex-shrink-0 cursor-pointer',
                      isGridCard
                        ? videoGridStyles.thumb
                        : 'overflow-hidden rounded-md border border-border bg-black'
                    )}
                    style={isGridCard ? { aspectRatio: String(gridThumbAspect) } : undefined}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      draggable={displayLatestVideo.status === 'READY'}
                      onDragStart={(event) => handleVersionDragStart(event, displayLatestVideo)}
                      src={thumbnails[groupName]}
                      alt={groupName}
                      loading="lazy"
                      className={cn(
                        isGridCard
                          ? cn('absolute inset-0 h-full w-full object-center', thumbFit === 'fill' ? 'object-cover' : 'object-contain')
                          : thumbFit === 'fill' ? 'w-20 h-12 rounded-md object-cover' : 'w-20 h-12 rounded-md object-contain'
                      )}
                    />
                    {isGridCard && feedbackCount > 0 ? (
                      <span className={videoGridStyles.commentCount}>
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true">
                          <path d="M8 2.667a5.333 5.333 0 0 0-4.659 7.925l-.663 2.375a.288.288 0 0 0 .355.355l2.376-.663A5.333 5.333 0 1 0 8 2.666Z" stroke="currentColor" strokeMiterlimit="10" strokeLinejoin="round" />
                          <circle cx="5.833" cy="8" r=".667" fill="currentColor" />
                          <circle cx="8" cy="8" r=".667" fill="currentColor" />
                          <circle cx="10.167" cy="8" r=".667" fill="currentColor" />
                        </svg>
                        {feedbackCount}
                      </span>
                    ) : null}
                    {isGridCard && displayLatestVideo.duration ? (
                      <span className={videoGridStyles.duration}>
                        {formatVideoTimecode(displayLatestVideo.duration)}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <div draggable={displayLatestVideo.status === 'READY'} onDragStart={(event) => handleVersionDragStart(event, displayLatestVideo)} className={cn('relative flex flex-shrink-0 items-center justify-center', isGridCard ? videoGridStyles.thumb : 'w-20 h-12 rounded-md border border-border bg-black')} style={isGridCard ? { aspectRatio: String(gridThumbAspect) } : undefined}>
                    <Video className={cn('text-muted-foreground', isGridCard ? 'h-6 w-6' : 'h-5 w-5')} />
                    {isGridCard && feedbackCount > 0 ? (
                      <span className={videoGridStyles.commentCount}>
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true">
                          <path d="M8 2.667a5.333 5.333 0 0 0-4.659 7.925l-.663 2.375a.288.288 0 0 0 .355.355l2.376-.663A5.333 5.333 0 1 0 8 2.666Z" stroke="currentColor" strokeMiterlimit="10" strokeLinejoin="round" />
                          <circle cx="5.833" cy="8" r=".667" fill="currentColor" />
                          <circle cx="8" cy="8" r=".667" fill="currentColor" />
                          <circle cx="10.167" cy="8" r=".667" fill="currentColor" />
                        </svg>
                        {feedbackCount}
                      </span>
                    ) : null}
                    {isGridCard && displayLatestVideo.duration ? (
                      <span className={videoGridStyles.duration}>
                        {formatVideoTimecode(displayLatestVideo.duration)}
                      </span>
                    ) : null}
                  </div>
                )}
                {(!isGridCard || showCardInfo) && (
                <div className={cn('min-w-0', isGridCard ? videoGridStyles.details : 'flex-1')} data-lines={isGridCard ? titleLines : undefined}>
                  <div className={cn(isGridCard ? videoGridStyles.nameRow : 'flex items-center gap-2 flex-wrap')}>
                    {editingGroupName === groupName ? (
                      <CardTitle className={titleClass}>{groupName}</CardTitle>
                    ) : (
                      <>
                        <CardTitle
                          className={titleClass}
                          title={tu('doubleClickRename')}
                          onClick={(event) => event.stopPropagation()}
                          onDoubleClick={(event) => { event.stopPropagation(); handleStartEditGroupName(groupName, event) }}
                        >
                          {groupName}
                        </CardTitle>
                        {!isGridCard && <VideoReviewStatusBadge video={displayLatestVideo} />}
                        {isExpanded && projectStatus !== 'APPROVED' && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 text-muted-foreground hover:text-primary hover:bg-primary-visible flex-shrink-0"
                              onClick={(e) => handleStartEditGroupName(groupName, e)}
                              title={t('editVideoName')}
                            >
                              <Pencil className="w-3 h-3" />
                            </Button>
                            {canDelete && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 text-destructive hover:text-destructive hover:bg-destructive-visible flex-shrink-0"
                                onClick={(e) => handleDeleteGroup(groupName, e)}
                                disabled={deletingGroup === groupName}
                                title={t('deleteVideo')}
                              >
                                {deletingGroup === groupName
                                  ? <Loader2 className="w-3 h-3 animate-spin" />
                                  : <Trash2 className="w-3 h-3" />}
                              </Button>
                            )}
                          </>
                        )}
                        {isExpanded && groupVideos.filter(v => v.status === 'READY').length > 1 && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            onClick={(e) => handleCompare(groupName, e)}
                          >
                            <GitCompareArrows className="mr-1.5 h-3.5 w-3.5" />
                            {t('compareVersions')}
                          </Button>
                        )}
                        {!isGridCard && hasProcessingVideos && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-primary-visible text-primary border border-primary-visible flex-shrink-0">
                            <div className="animate-spin rounded-full h-2.5 w-2.5 border-b border-primary"></div>
                            {processingCount} {t('processing')}
                          </span>
                        )}
                        {!isGridCard && hasErrorVideos && (
                          latestVideo.status === 'ERROR' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-destructive-visible text-destructive border border-destructive-visible flex-shrink-0">
                              {errorCount} {t('error')}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-muted text-muted-foreground border border-border flex-shrink-0">
                              {t('historicalErrors', { count: errorCount })}
                            </span>
                          )
                        )}
                      </>
                    )}
                  </div>
                  {showCardInfo && editingGroupName !== groupName && (
                    isGridCard ? (
                      <div className={videoGridStyles.metaRow}>
                        <FrameioMetaTooltip title={uploadMetaText} className={videoGridStyles.meta}>
                          {uploadMetaText}
                        </FrameioMetaTooltip>
                      </div>
                    ) : (
                      <p className={cn('mt-1 flex w-full min-w-0 items-center gap-2 text-muted-foreground', 'gap-4 text-sm')}>
                        {uploaderName && <span className="min-w-0 truncate">{uploaderName}</span>}
                        {uploaderName && <span className="shrink-0" aria-hidden="true">·</span>}
                        <span className="min-w-0 truncate tabular-nums" title={uploadTimeLabel}>{t('uploadedAt', { date: uploadTimeLabel })}</span>
                        <span className="shrink-0 whitespace-nowrap font-medium">{latestVideo.versionLabel || `v${latestVideo.version}`}</span>
                        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums" title={t('feedbackCount', { count: feedbackCount })}>
                          <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{feedbackCount}</span>
                        </span>
                      </p>
                    )
                  )}
                </div>
                )}
                {editingGroupName !== groupName && (!isGridCard || showCardInfo) && (
                  isExpanded ? (
                    <button
                      type="button"
                      className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={(event) => {
                        event.stopPropagation()
                        setExpandedGroup(null)
                      }}
                      title={t('collapseVersion')}
                      aria-label={t('collapseVersion')}
                    >
                      <ChevronUp className="h-5 w-5" />
                    </button>
                  ) : (
                    <div
                      className={cn(
                        'relative flex-shrink-0',
                        actionMenuGroup === groupName ? 'z-[70]' : 'z-10',
                        isGridCard && videoGridStyles.action
                      )}
                    >
                      <button
                        type="button"
                        className={cn(
                          'flex items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
                          isGridCard ? 'h-6 w-6' : 'h-7 w-7'
                        )}
                        onClick={(e) => {
                          e.stopPropagation()
                          actionMenuTriggerRef.current = e.currentTarget
                          actionMenuReturnRef.current = e.currentTarget
                          setShareTypeMenuGroup(null)
                          setVersionSourceMenuGroup(null)
                          setReviewStatusMenuGroup(null)
                          if (actionMenuGroup === groupName && actionMenuPoint === null) {
                            closeActionMenus()
                            return
                          }
                          if (actionMenuCloseTimer.current) {
                            window.clearTimeout(actionMenuCloseTimer.current)
                            actionMenuCloseTimer.current = null
                          }
                          setActionMenuPoint(null)
                          setActionMenuRenderedGroup(groupName)
                          setActionMenuGroup(groupName)
                        }}
                        aria-label={t('videoActions')}
                        title={t('videoActions')}
                        aria-haspopup="menu"
                        aria-expanded={actionMenuGroup === groupName}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true">
                          <path fillRule="evenodd" clipRule="evenodd" d="M13 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM9.5 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Zm-5 0a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z" fill="currentColor" />
                        </svg>
                      </button>
                      {actionMenuRenderedGroup === groupName && actionMenuPoint === null && (
                        <DialogPrimitive.Root
                          open={actionMenuGroup === groupName}
                          modal={false}
                          onOpenChange={(open) => {
                            if (open) return
                            const restoreFocus = !outsideMenuRef.current
                            outsideMenuRef.current = false
                            closeActionMenus(restoreFocus)
                          }}
                        >
                          <DialogPrimitive.Portal>
                            {/* Keep overflow visible so the side submenus are not
                                clipped by the scroll container. The hook
                                positions this against the trigger's measured
                                rect and flips it above/below near an edge. */}
                            <DialogPrimitive.Content
                              ref={attachActionMenuContent}
                              role="menu"
                              aria-label={t('videoActions')}
                              aria-describedby={undefined}
                              onKeyDown={handleActionMenuKeyDown}
                              onOpenAutoFocus={(event) => event.preventDefault()}
                              onCloseAutoFocus={(event) => event.preventDefault()}
                              onEscapeKeyDown={(event) => event.preventDefault()}
                              onInteractOutside={(event) => {
                                if (actionMenuTriggerRef.current?.contains(event.target as Node)) {
                                  event.preventDefault()
                                  return
                                }
                                outsideMenuRef.current = true
                              }}
                              className={cn('fixed z-[90] w-52 rounded-[8px] border border-border bg-popover p-1 text-popover-foreground outline-none', motion.surface, motion.anchoredMenu)}
                              style={{
                                left: actionMenuPosition.left,
                                top: actionMenuPosition.top,
                                visibility: actionMenuPosition.ready ? undefined : 'hidden',
                                maxHeight: actionMenuPosition.ready ? actionMenuPosition.maxHeight : undefined,
                                overflowY: actionMenuPosition.ready && actionMenuPosition.height >= actionMenuPosition.maxHeight && !shareTypeMenuGroup && !reviewStatusMenuGroup && !versionSourceMenuGroup ? 'auto' : undefined,
                                ['--surface-y' as string]: actionMenuPosition.side === 'bottom' ? '-8px' : '8px',
                              }}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <DialogPrimitive.Title className="sr-only">{t('videoActions')}</DialogPrimitive.Title>
                              {renderActionMenuItems(activeSubmenuSide)}
                            </DialogPrimitive.Content>
                          </DialogPrimitive.Portal>
                        </DialogPrimitive.Root>
                      )}
                      {actionMenuRenderedGroup === groupName && actionMenuPoint && (
                        <OverlayMenu
                          open={actionMenuGroup === groupName}
                          onOpenChange={(open) => { if (!open) closeActionMenus(false) }}
                          label={t('videoActions')}
                          anchorPoint={actionMenuPoint}
                          placement={{ side: 'bottom', align: 'start', gap: 6, pointer: true }}
                          returnFocusRef={actionMenuReturnRef}
                          menuRef={actionMenuRef}
                          onKeyDown={handleActionMenuKeyDown}
                          onEscape={() => {
                            if (shareTypeMenuGroup || reviewStatusMenuGroup || versionSourceMenuGroup) {
                              setShareTypeMenuGroup(null)
                              setReviewStatusMenuGroup(null)
                              setVersionSourceMenuGroup(null)
                              return true
                            }
                            return false
                          }}
                          className="w-52 rounded-[8px] shadow-none"
                        >
                          {renderActionMenuItems(activeSubmenuSide)}
                        </OverlayMenu>
                      )}
                    </div>
                  )
                )}
              </div>
            </CardHeader>

            {isGridCard && !isExpanded && showStatusField && (
              <div className={videoGridStyles.statusField} onClick={(event) => event.stopPropagation()}>
                <div className={videoGridStyles.statusBox}>
                  <svg className={videoGridStyles.statusIcon} width="16" height="16" viewBox="0 0 16 16" fill="none" focusable="false" aria-hidden="true">
                    <path d="M10.807 7.251A.75.75 0 0 0 10.249 6H5.751a.75.75 0 0 0-.557 1.252l2.252 2.5a.75.75 0 0 0 1.115 0l2.246-2.5Z" fill="currentColor" />
                    <path fillRule="evenodd" clipRule="evenodd" d="M2 3.75C2 2.784 2.784 2 3.75 2h8.5c.966 0 1.75.784 1.75 1.75v8.5A1.75 1.75 0 0 1 12.25 14h-8.5A1.75 1.75 0 0 1 2 12.25v-8.5Zm1.75-.25a.25.25 0 0 0-.25.25v8.5c0 .138.112.25.25.25h8.5a.25.25 0 0 0 .25-.25v-8.5a.25.25 0 0 0-.25-.25h-8.5Z" fill="currentColor" />
                  </svg>
                  <div className={videoGridStyles.statusLabel}>{tc('status')}</div>
                  <div className={videoGridStyles.statusContent}>
                    {(() => {
                      const currentStatus = getEffectiveVideoReviewStatus(displayLatestVideo)
                      const option = VIDEO_REVIEW_STATUS_OPTIONS.find((item) => item.value === currentStatus)
                      return option ? (
                        <span className="flex min-w-0 items-center gap-1 text-[13px] font-[420] leading-5 text-foreground">
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: option.dotColor }} aria-hidden="true" />
                          <span className="truncate">{t(option.labelKey)}</span>
                        </span>
                      ) : null
                    })()}
                    <VideoReviewStatusControl
                      value={getEffectiveVideoReviewStatus(displayLatestVideo)}
                      loading={reviewStatusUpdatingVideoId === latestVideo.id}
                      hideEmptyLabel
                      overlay
                      onValueChange={(status) => void handleVideoReviewStatus(latestVideo, status)}
                    />
                  </div>
                </div>
              </div>
            )}

            {isExpanded && (
              <CardContent className="border-t border-border pt-0 px-3 sm:px-6 space-y-4">
                {/* Upload new version for this video */}
                {projectStatus !== 'APPROVED' && (
                  <div className="mt-4">
                    <h4 className="text-sm font-medium mb-3">{t('uploadNewVersion')}</h4>
                    <p className="mb-3 text-xs text-muted-foreground">{t('versionUploadDescription')}</p>
                    <VideoUpload
                      projectId={projectId}
                      videoName={groupName}
                      onUploadComplete={handleUploadComplete}
                    />
                  </div>
                )}

                {/* Version list */}
                <div className="mt-5">
                  <h4 className="text-sm font-medium mb-3">{t('allVersions')}</h4>
                  <VideoList
                    videos={groupVideos}
                    canDelete={canDelete}
                    onRefresh={onRefresh}
                  />
                </div>
              </CardContent>
            )}
          </Card>
        )
      })}
      </div>
      )}

      <Dialog
        open={!!editingGroupName}
        onOpenChange={(open) => {
          if (!open && !savingGroupName) handleCancelEditGroupName()
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onPointerDownOutside={() => {
            if (!savingGroupName) handleCancelEditGroupName()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('editVideoName')}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (editingGroupName) handleSaveGroupName(editingGroupName)
            }}
          >
            <Input
              value={editGroupValue}
              onChange={(event) => setEditGroupValue(event.target.value)}
              autoFocus
              disabled={!!savingGroupName}
              aria-label={t('videoName')}
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={handleCancelEditGroupName} disabled={!!savingGroupName}>
                {tc('cancel')}
              </Button>
              <Button type="submit" disabled={!!savingGroupName || !editGroupValue.trim()}>
                {savingGroupName ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {tc('save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!collectionTargetGroup}
        onOpenChange={(open) => {
          if (!open && !promotingCollectionUploadId) {
            setCollectionTargetGroup(null)
            setSelectedCollectionUploadId(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('collectionReplaceTitle')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t('collectionReplaceDescription', { name: collectionTargetGroup || '' })}
            </p>
            {collectionLoading ? (
              <div className="flex min-h-36 items-center justify-center">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : collectionUploads.length === 0 ? (
              <div className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                {t('noCollectedVideos')}
              </div>
            ) : (
              <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                {collectionUploads.map((upload) => {
                  const selected = selectedCollectionUploadId === upload.id
                  return (
                    <button
                      key={upload.id}
                      type="button"
                      onClick={() => setSelectedCollectionUploadId(upload.id)}
                      className={cn(
                        'flex w-full items-start gap-3 rounded-md border p-3 text-left transition-colors',
                        selected ? 'border-primary bg-primary/5 ring-1 ring-primary/20' : 'border-border hover:bg-accent'
                      )}
                    >
                      <span className={cn('mt-0.5 rounded-md p-2', selected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
                        <Video className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium" title={upload.fileName}>{upload.fileName}</span>
                        <span className="mt-1 block text-xs text-muted-foreground">{formatFileSize(Number(upload.fileSize))}</span>
                        <span className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                          <Clock3 className="h-3.5 w-3.5" />{formatCollectedUploadTime(upload.createdAt)}
                        </span>
                      </span>
                      {selected && <CheckCircle2 className="mt-1 h-4 w-4 text-primary" />}
                    </button>
                  )
                })}
              </div>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setCollectionTargetGroup(null)
                  setSelectedCollectionUploadId(null)
                }}
                disabled={!!promotingCollectionUploadId}
              >
                {tc('cancel')}
              </Button>
              <Button type="button" onClick={promoteCollectedUpload} disabled={!selectedCollectionUploadId || !!promotingCollectionUploadId}>
                {promotingCollectionUploadId ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FolderInput className="mr-2 h-4 w-4" />}
                {t('confirmCollectionReplace')}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={retainedPreview.open} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent
          className="sm:max-w-3xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            previewTriggerRef.current?.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle className="truncate">{retainedPreview.value?.name} — {retainedPreview.value?.label}</DialogTitle>
          </DialogHeader>
          {retainedPreview.value && (retainedPreview.value.source === 'unavailable' || retainedPreview.value.failure) ? (
            <div className="space-y-4 rounded-lg border border-border bg-muted/30 p-6 text-center">
              <p className="text-sm text-muted-foreground">
                {retainedPreview.value.source === 'unavailable'
                  ? t('previewUnavailable')
                  : retainedPreview.value.failure === 'hls-unsupported'
                    ? t('previewHlsOnly')
                    : t('previewLoadFailed')}
              </p>
              <Button
                type="button"
                onClick={(event) => {
                  const targetName = retainedPreview.value?.name
                  setPreview(null)
                  if (targetName) handleOpenReview(targetName, event)
                }}
              >
                <ExternalLink className="mr-2 h-4 w-4" />
                {t('openReviewPage')}
              </Button>
            </div>
          ) : retainedPreview.value ? (
            <QuickPreviewPlayer
              progressiveUrl={retainedPreview.value.source === 'progressive' ? retainedPreview.value.progressiveUrl : undefined}
              hlsUrl={retainedPreview.value.source === 'hls' ? retainedPreview.value.hlsUrl : undefined}
              onPlaybackError={(cause) => {
                setPreview(current => {
                  if (!current || current.failure) return current
                  return { ...current, failure: cause === 'unsupported' ? 'hls-unsupported' : 'playback' }
                })
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      {comparisonPresence.value && (
        <VideoComparison
          open={comparisonPresence.open}
          videoVersions={comparisonPresence.value}
          comments={comparisonComments}
          defaultQuality="720p"
          onClose={() => {
            setComparisonVideos(null)
            setComparisonComments([])
          }}
        />
      )}

      {selectionMode && <div aria-hidden className="h-12" />}

    </div>
  )
}
