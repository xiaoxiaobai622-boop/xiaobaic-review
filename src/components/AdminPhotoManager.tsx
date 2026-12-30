'use client'

import { useCallback, useEffect, useImperativeHandle, useMemo, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { ArrowDownUp, Check, CheckCircle2, Copy, Download, ExternalLink, Folder, FolderInput, FolderOpen, GitCompareArrows, Image as ImageIcon, Images, Layers3, ListChecks, MessageSquare, MoreHorizontal, Package, PanelTop, Pencil, Search, Share2, SlidersHorizontal, Trash2, Upload, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import OverlayMenu from '@/components/OverlayMenu'
import { SharedHover } from '@/components/ui/SharedHover'
import { appConfirm, appPrompt } from '@/components/AppDialogProvider'
import ProjectFolderCard from '@/components/projects/ProjectFolderCard'
import ProjectGroupHeader from '@/components/projects/ProjectGroupHeader'
import selectionStyles from '@/components/projects/VideoSelectionBar.module.css'
import VideoReviewStatusBadge from '@/components/VideoReviewStatusBadge'
import CreateShareDialog, { type SharePreset, type ShareTarget } from '@/components/CreateShareDialog'
import PhotoReviewViewer from '@/components/PhotoReviewViewer'
import PhotoAssetsDialog from '@/components/photos/PhotoAssetsDialog'
import PhotoComments from '@/components/photos/PhotoComments'
import PhotoSegments from '@/components/photos/PhotoSegments'
import { PhotoApprovalButton, usePhotoReviewState } from '@/components/photos/PhotoReviewWorkspace'
import { usePhotoUploadQueue } from '@/hooks/usePhotoUploadQueue'
import { downloadPhotoZip, photoMutation, photoRequest, usePhotoLibrary } from '@/hooks/usePhotoLibrary'
import { currentPhoto, groupPhotos, photoContentUrl, type PhotoAlbumRecord, type PhotoRecord } from '@/lib/photo-library-types'
import { VIDEO_REVIEW_STATUS_OPTIONS, getEffectiveVideoReviewStatus, type VideoReviewStatus } from '@/lib/video-review-status'
import { cn, formatFileSize } from '@/lib/utils'
import { usePresence, useRetainedValue } from '@/hooks/usePresence'
import {
  WorkspaceMediaCard, WorkspaceMediaCardBody, WorkspaceMediaCardHeader, WorkspaceMediaDetails,
  WorkspaceMediaListMeta, WorkspaceMediaMeta, WorkspaceMediaMore, WorkspaceMediaSelection,
  WorkspaceMediaStatus, WorkspaceMediaThumbnail, WorkspaceMediaTitle, WorkspaceMediaVersion,
} from '@/components/projects/WorkspaceMediaCard'
import {
  WorkspaceMediaMenu, WorkspaceMenuBranch, WorkspaceMenuDivider, WorkspaceMenuItem, WorkspaceMenuSelection, useWorkspaceMenuBranches,
} from '@/components/projects/WorkspaceMediaMenu'
import { contextMenuPoint, elementContextPoint, isEditableContextTarget, type ContextMenuPoint } from '@/lib/context-menu'
import { VIDEO_GRID_TEMPLATE } from '@/lib/video-view-prefs'

const displayKey = 'vitransfer-admin-photo-display-prefs'
const sortKey = 'vitransfer-admin-photo-sort-prefs'
const dragType = 'application/x-project-photo'
const photoTypes = /\.(jpe?g|png|gif|webp|avif)$/i
const displayDefault = { mode: 'grid', size: 'medium', ratio: '16:9', fit: 'fit', metadata: true, status: true, titleLines: 1, flatten: false }
type Menu = {
  x: number
  y: number
  opener: HTMLElement | null
  type: 'display' | 'sort' | 'move' | 'batchStatus' | 'batchActions'
}
type MediaTarget = { type: 'photo'; photo: PhotoRecord } | { type: 'album'; album: PhotoAlbumRecord }
type MediaMenu = MediaTarget & { open: boolean; opener: HTMLElement; point?: ContextMenuPoint }

export type PhotoWorkspaceActions = {
  uploadPhotos: () => void
  uploadFolder: () => void
  addAlbum: () => void
}

type Props = {
  actionsRef?: Ref<PhotoWorkspaceActions>
  projectId: string
  albumId: string | null
  onAlbumChange: (id: string | null, name?: string) => void
  onAlbumsChange?: (albums: PhotoAlbumRecord[]) => void
  onCountsChange: (albums: number, photos: number) => void
  onChange: () => void
  onOpenViewer: () => void
  onInspectorChange: (active: boolean) => void
  active: boolean
  canEdit: boolean
  canUpload: boolean
  canDelete: boolean
  canShare: boolean
  enableRevisions: boolean
  projectApproved: boolean
  refreshKey: number
  viewerVisible: boolean
  commentsVisible: boolean
}

function readPrefs<T>(key: string, defaults: T): T {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') } }
  catch { return defaults }
}

async function filesFromDirectory(entry: FileSystemDirectoryEntry): Promise<File[]> {
  const reader = entry.createReader()
  const files: File[] = []
  for (;;) {
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (!entries.length) return files
    for (const child of entries) {
      if (child.isDirectory) files.push(...await filesFromDirectory(child as FileSystemDirectoryEntry))
      else if (photoTypes.test(child.name)) files.push(await new Promise<File>((resolve, reject) => (child as FileSystemFileEntry).file(resolve, reject)))
    }
  }
}

function Portal({ id, children }: { id: string; children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => { setHost(document.getElementById(id)) }, [id])
  return host ? createPortal(children, host) : null
}

function PhotoGroupBody({ open, className, style, children }: { open: boolean; className: string; style?: CSSProperties; children: ReactNode }) {
  const presence = usePresence(open, 180)
  if (!presence.mounted) return null
  return (
    <div data-state={presence.state} aria-hidden={!open || undefined} inert={!open}
      className={cn('-mx-[2px] grid transition-[grid-template-rows] duration-[175ms] ease-[cubic-bezier(.2,.4,.1,1)] motion-reduce:transition-none',
        open ? 'grid-rows-[1fr] starting:grid-rows-[0fr]' : 'pointer-events-none grid-rows-[0fr]')}>
      <div className="min-h-0 overflow-hidden">
        {/* Reserve space for the cards' 2px outer ring inside the collapse clip. */}
        <div className={cn('grid p-[2px]', className)} style={style}>{children}</div>
      </div>
    </div>
  )
}

export default function AdminPhotoManager({
  actionsRef, projectId, albumId, onAlbumChange, onAlbumsChange, onCountsChange, onChange, onOpenViewer, onInspectorChange, active, canEdit, canUpload, canDelete,
  canShare, enableRevisions, projectApproved, refreshKey, viewerVisible, commentsVisible,
}: Props) {
  const router = useRouter()
  const t = useTranslations('photoReview')
  const tv = useTranslations('videos')
  const tu = useTranslations('videoUi')
  const [display, setDisplay] = useState(() => readPrefs(displayKey, displayDefault))
  const [sort, setSort] = useState(() => readPrefs(sortKey, { key: 'updatedAt', direction: 'desc' }))
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const [filters, setFilters] = useState<VideoReviewStatus[]>([])
  const [collapsed, setCollapsed] = useState({ albums: false, photos: false })
  const [selected, setSelected] = useState<string[]>([])
  const [albumSelections, setAlbumSelections] = useState<string[]>([])
  const [activePhotoId, setActivePhotoId] = useState<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [mediaMenu, setMediaMenu] = useState<MediaMenu | null>(null)
  const mediaBranches = useWorkspaceMenuBranches()
  const [assetTarget, setAssetTarget] = useState<PhotoRecord | null>(null)
  const [share, setShare] = useState<{ target: ShareTarget; preset: SharePreset } | null>(null)
  const retainedShare = useRetainedValue(share, 150).value
  const [error, setError] = useState('')
  const [drop, setDrop] = useState<string | null>(null)
  const [rename, setRename] = useState<string | null>(null)
  const [compareKey, setCompareKey] = useState(0)
  const folderMenuRef = useRef<HTMLButtonElement>(null)
  const uploadInput = useRef<HTMLInputElement>(null)
  const uploadFolder = useRef<HTMLInputElement>(null)
  const { drawings, setDrawings, highlight, setHighlight } = usePhotoReviewState()
  const { library, error: loadError, refresh } = usePhotoLibrary(projectId)
  const { queue, addToQueue, cancelUpload } = usePhotoUploadQueue({ projectId, albumId, maxConcurrent: 1, onUploadComplete: refresh })
  const groupMap = useMemo(() => groupPhotos(library?.photos ?? []), [library])
  const activePhoto = library?.photos.find(photo => photo.id === activePhotoId)
  const versions = activePhoto ? groupMap.get(activePhoto.name) ?? [activePhoto] : []
  const draft = drawings?.id === activePhoto?.id ? drawings?.shapes ?? [] : []
  const album = library?.albums.find(item => item.id === albumId)
  const canTransfer = canUpload && !projectApproved
  const canDownload = Boolean(library?.canDownload)
  const folderVisible = !albumId && !display.flatten
  useEffect(() => {
    if (album && active) onAlbumChange(album.id, album.name)
  }, [active, album, onAlbumChange])
  const synced = useRef(refreshKey)
  const selectedCount = selected.length + albumSelections.length
  const bar = useRetainedValue(active && selectedCount ? selectedCount : null, 140)
  const photosOnly = selected.length > 0 && albumSelections.length === 0

  useEffect(() => { try { localStorage.setItem(displayKey, JSON.stringify(display)) } catch {} }, [display])
  useEffect(() => { try { localStorage.setItem(sortKey, JSON.stringify(sort)) } catch {} }, [sort])
  useEffect(() => {
    if (synced.current === refreshKey) return
    synced.current = refreshKey
    void refresh()
  }, [refreshKey, refresh])
  useEffect(() => {
    if (!library) return
    onCountsChange(library.albums.length, library.groupCount)
    onAlbumsChange?.(library.albums)
  }, [library, onAlbumsChange, onCountsChange])
  useEffect(() => { onInspectorChange(Boolean(active && activePhoto)) }, [active, activePhoto, onInspectorChange])
  useEffect(() => { if (searchOpen) searchInput.current?.focus() }, [searchOpen])

  const photos = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    return [...groupMap.values()].flatMap(versions => {
      const photo = currentPhoto(versions)
      if (!photo || (albumId ? photo.albumId !== albumId : !display.flatten && photo.albumId !== null)) return []
      if (query && !versions.some(version => [version.name, version.fileName].some(value => value.toLocaleLowerCase().includes(query)))) return []
      if (filters.length && !filters.includes(getEffectiveVideoReviewStatus(photo) ?? 'PENDING_REVIEW')) return []
      return [photo]
    }).sort((a, b) => {
      let result = 0
      switch (sort.key) {
        case 'name': result = a.name.localeCompare(b.name, undefined, { numeric: true }); break
        case 'size': result = Number(a.fileSize) - Number(b.fileSize); break
        case 'createdAt': result = a.createdAt.localeCompare(b.createdAt); break
        case 'status': result = (getEffectiveVideoReviewStatus(a) ?? '').localeCompare(getEffectiveVideoReviewStatus(b) ?? ''); break
        default: result = a.updatedAt.localeCompare(b.updatedAt)
      }
      return (sort.direction === 'asc' ? 1 : -1) * result || a.name.localeCompare(b.name)
    })
  }, [groupMap, albumId, display.flatten, search, filters, sort])

  const onNavigate = useCallback((direction: number) => {
    if (!activePhoto || photos.length < 2) return
    const index = photos.findIndex(photo => photo.name === activePhoto.name)
    const next = photos[(index + direction + photos.length) % photos.length]
    if (next) { setActivePhotoId(next.id); setCompareKey(0) }
  }, [photos, activePhoto])

  async function run(action: () => Promise<unknown>, update = true) {
    setError('')
    try {
      await action()
      if (update) { await refresh(); onChange() }
    } catch (error) {
      setError(error instanceof Error ? error.message : t('operationFailed'))
    }
  }

  const endpoint = `/api/projects/${projectId}/photo-albums`
  const changeAlbum = (id: string | null, name?: string) => { setSelected([]); setAlbumSelections([]); setActivePhotoId(null); onAlbumChange(id, name) }
  const createAlbum = async (name: string) => {
    const existing = library?.albums.find(album => album.name === name)
    if (existing) return existing
    const result = await photoRequest<{ album: PhotoAlbumRecord }>(endpoint, null, photoMutation('POST', { name }))
    return result.album
  }
  function enqueue(files: File[], destination: string | null, targetName?: string) {
    if (!canTransfer) return
    for (const file of files.filter(file => photoTypes.test(file.name))) addToQueue(file, destination, targetName)
  }
  function pick(target?: PhotoRecord) {
    const field = uploadInput.current
    if (!canTransfer || !field) return
    field.dataset.photoId = target?.id ?? ''
    field.click()
  }

  useImperativeHandle(actionsRef, () => ({
    uploadPhotos: () => pick(),
    uploadFolder: () => {
      if (canTransfer && (albumId || canEdit)) uploadFolder.current?.click()
    },
    addAlbum: () => {
      if (!canEdit) return
      void run(async () => {
        const name = await appPrompt(t('newAlbum'))
        if (name?.trim()) {
          const created = await createAlbum(name.trim())
          changeAlbum(created.id, created.name)
        }
      })
    },
  }))

  function batch(action: 'move' | 'delete' | 'reviewStatus', ids: string[], extra: Record<string, unknown> = {}) {
    return photoRequest('/api/photos/batch', null, photoMutation('POST', { projectId, action, photoIds: ids, ...extra }))
  }

  function handleDrop(event: DragEvent, destination: string | null) {
    event.preventDefault(); event.stopPropagation(); setDrop(null)
    if (!canEdit) return
    const id = event.dataTransfer.getData(dragType)
    if (id) {
      void run(() => batch('move', selected.includes(id) ? selected : [id], { albumId: destination }))
      return
    }
    const directories = Array.from(event.dataTransfer.items).map(item => item.webkitGetAsEntry?.()).filter((entry): entry is FileSystemDirectoryEntry => Boolean(entry?.isDirectory))
    const files = Array.from(event.dataTransfer.files)
    if (!canTransfer) return
    void run(async () => {
      if (!directories.length) enqueue(files, destination)
      else for (const entry of directories) {
        const album = await createAlbum(entry.name)
        enqueue(await filesFromDirectory(entry), album.id)
      }
    })
  }

  function dragOver(event: DragEvent, destination: string | null) {
    if (!canEdit || (!event.dataTransfer.types.includes(dragType) && !canTransfer)) return
    event.preventDefault(); event.stopPropagation(); setDrop(destination ?? 'root')
    event.dataTransfer.dropEffect = event.dataTransfer.types.includes(dragType) ? 'move' : 'copy'
  }

  function clearSelection() {
    setMenuOpen(false)
    setSelected([])
    setAlbumSelections([])
  }

  function trashSelection() {
    if (!albumSelections.length) { deletePhotos(selected); return }
    void run(async () => {
      if (!await appConfirm(t('trashConfirm'))) return
      for (const id of albumSelections) await photoRequest(`${endpoint}/${id}`, null, photoMutation('DELETE'))
      const ownedBySelectedAlbum = new Set(library?.photos.filter(photo => photo.albumId && albumSelections.includes(photo.albumId)).map(photo => photo.id))
      const remaining = selected.filter(id => !ownedBySelectedAlbum.has(id))
      if (remaining.length) await batch('delete', remaining)
      clearSelection()
    })
  }

  function showMenu(event: { clientX: number; clientY: number; currentTarget: EventTarget | null; preventDefault: () => void; stopPropagation: () => void }, input: Pick<Menu, 'type'>) {
    event.preventDefault(); event.stopPropagation()
    const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    const rect = target?.getBoundingClientRect()
    const focusable = 'button, a[href], [role="button"]'
    const opener = target?.matches(focusable) ? target : target?.querySelector<HTMLElement>(focusable) ?? null
    setMenu({ ...input, opener, x: event.clientX || rect?.left || 0, y: event.clientY || rect?.bottom || 0 })
    closeMediaMenu()
    setMenuOpen(true)
  }
  function item(label: string, action: () => void, disabled = false) {
    return <button key={label} type="button" role="menuitem" data-hover-item="" disabled={disabled} className="w-full rounded px-2.5 py-2 text-left text-xs hover:bg-transparent disabled:opacity-50" onClick={() => { setMenuOpen(false); action() }}>{label}</button>
  }
  function deletePhotos(ids: string[], versionOnly = false) {
    void run(async () => {
      if (!await appConfirm(t('trashConfirm'))) return
      if (versionOnly) await photoRequest(`/api/photos/${ids[0]}`, null, photoMutation('DELETE'))
      else await batch('delete', ids)
      setSelected([]); setActivePhotoId(null)
    })
  }
  function deleteAlbum(id: string) {
    void run(async () => {
      if (!await appConfirm(t('trashConfirm'))) return
      await photoRequest(`${endpoint}/${id}`, null, photoMutation('DELETE'))
      if (albumId === id) changeAlbum(null)
    })
  }
  function downloadIds(ids: string[]) {
    for (const id of ids) {
      const anchor = document.createElement('a')
      anchor.href = photoContentUrl(library?.contentToken ?? '', id, 'download')
      anchor.download = ''
      anchor.click()
    }
  }
  function downloadSelected(zip: boolean) {
    const ids = new Set(selected)
    for (const versions of groupMap.values()) {
      const photo = currentPhoto(versions)
      if (photo?.albumId && albumSelections.includes(photo.albumId)) ids.add(photo.id)
    }
    if (zip) void run(() => downloadPhotoZip(projectId, { scope: 'selection', photoIds: [...ids], includeAssets: true }), false)
    else downloadIds([...ids])
  }
  function photoReviewUrl(id: string) {
    const params = new URLSearchParams({ photo: id, from: 'photos' })
    if (albumId) params.set('photoAlbum', albumId)
    return `/studio/projects/${projectId}/share?${params}`
  }
  function openPhoto(photo: PhotoRecord, compare = false) {
    setActivePhotoId(photo.id)
    setCompareKey(key => compare ? key + 1 : 0)
    onOpenViewer()
  }
  function sharePhoto(photo: PhotoRecord, preset: SharePreset) {
    const versions = (groupMap.get(photo.name) ?? [photo]).filter(item => item.status === 'READY')
    setShare({ target: { scopeType: 'PHOTO', scopeId: photo.id, name: photo.name, versions }, preset })
  }

  function closeMediaMenu() {
    setMediaMenu(current => current?.open ? { ...current, open: false } : current)
    mediaBranches.close()
  }
  function openMediaMenu(target: MediaTarget, opener: HTMLElement, point?: ContextMenuPoint) {
    setMenuOpen(false)
    mediaBranches.close()
    setMediaMenu({ ...target, opener, point, open: true })
    if (point && target.type === 'photo') {
      const id = target.photo.id
      setSelected(current => current.includes(id) ? current : [...current, id])
    }
  }
  function openPhotoContextMenu(event: MouseEvent, photo: PhotoRecord) {
    if (isEditableContextTarget(event.target)) return
    const opener = event.currentTarget.querySelector<HTMLElement>('[data-media-primary]')
    const point = contextMenuPoint(event, opener)
    if (!point || !opener) return
    event.preventDefault()
    event.stopPropagation()
    openMediaMenu({ type: 'photo', photo }, opener, point)
  }
  function onPhotoContextKey(event: KeyboardEvent, photo: PhotoRecord) {
    if (isEditableContextTarget(event.target) || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return
    const opener = event.target instanceof HTMLElement ? event.target : null
    if (!opener) return
    event.preventDefault()
    event.stopPropagation()
    openMediaMenu({ type: 'photo', photo }, opener, elementContextPoint(opener))
  }
  function openAlbumMenu(event: MouseEvent, album: PhotoAlbumRecord) {
    const opener = event.currentTarget instanceof HTMLElement && event.currentTarget.matches('button')
      ? event.currentTarget : event.currentTarget.querySelector<HTMLElement>('button')
    const point = event.type === 'contextmenu' ? contextMenuPoint(event, opener) : undefined
    if (!opener || point === null) return
    event.preventDefault()
    event.stopPropagation()
    openMediaMenu({ type: 'album', album }, opener, point)
  }
  function menuAction(action: () => void) {
    return () => { closeMediaMenu(); action() }
  }
  function shareMenu(side: 'left' | 'right', onShare: (preset: SharePreset) => void) {
    return <WorkspaceMenuBranch id="share" label={t('share')} icon={<Share2 />} side={side} branches={mediaBranches}>
      <WorkspaceMenuItem icon={<MessageSquare />} onClick={menuAction(() => onShare('REVIEW'))}>{t('shareReview')}</WorkspaceMenuItem>
      <WorkspaceMenuItem icon={<CheckCircle2 />} onClick={menuAction(() => onShare('DELIVERY'))}>{t('shareDelivery')}</WorkspaceMenuItem>
    </WorkspaceMenuBranch>
  }

  function albumMenu(album: PhotoAlbumRecord, side: 'left' | 'right') {
    const albumUrl = `/studio/projects/${projectId}?workspace=photos&photoAlbum=${encodeURIComponent(album.id)}`
    return <>
      <WorkspaceMenuSelection selected={albumSelections.includes(album.id)} onClick={menuAction(() => {
        mediaMenu?.opener.focus({ preventScroll: true })
        setAlbumSelections(values => selectToggle(values, album.id))
      })} />
      <WorkspaceMenuDivider />
      {canShare && shareMenu(side, preset => setShare({ target: { scopeType: 'PHOTO_ALBUM', scopeId: album.id, name: album.name }, preset }))}
      <WorkspaceMenuItem icon={<FolderOpen />} onClick={menuAction(() => changeAlbum(album.id, album.name))}>{t('openAlbum')}</WorkspaceMenuItem>
      <WorkspaceMenuItem icon={<ExternalLink />} onClick={menuAction(() => window.open(albumUrl, '_blank', 'noopener,noreferrer'))}>{t('openNewTab')}</WorkspaceMenuItem>
      <WorkspaceMenuItem icon={<Copy />} onClick={menuAction(() => void run(async () => navigator.clipboard.writeText(new URL(albumUrl, window.location.origin).href), false))}>{t('copyAlbumLink')}</WorkspaceMenuItem>
      {(canDownload || canEdit || canDelete) && <WorkspaceMenuDivider />}
      {canDownload && <WorkspaceMenuItem icon={<Download />} onClick={menuAction(() => void run(() => downloadPhotoZip(projectId, { scope: 'album', albumId: album.id }), false))}>{t('downloadZip')}</WorkspaceMenuItem>}
      {canDownload && <WorkspaceMenuItem icon={<Download />} onClick={menuAction(() => downloadIds([...groupMap.values()].flatMap(versions => {
        const photo = currentPhoto(versions)
        return photo?.albumId === album.id ? [photo.id] : []
      })))}>{t('downloadOriginal')}</WorkspaceMenuItem>}
      {canEdit && <WorkspaceMenuItem icon={<Pencil />} onClick={menuAction(() => void run(async () => {
        const name = await appPrompt(t('rename'), album.name)
        if (name?.trim()) await photoRequest(`${endpoint}/${album.id}`, null, photoMutation('PATCH', { name: name.trim() }))
      }))}>{t('rename')}</WorkspaceMenuItem>}
      {canDelete && <>
        <WorkspaceMenuDivider />
        <WorkspaceMenuItem icon={<Trash2 />} danger onClick={menuAction(() => deleteAlbum(album.id))}>{t('trash')}</WorkspaceMenuItem>
      </>}
    </>
  }

  function updatePhotoStatus(photo: PhotoRecord, reviewStatus: VideoReviewStatus | null) {
    void run(() => photoRequest(`/api/photos/${photo.id}`, null, photoMutation('PATCH', { reviewStatus })))
  }

  function photoMenu(photo: PhotoRecord, side: 'left' | 'right') {
    const candidates = groupMap.get(photo.name) ?? [photo]
    const status = getEffectiveVideoReviewStatus(photo)
    const destinations = [{ id: null, name: t('root') }, ...(library?.albums ?? [])]
      .filter(destination => destination.id !== photo.albumId)
    return <>
      <WorkspaceMenuSelection selected={selected.includes(photo.id)} onClick={menuAction(() => {
        mediaMenu?.opener.focus({ preventScroll: true })
        setSelected(values => selectToggle(values, photo.id))
      })} />
      <WorkspaceMenuDivider />
      {canShare && shareMenu(side, preset => sharePhoto(photo, preset))}
      <WorkspaceMenuItem icon={<PanelTop />} onClick={menuAction(() => openPhoto(photo))}>{t('openViewer')}</WorkspaceMenuItem>
      <WorkspaceMenuItem icon={<ExternalLink />} onClick={menuAction(() => router.push(photoReviewUrl(photo.id)))}>{t('reviewPage')}</WorkspaceMenuItem>
      <WorkspaceMenuItem icon={<Layers3 />} onClick={menuAction(() => setActivePhotoId(photo.id))}>{t('versionInfo')}</WorkspaceMenuItem>
      {canEdit && photo.status === 'READY' &&
        <WorkspaceMenuBranch id="status" label={tv('setReviewStatus')} icon={<ListChecks />} side={side} branches={mediaBranches} wide>
          {VIDEO_REVIEW_STATUS_OPTIONS.map(option => <WorkspaceMenuItem key={option.value} disabled={status === option.value}
            icon={<span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: option.dotColor }} />}
            onClick={menuAction(() => updatePhotoStatus(photo, option.value))}>
            <span className="flex-1">{tv(option.labelKey)}</span>
            {status === option.value && <Check className="text-primary" aria-hidden />}
          </WorkspaceMenuItem>)}
        </WorkspaceMenuBranch>}
      <WorkspaceMenuDivider />
      {canTransfer && enableRevisions && <WorkspaceMenuItem icon={<Upload />} onClick={menuAction(() => pick(photo))}>{t('uploadVersion')}</WorkspaceMenuItem>}
      {(canEdit || (canDownload && photo.assetCount > 0)) && <WorkspaceMenuItem icon={<Package />} onClick={menuAction(() => {
        mediaMenu?.opener.focus({ preventScroll: true })
        setAssetTarget(photo)
      })}>{t('assets')}</WorkspaceMenuItem>}
      <WorkspaceMenuItem icon={<GitCompareArrows />} disabled={candidates.filter(item => item.status === 'READY').length < 2}
        onClick={menuAction(() => openPhoto(photo, true))}>{t('compare')}</WorkspaceMenuItem>
      {canEdit && albumId && <WorkspaceMenuItem icon={<ImageIcon />} onClick={menuAction(() => void run(() => photoRequest(`${endpoint}/${albumId}`, null,
        photoMutation('PATCH', { coverPhotoId: photo.id }))))}>{t('setCover')}</WorkspaceMenuItem>}
      {canEdit && destinations.length > 0 && <WorkspaceMenuBranch id="move" label={t('move')} icon={<FolderInput />} side={side} branches={mediaBranches} wide>
        {destinations.map(destination =>
          <WorkspaceMenuItem key={destination.id ?? 'root'} icon={<Folder />} onClick={menuAction(() => void run(async () => {
            await batch('move', [photo.id], { albumId: destination.id })
            setSelected(current => current.filter(id => id !== photo.id))
          }))}>{destination.name}</WorkspaceMenuItem>)}
      </WorkspaceMenuBranch>}
      {canDownload && <WorkspaceMenuItem icon={<Download />} onClick={menuAction(() => downloadIds([photo.id]))}>{t('downloadOriginal')}</WorkspaceMenuItem>}
      {canEdit && <WorkspaceMenuItem icon={<Pencil />} onClick={menuAction(() => setRename(photo.id))}>{t('rename')}</WorkspaceMenuItem>}
      {canDelete && <>
        <WorkspaceMenuDivider />
        <WorkspaceMenuItem icon={<Trash2 />} danger onClick={menuAction(() => deletePhotos([photo.id]))}>{t('trash')}</WorkspaceMenuItem>
      </>}
    </>
  }

  const albumWidths: Record<string, number> = { small: 115, medium: 168, large: 230 }
  const albumGrid = { gridTemplateColumns: `repeat(auto-fill,minmax(min(100%,${albumWidths[display.size] ?? albumWidths.medium}px),1fr))` }
  const photoGrid = { gridTemplateColumns: VIDEO_GRID_TEMPLATE[display.size === 'small' ? 'sm' : display.size === 'large' ? 'lg' : 'md'] }
  const list = display.mode === 'list'
  const selectToggle = (values: string[], id: string) => values.includes(id) ? values.filter(item => item !== id) : [...values, id]

  return <div className="min-w-0 space-y-3 pb-12" onDragOver={event => dragOver(event, albumId)} onDrop={event => handleDrop(event, albumId)}>
    <input ref={uploadInput} id="studio-photo-upload" type="file" accept=".jpg,.jpeg,.png,.gif,.webp,.avif" multiple hidden onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      const target = library?.photos.find(photo => photo.id === event.currentTarget.dataset.photoId)
      enqueue(files, target ? target.albumId : albumId, target?.name)
      delete event.currentTarget.dataset.photoId
      event.currentTarget.value = ''
    }} />
    <input ref={uploadFolder} type="file" multiple hidden {...{ webkitdirectory: '' }} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []).filter(file => photoTypes.test(file.name))
      event.currentTarget.value = ''
      if (!canTransfer || !files.length) return
      if (albumId) {
        enqueue(files, albumId)
        return
      }
      const name = files[0]?.webkitRelativePath.split('/')[0]
      if (canEdit && name) void run(async () => {
        const created = await createAlbum(name)
        enqueue(files, created.id)
        changeAlbum(created.id, created.name)
      })
    }} />
    <div className="sticky top-0 z-10 -mx-3 flex flex-wrap items-center justify-between gap-1 border-b-2 border-background bg-popover px-3 pb-2 pt-1 sm:-mx-4 sm:px-4">
      <div className="flex min-w-0 items-center gap-2">
        {album && <Button variant="outline" size="sm" onClick={() => changeAlbum(null)} onDragOver={event => dragOver(event, null)} onDrop={event => handleDrop(event, null)} className={cn(drop === 'root' && 'ring-1 ring-primary')}>{t('root')}</Button>}
        <h2 className="truncate text-sm font-semibold">{album?.name ?? t('library')}</h2>
        {album && <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t('actions')} onClick={event => openAlbumMenu(event, album)}><MoreHorizontal className="h-4 w-4" /></Button>}
      </div>
      <SharedHover className="flex flex-wrap items-center gap-0.5" radius={6}>
        {searchOpen && <Input ref={searchInput} type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={t('search')} aria-label={t('search')} className="h-8 w-36 sm:w-48" />}
        <Button size="icon" variant="ghost" data-hover-item="" className="h-8 w-8 hover:bg-transparent" aria-label={t('search')} title={t('search')} onClick={() => { if (searchOpen) setSearch(''); setSearchOpen(!searchOpen) }}><Search className="h-4 w-4" /></Button>
        <Button size="icon" variant="ghost" data-hover-item="" className="h-8 w-8 hover:bg-transparent" aria-label={t('display')} title={t('display')} onClick={event => showMenu(event, { type: 'display' })}><SlidersHorizontal className="h-4 w-4" /></Button>
        <Button size="icon" variant="ghost" data-hover-item="" className="h-8 w-8 hover:bg-transparent" aria-label={t('sortFilter')} title={t('sortFilter')} onClick={event => showMenu(event, { type: 'sort' })}><ArrowDownUp className="h-4 w-4" /></Button>
      </SharedHover>
    </div>
    {(error || loadError) && <p role="alert" className="rounded border border-destructive/30 px-3 py-2 text-sm text-destructive">{error || loadError}</p>}
    {queue.some(item => item.status !== 'completed') && <div aria-live="polite" className="divide-y divide-border rounded-md border border-border px-2">
      {queue.filter(item => item.status !== 'completed').map(item => <div key={item.id} className="flex flex-wrap items-center gap-2 px-1 py-1.5 text-xs">
        <span className="min-w-0 flex-1 truncate">{item.file.name}</span>
        {item.error ? <span className="text-destructive">{item.error}</span> : <progress max={100} value={item.progress} className="w-16" />}
        <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={t('close')} onClick={() => void cancelUpload(item.id)}><X className="h-4 w-4" /></Button>
      </div>)}
    </div>}
    {folderVisible && Boolean(library?.albums.length) && <section>
      <ProjectGroupHeader countLabel={t('albumCount', { count: library?.albums.length ?? 0 })} collapsed={collapsed.albums} onToggleCollapsed={() => setCollapsed(value => ({ ...value, albums: !value.albums }))}
        checked={Boolean(library?.albums.length && albumSelections.length === library.albums.length)} indeterminate={albumSelections.length > 0 && albumSelections.length !== library?.albums.length}
        selectAllLabel={t('selectAll')} collapseLabel={t('toggleAlbums')} onToggleChecked={() => setAlbumSelections(albumSelections.length ? [] : library?.albums.map(album => album.id) ?? [])} />
      <PhotoGroupBody open={!collapsed.albums} className="gap-3" style={albumGrid}>
        {library?.albums.filter(album => album.name.toLowerCase().includes(search.toLowerCase())).map(album => <div key={album.id} className="min-h-0" onContextMenu={event => openAlbumMenu(event, album)}>
          <ProjectFolderCard folder={album} count={album.photoCount} coverUrls={album.coverPhotoIds.map(id => photoContentUrl(library.contentToken, id, 'thumb'))}
            selected={albumSelections.includes(album.id)} showSelection={selectedCount > 0} onToggleSelected={() => setAlbumSelections(values => selectToggle(values, album.id))}
            showInfo={display.metadata} titleLines={display.titleLines === 2 ? 2 : 1} menuOpen={Boolean(mediaMenu?.open && mediaMenu.type === 'album' && mediaMenu.album.id === album.id)}
            menuButtonRef={folderMenuRef} dropTarget={drop === album.id} onOpen={() => changeAlbum(album.id, album.name)}
            onMenuClick={event => openAlbumMenu(event, album)} onDragEnter={event => dragOver(event, album.id)} onDragOver={event => dragOver(event, album.id)}
            onDragLeave={() => setDrop(null)} onDrop={event => handleDrop(event, album.id)} />
        </div>)}
      </PhotoGroupBody>
    </section>}
    <section>
      <ProjectGroupHeader countLabel={t('photoCount', { count: photos.length })} collapsed={collapsed.photos} onToggleCollapsed={() => setCollapsed(value => ({ ...value, photos: !value.photos }))}
        checked={Boolean(photos.length && photos.every(photo => selected.includes(photo.id)))} indeterminate={photos.some(photo => selected.includes(photo.id)) && !photos.every(photo => selected.includes(photo.id))}
        selectAllLabel={t('selectAll')} collapseLabel={t('togglePhotos')} onToggleChecked={() => setSelected(photos.every(photo => selected.includes(photo.id)) ? [] : photos.map(photo => photo.id))} />
      <PhotoGroupBody open={!collapsed.photos} className={list ? 'gap-4' : 'items-start gap-[16px]'} style={!list ? photoGrid : undefined}>
        {photos.map(photo => {
          const checked = selected.includes(photo.id)
          const href = photoReviewUrl(photo.id)
          const lines = display.titleLines === 2 ? 2 : 1
          const moreOpen = Boolean(mediaMenu?.open && mediaMenu.type === 'photo' && mediaMenu.photo.id === photo.id)
          const size = formatFileSize(Number(photo.fileSize))
          const dimensions = photo.width && photo.height ? `${photo.width}×${photo.height}` : size
          const details = `${photo.fileName} · ${size} · ${new Date(photo.createdAt).toLocaleDateString()}`
          return <WorkspaceMediaCard key={photo.id} kind="photo" grid={!list} selected={checked}
            className={cn('min-w-0', activePhoto?.name === photo.name && 'border-primary/70')}
            onContextMenu={event => openPhotoContextMenu(event, photo)}
            onKeyDown={event => onPhotoContextKey(event, photo)}
            draggable={canEdit} onDragStart={event => {
              event.dataTransfer.setData(dragType, photo.id)
              event.dataTransfer.effectAllowed = 'move'
            }}>
            <WorkspaceMediaCardHeader grid={!list} selected={checked} href={href} onClick={event => {
              if (event.target instanceof Element && !event.target.closest('a, button, input, [data-media-status]')) router.push(href)
            }}>
              <WorkspaceMediaSelection grid={!list} selected={checked} selectionMode={selectedCount > 0}
                label={t(checked ? 'deselectPhoto' : 'selectPhoto', { name: photo.name })}
                onToggle={() => setSelected(values => selectToggle(values, photo.id))} />
              <WorkspaceMediaCardBody grid={!list}>
                <WorkspaceMediaThumbnail grid={!list} aspect={display.ratio.replace(':', '/')} name={photo.name} href={href}
                  source={photo.hasThumbnail ? photoContentUrl(library?.contentToken ?? '', photo.id, 'thumb') : undefined}
                  cover={display.fit === 'fill'} draggable={false} commentCount={photo.commentCount} badge={photo.versionLabel}
                  fallback={<span className="inline-flex flex-col items-center gap-1 px-2 text-center text-xs text-muted-foreground">
                    <Images className="h-5 w-5" />{photo.status === 'ERROR' ? t('unavailable') : t('processing')}
                  </span>} />
                <WorkspaceMediaDetails grid={!list} lines={lines} meta={display.metadata && (list ?
                  <WorkspaceMediaListMeta>
                    <span className="truncate" title={details}>{dimensions}</span>
                    <WorkspaceMediaVersion>{photo.versionLabel}</WorkspaceMediaVersion>
                    <span className="inline-flex shrink-0 items-center gap-1"><MessageSquare className="h-3.5 w-3.5" aria-hidden />{photo.commentCount}</span>
                    {photo.assetCount > 0 && <span className="inline-flex shrink-0 items-center gap-1"><Package className="h-3.5 w-3.5" aria-hidden />{photo.assetCount}</span>}
                  </WorkspaceMediaListMeta> : <WorkspaceMediaMeta title={details}>{dimensions}{photo.assetCount > 0 && <> · {t('assets')} {photo.assetCount}</>}</WorkspaceMediaMeta>
                )}>
                  {rename === photo.id ? <Input autoFocus defaultValue={photo.name} className="h-7 text-xs"
                    onBlur={event => { const name = event.currentTarget.value.trim(); setRename(null); if (name && name !== photo.name) void run(() => photoRequest(`/api/photos/${photo.id}`, null, photoMutation('PATCH', { name }))) }}
                    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') setRename(null) }} /> :
                    <WorkspaceMediaTitle grid={!list} lines={lines} title={photo.name}
                      onClick={event => { if (canEdit) event.stopPropagation() }}
                      onDoubleClick={() => { if (canEdit) setRename(photo.id) }}>{photo.name}</WorkspaceMediaTitle>}
                  {list && display.status && photo.status === 'READY' && <VideoReviewStatusBadge video={photo} />}
                </WorkspaceMediaDetails>
                <WorkspaceMediaMore grid={!list} open={moreOpen} label={t('actions')} onClick={event => {
                  if (moreOpen && !mediaMenu?.point) closeMediaMenu()
                  else openMediaMenu({ type: 'photo', photo }, event.currentTarget)
                }} />
              </WorkspaceMediaCardBody>
            </WorkspaceMediaCardHeader>
            {!list && display.status && photo.status === 'READY' && <WorkspaceMediaStatus status={getEffectiveVideoReviewStatus(photo)}
              disabled={!canEdit} onChange={status => updatePhotoStatus(photo, status)} />}
          </WorkspaceMediaCard>
        })}
      </PhotoGroupBody>
      {!library ? <p className="px-2 py-6 text-sm text-muted-foreground">{loadError ? t('operationFailed') : t('loading')}</p> : !photos.length && <div className="grid min-h-40 place-content-center justify-items-center gap-2 rounded-md border border-dashed border-border p-5 text-center">
        <Images className="h-6 w-6 text-muted-foreground" /><p className="text-sm text-muted-foreground">{search || filters.length ? t('noMatching') : t('noPhotos')}</p>
        {canTransfer && !search && !filters.length && <Button size="sm" variant="outline" onClick={() => pick()}><Upload className="mr-1.5 h-4 w-4" />{t('uploadPhotos')}</Button>}
      </div>}
    </section>
    {mediaMenu && <WorkspaceMediaMenu open={mediaMenu.open} onClose={closeMediaMenu}
      anchor={mediaMenu.point ? null : mediaMenu.opener} point={mediaMenu.point} focusTarget={mediaMenu.opener}
      label={mediaMenu.type === 'photo' ? mediaMenu.photo.name : mediaMenu.album.name} branches={mediaBranches}>
      {side => mediaMenu.type === 'photo' ? photoMenu(mediaMenu.photo, side) : albumMenu(mediaMenu.album, side)}
    </WorkspaceMediaMenu>}
    <OverlayMenu open={menuOpen} onOpenChange={setMenuOpen} label={t('actions')} returnFocusElement={menu?.opener}
      anchorPoint={menu ? { x: menu.x, y: menu.y } : null} width={220}>
      {menu?.type === 'display' ? <div className="space-y-2 p-2 text-xs">
        <PhotoSegments choices={[t('grid'), t('list')]} active={list ? 1 : 0} onChange={index => setDisplay(value => ({ ...value, mode: index ? 'list' : 'grid' }))} />
        {([{ key: 'size', options: ['small', 'medium', 'large'] }, { key: 'ratio', options: ['16:9','4:3','1:1','3:4','9:16'] }, { key: 'fit', options: ['fit','fill'] }] as const).map(({ key, options }) =>
          <label key={key} className="flex items-center justify-between gap-2">{t(key)}<select className="min-w-0 rounded border border-input bg-background p-1" value={display[key]} onChange={event => setDisplay(value => ({ ...value, [key]: event.target.value }))}>
            {options.map(option => <option key={option} value={option}>{key === 'ratio' ? option : t(option as 'fit')}</option>)}
          </select></label>)}
        <label className="flex items-center justify-between gap-2">{t('titleLines')}<select className="rounded border border-input bg-background p-1" value={display.titleLines} onChange={event => setDisplay(value => ({ ...value, titleLines: Number(event.target.value) }))}><option>1</option><option>2</option></select></label>
        {(['metadata','status','flatten'] as const).map(key => <label key={key} className="flex items-center gap-2"><input type="checkbox" checked={display[key]} onChange={event => setDisplay(value => ({ ...value, [key]: event.target.checked }))} />{t(key)}</label>)}
      </div> : menu?.type === 'sort' ? <div className="space-y-2 p-2 text-xs">
        <select aria-label={t('sortFilter')} className="w-full rounded border border-input bg-background p-1.5" value={sort.key} onChange={event => setSort(value => ({ ...value, key: event.target.value }))}>
          {(['updatedAt','createdAt','name','size','status'] as const).map(key => <option key={key} value={key}>{t(key)}</option>)}
        </select>
        <PhotoSegments choices={[t('descending'), t('ascending')]} active={sort.direction === 'asc' ? 1 : 0} onChange={index => setSort(value => ({ ...value, direction: index ? 'asc' : 'desc' }))} />
        {VIDEO_REVIEW_STATUS_OPTIONS.map(option => <label key={option.value} className="flex items-center gap-2"><input type="checkbox" checked={filters.includes(option.value)} onChange={() => setFilters(values => values.includes(option.value) ? values.filter(value => value !== option.value) : [...values, option.value])} />{tv(option.labelKey)}</label>)}
      </div> : <SharedHover className="max-h-[65dvh] overflow-auto p-1" radius={5}>
        {menu?.type === 'move' && [{ id: null, name: t('root') }, ...(library?.albums ?? [])].map(album => item(album.name, () => void run(async () => {
          await batch('move', selected, { albumId: album.id }); setSelected([])
        })))}
        {menu?.type === 'batchActions' && <>
          {photosOnly && canEdit && item(t('status'), () => { setMenu({ ...menu, type: 'batchStatus' }); setMenuOpen(true) })}
          {canDownload && item(t('downloadOriginal'), () => downloadSelected(false))}
          {canDelete && item(t('trash'), trashSelection)}
        </>}
        {menu?.type === 'batchStatus' && photosOnly && VIDEO_REVIEW_STATUS_OPTIONS.map(option => item(tv(option.labelKey), () => void run(() => batch('reviewStatus', selected, { reviewStatus: option.value }))))}
      </SharedHover>}
    </OverlayMenu>
    {bar.mounted && <Portal id="video-selection-toolbar">
      <section data-selection-bar data-photo-selection-bar data-state={bar.state} aria-hidden={!bar.open || undefined} inert={!bar.open}
        aria-live="polite" aria-atomic="true" className={selectionStyles.bar}>
        <div className={selectionStyles.info}>
          <button type="button" className={selectionStyles.dismiss} aria-label={tu('clearSelection')} title={tu('clearSelection')} onClick={clearSelection}>
            <X size={16} aria-hidden="true" />
          </button>
          <span className={selectionStyles.text}>{t('selected', { count: bar.value ?? selectedCount })}</span>
        </div>
        {/* Leave room for the local Next indicator, including its expanded issue badge. */}
        <div className={cn(selectionStyles.actions, process.env.NODE_ENV === 'development' && 'max-sm:!justify-start sm:pe-44')}>
          {(canDownload || canDelete || (canEdit && photosOnly)) && <button type="button" className={selectionStyles.iconAction}
            aria-label={tu('more')} title={tu('more')} aria-haspopup="menu"
            aria-expanded={menuOpen && (menu?.type === 'batchActions' || menu?.type === 'batchStatus')}
            onClick={event => showMenu(event, { type: 'batchActions' })}>
            <MoreHorizontal size={16} aria-hidden="true" />
          </button>}
          {canEdit && photosOnly && <button type="button" className={selectionStyles.actionButton} aria-label={t('move')} title={t('move')}
            aria-haspopup="menu" aria-expanded={menuOpen && menu?.type === 'move'} onClick={event => showMenu(event, { type: 'move' })}>
            <Folder size={16} aria-hidden="true" /><span className={selectionStyles.actionText}>{t('move')}</span>
          </button>}
          {canDownload && <button type="button" className={selectionStyles.actionButton} aria-label={t('downloadZip')} title={t('downloadZip')} onClick={() => downloadSelected(true)}>
            <Download size={16} aria-hidden="true" /><span className={selectionStyles.actionText}>{t('downloadZip')}</span>
          </button>}
        </div>
      </section>
    </Portal>}
    {active && activePhoto && library && <>
      <Portal id="photo-version-inspector">
        <div className="space-y-2 px-3 pb-3 pt-3">
          <div className="flex items-center justify-between gap-2"><h3 className="truncate text-sm font-semibold">{activePhoto.name}</h3><Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setActivePhotoId(null)} aria-label={t('close')}><X className="h-4 w-4" /></Button></div>
          <Link href={photoReviewUrl(activePhoto.id)} className="inline-flex items-center gap-1 rounded text-xs underline"><ExternalLink className="h-3 w-3" />{t('reviewPage')}</Link>
          {canEdit && library.canApprove && <PhotoApprovalButton photo={activePhoto} onRefresh={() => { void refresh(); onChange() }} />}
          {versions.map((version, index) => <div key={version.id} className={cn('rounded-md border border-border px-2 py-2 text-xs', version.id === activePhoto.id && 'border-primary/60')}>
            <button type="button" className="flex w-full items-center gap-2 rounded p-0.5 text-left hover:bg-muted" onClick={() => setActivePhotoId(version.id)}>
              <strong>{version.versionLabel}</strong><span className="truncate" title={version.fileName}>{version.fileName}</span>
            </button>
            <p className="mt-1 break-words text-muted-foreground">{version.fileType} · {formatFileSize(Number(version.fileSize))}</p>
            {version.width && version.height && <p className="text-muted-foreground">{version.width} × {version.height} · {(version.width / version.height).toFixed(2)}:1</p>}
            <p className="text-muted-foreground">{version.uploadedByName} · {new Date(version.createdAt).toLocaleDateString()}</p>
            {version.status === 'ROLLED_BACK' && <p className="text-muted-foreground">{t('rolledBack')}</p>}
            <SharedHover className="mt-1 flex flex-wrap gap-0.5">
              {(canEdit || canDownload) && <Button data-hover-item="" size="sm" variant="ghost" className="h-7 px-1.5 text-xs hover:bg-transparent" onClick={() => setAssetTarget(version)}>{t('assets')} ({version.assetCount})</Button>}
              {canEdit && index === 0 && versions.length > 1 && version.status !== 'ROLLED_BACK' && <Button data-hover-item="" size="sm" variant="ghost" className="h-7 px-1.5 text-xs hover:bg-transparent" onClick={() => void run(async () => {
                if (!await appConfirm(t('rollbackConfirm'))) return
                const data = await photoRequest<{ photoId: string }>(`/api/photos/${version.id}/rollback`, null, photoMutation('POST'))
                setActivePhotoId(data.photoId)
              })}>{t('rollback')}</Button>}
              {canDelete && <Button data-hover-item="" size="sm" variant="ghost" className="h-7 px-1.5 text-xs text-destructive hover:bg-transparent" onClick={() => deletePhotos([version.id], true)}>{t('deleteVersion')}</Button>}
            </SharedHover>
          </div>)}
        </div>
      </Portal>
      {viewerVisible && <Portal id="photo-inline-viewer">
        <PhotoReviewViewer key={`${activePhoto.name}-${compareKey}`} photo={activePhoto} versions={versions} token={library.contentToken} draft={draft}
          highlighted={highlight?.id === activePhoto.id ? highlight.shapes : []}
          onDraft={shapes => { setDrawings({ id: activePhoto.id, shapes }); setHighlight(null) }} onSelect={setActivePhotoId} onNavigate={onNavigate}
          canDraw={library.canComment && commentsVisible && activePhoto.status === 'READY' && (!library.restrictCommentsToLatestVersion || activePhoto.isLatestReadyVersion)}
          canCompare canDownload={canDownload} onAssets={canEdit || canDownload ? () => setAssetTarget(activePhoto) : undefined} startCompare={compareKey > 0} />
      </Portal>}
      {commentsVisible && <Portal id="photo-inline-comments">
        <PhotoComments canUseInternalComments={library.canUseInternalComments === true} key={activePhoto.id} projectId={projectId} photo={activePhoto} token={library.contentToken} byGroup canComment={library.canComment}
          latestRestricted={library.restrictCommentsToLatestVersion && !activePhoto.isLatestReadyVersion}
          canAttach={library.canAttach} canDownload={canDownload} internal draft={draft} onDraft={shapes => setDrawings({ id: activePhoto.id, shapes })}
          onFocus={(id, shapes) => { setActivePhotoId(id); setHighlight({ id, shapes }); onOpenViewer() }} onChange={() => void refresh()} />
      </Portal>}
    </>}
    <PhotoAssetsDialog photo={assetTarget} onClose={() => setAssetTarget(null)} projectId={projectId} token={library?.contentToken ?? ''}
      editable={canEdit} canDownload={canDownload} onChange={() => void refresh()} />
    <CreateShareDialog projectId={projectId} open={Boolean(share)} target={retainedShare?.target ?? null} preset={retainedShare?.preset ?? 'REVIEW'}
      onOpenChange={open => { if (!open) setShare(null) }} onCreated={onChange} />
  </div>
}
