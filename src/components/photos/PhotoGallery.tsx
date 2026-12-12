'use client'

import { useRef, useState } from 'react'
import { ChevronLeft, Download, Images, X } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { SharedHover } from '@/components/ui/SharedHover'
import { downloadPhotoZip } from '@/hooks/usePhotoLibrary'
import { currentPhoto, groupPhotos, photoContentUrl, type PhotoLibrary } from '@/lib/photo-library-types'
import ProjectFolderCard from '@/components/projects/ProjectFolderCard'
import { cn } from '@/lib/utils'

export default function PhotoGallery({ library, projectId, shareToken, onOpen, viewMode = 'grid' }: {
  library: PhotoLibrary
  projectId: string
  shareToken?: string | null
  onOpen: (id: string) => void
  viewMode?: 'grid' | 'list'
}) {
  const t = useTranslations('photoReview')
  const tu = useTranslations('videoUi')
  const [albumId, setAlbumId] = useState<string | null>(library.scope.scopeType === 'PHOTO_ALBUM' ? library.scope.scopeId : null)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const folderMenu = useRef<HTMLButtonElement>(null)
  const zipLabel = t(selected.length ? 'selectionZip' : albumId ? 'albumZip' : 'libraryZip')
  const activeAlbum = library.albums.find(album => album.id === albumId)
  const photos = [...groupPhotos(library.photos).values()].flatMap(versions => {
    const version = currentPhoto(versions)
    return version && version.albumId === albumId ? [version] : []
  })
  async function download() {
    setBusy(true); setError('')
    try {
      await downloadPhotoZip(projectId, selected.length
        ? { scope: 'selection', photoIds: selected }
        : albumId ? { scope: 'album', albumId } : { scope: 'project' }, shareToken)
    } catch (error) { setError(error instanceof Error ? error.message : t('operationFailed')) }
    finally { setBusy(false) }
  }
  return <div className="space-y-3">
    <header className="grid min-w-0 gap-2 border-b border-border pb-2 sm:flex sm:items-center sm:justify-between">
      <SharedHover className="flex min-w-0 items-center gap-1">
        {activeAlbum && library.scope.scopeType !== 'PHOTO_ALBUM' && <Button size="sm" variant="ghost" data-hover-item="" className="shrink-0 hover:bg-transparent" onClick={() => { setAlbumId(null); setSelected([]) }}><ChevronLeft className="mr-1 h-4 w-4" />{t('root')}</Button>}
        <h2 className="min-w-0 truncate text-sm font-semibold" title={activeAlbum?.name}>{activeAlbum?.name ?? t('library')}</h2>
      </SharedHover>
      {library.canDownload && <SharedHover className="flex min-h-9 min-w-0 items-center justify-between gap-1 sm:shrink-0 sm:justify-end" data-public-photo-selection="">
        <div className="flex min-w-0 items-center gap-1">
          {selected.length > 0 ? <>
            <Button type="button" variant="ghost" size="icon" data-hover-item="" className="h-9 w-9 shrink-0 hover:bg-transparent" aria-label={tu('clearSelection')} title={tu('clearSelection')} onClick={() => setSelected([])}><X size={16} aria-hidden="true" /></Button>
            <span className="text-xs tabular-nums sm:text-sm" role="status">{t('selected', { count: selected.length })}</span>
          </> : photos.length > 0 && <Button size="sm" variant="ghost" data-hover-item="" className="h-9 hover:bg-transparent" onClick={() => setSelected(photos.map(photo => photo.id))}>{t('selectAll')}</Button>}
        </div>
        <Button size="sm" variant="outline" data-hover-item="" className="h-9 shrink-0" disabled={busy || (!photos.length && (Boolean(albumId) || !library.albums.some(album => album.photoCount > 0)))} onClick={() => void download()}><Download className="mr-1 h-4 w-4" aria-hidden="true" />{zipLabel}</Button>
      </SharedHover>}
    </header>
    {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
    {!albumId && library.albums.length > 0 && <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,150px),1fr))] gap-3">
      {library.albums.map(album => <ProjectFolderCard key={album.id} folder={album} count={album.photoCount}
        coverUrls={album.coverPhotoIds.map(id => photoContentUrl(library.contentToken, id, 'thumb'))}
        hideMenu menuOpen={false} menuButtonRef={folderMenu} dropTarget={false}
        onOpen={() => { setAlbumId(album.id); setSelected([]) }} onMenuClick={() => { setAlbumId(album.id); setSelected([]) }}
        onDragEnter={() => {}} onDragOver={() => {}} onDragLeave={() => {}} onDrop={() => {}} />)}
    </div>}
    {photos.length > 0 && <div className={cn('grid gap-2', viewMode === 'grid' && 'grid-cols-[repeat(auto-fill,minmax(min(100%,164px),1fr))]')}>
      {photos.map(photo => <article key={photo.id} data-selected={selected.includes(photo.id) || undefined}
        className={cn('group relative min-w-0 overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-foreground/25',
          selected.includes(photo.id) && 'border-primary ring-1 ring-inset ring-primary')}>
        <button type="button" aria-label={photo.name} onClick={() => onOpen(photo.id)} className={cn('flex w-full text-left', viewMode === 'grid' ? 'flex-col' : 'items-center gap-3 pr-2')}>
          <div className={cn('relative grid place-content-center overflow-hidden bg-muted text-muted-foreground', viewMode === 'grid' ? 'aspect-[4/3] w-full' : 'h-14 w-20 shrink-0')}>
            {photo.hasThumbnail
              // eslint-disable-next-line @next/next/no-img-element -- authorized, pre-rendered thumbnail.
              ? <img src={photoContentUrl(library.contentToken, photo.id, 'thumb')} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-contain" />
              : <Images className="h-5 w-5" />}
            <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1.5 py-0.5 text-[11px] text-white">{photo.versionLabel}</span>
          </div>
          <span className="block max-w-full truncate px-2 py-2 text-sm font-medium">{photo.name}</span>
        </button>
        {library.canDownload && <input type="checkbox" className="absolute left-2 top-2 z-[1] h-5 w-5 cursor-pointer accent-primary" aria-label={t('selectPhoto', { name: photo.name })}
          checked={selected.includes(photo.id)} onChange={() => setSelected(values => values.includes(photo.id) ? values.filter(id => id !== photo.id) : [...values, photo.id])} />}
      </article>)}
    </div>}
    {!photos.length && (albumId || !library.albums.length) && <p className="py-8 text-center text-sm text-muted-foreground">{t('noPhotos')}</p>}
  </div>
}
