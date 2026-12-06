'use client'

import { useCallback, useEffect, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronLeft, FileText, ImageOff, Images, Loader2 } from 'lucide-react'
import PhotoLightbox from '@/components/PhotoLightbox'
import type { GalleryPhoto } from '@/components/PhotoGrid'
import { useRetainedValue } from '@/hooks/usePresence'
import type { ShareCategory } from './ShareRail'

interface Album {
  id: string
  name: string
  photoCount: number
}

interface ShareReviewMediaDrawerProps {
  category: Exclude<ShareCategory, 'video'>
  projectId?: string
  shareToken?: string | null
  hasPhotos: boolean
  imageCount: number | null
  canDownload: boolean
}

/** 审片页左侧抽屉（270px）内的「图片 / 文档」面板，不退出当前视频播放器。 */
export default function ShareReviewMediaDrawer({
  category,
  projectId,
  shareToken,
  hasPhotos,
  imageCount,
  canDownload,
}: ShareReviewMediaDrawerProps) {
  const t = useTranslations('share')
  const tp = useTranslations('photos')

  const [albums, setAlbums] = useState<Album[]>([])
  const [albumsLoading, setAlbumsLoading] = useState(false)
  const [selectedAlbum, setSelectedAlbum] = useState<Album | null>(null)
  const [photos, setPhotos] = useState<GalleryPhoto[]>([])
  const [contentToken, setContentToken] = useState<string | null>(null)
  const [photosLoading, setPhotosLoading] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const lightboxPresence = useRetainedValue(lightboxIndex, 150)

  const buildPhotoUrl = useCallback(
    (photoId: string, variant: 'thumb' | 'full') =>
      `/api/content/photo/${contentToken}?photoId=${photoId}&variant=${variant}`,
    [contentToken],
  )

  useEffect(() => {
    if (category !== 'images' || !hasPhotos || !projectId || !shareToken) return
    let cancelled = false
    setAlbumsLoading(true)
    void (async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}/photo-albums`, {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${shareToken}` },
        })
        if (!res.ok) return
        const data = await res.json().catch(() => null)
        const list: Album[] = Array.isArray(data?.albums) ? data.albums : []
        if (!cancelled) {
          setAlbums(list)
          if (list.length === 1) {
            setSelectedAlbum(list[0])
          }
        }
      } finally {
        if (!cancelled) setAlbumsLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [category, hasPhotos, projectId, shareToken])

  useEffect(() => {
    if (category !== 'images' || !selectedAlbum || !projectId || !shareToken) {
      setPhotos([])
      setContentToken(null)
      return
    }
    let cancelled = false
    setPhotosLoading(true)
    void (async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}/photo-albums/${selectedAlbum.id}/photos`, {
          cache: 'no-store',
          headers: { Authorization: `Bearer ${shareToken}` },
        })
        if (!res.ok) return
        const data = await res.json().catch(() => null)
        if (!cancelled) {
          setPhotos(Array.isArray(data?.photos) ? data.photos : [])
          setContentToken(data?.contentToken || null)
        }
      } finally {
        if (!cancelled) setPhotosLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [category, projectId, selectedAlbum, shareToken])

  if (category === 'docs') {
    return (
      <div className="flex flex-col items-center px-4 py-10 text-center">
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
          {t('notAvailableYet')}
        </span>
        <FileText className="mt-4 h-9 w-9 text-muted-foreground" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium text-foreground">{t('docsUnavailableTitle')}</p>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{t('docsUnavailableBody')}</p>
      </div>
    )
  }

  if (!hasPhotos || imageCount === 0 || !projectId || !shareToken) {
    return (
      <div className="flex flex-col items-center px-4 py-10 text-center">
        <Images className="h-9 w-9 text-muted-foreground" aria-hidden="true" />
        <p className="mt-3 text-sm font-medium text-foreground">{t('imagesEmptyTitle')}</p>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{t('imagesEmptyBody')}</p>
      </div>
    )
  }

  return (
    <div className="p-1">
      {albumsLoading ? (
        <div className="flex items-center justify-center py-10 text-muted-foreground">
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        </div>
      ) : !selectedAlbum ? (
        <div className="space-y-1.5">
          {albums.length === 0 ? (
            <div className="flex flex-col items-center px-3 py-8 text-center">
              <Images className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
              <p className="mt-2 text-xs text-muted-foreground">{t('imagesEmptyTitle')}</p>
            </div>
          ) : (
            albums.map((album) => (
              <button
                key={album.id}
                type="button"
                onClick={() => setSelectedAlbum(album)}
                className="flex w-full items-center justify-between gap-2 rounded-md border border-border/60 bg-card px-2.5 py-2 text-left transition-colors hover:bg-accent"
              >
                <span className="min-w-0 truncate text-xs font-medium text-foreground">{album.name}</span>
                <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                  {album.photoCount}
                </span>
              </button>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {albums.length > 1 && (
            <button
              type="button"
              onClick={() => setSelectedAlbum(null)}
              className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ChevronLeft className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{selectedAlbum.name}</span>
            </button>
          )}
          {photosLoading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            </div>
          ) : photos.length === 0 ? (
            <div className="flex flex-col items-center px-3 py-8 text-center">
              <ImageOff className="h-7 w-7 text-muted-foreground" aria-hidden="true" />
              <p className="mt-2 text-xs text-muted-foreground">{tp('noPhotos')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {photos.map((photo, index) => (
                <button
                  key={photo.id}
                  type="button"
                  onClick={() => setLightboxIndex(index)}
                  className="group relative aspect-square overflow-hidden rounded-md bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={photo.fileName}
                >
                  {contentToken ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={buildPhotoUrl(photo.id, 'thumb')}
                      alt={photo.fileName}
                      className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                      loading="lazy"
                    />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-muted-foreground">
                      <ImageOff className="h-5 w-5" />
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {lightboxPresence.value !== null && contentToken && (
        <PhotoLightbox
          photos={photos}
          index={lightboxPresence.value}
          open={lightboxIndex !== null}
          buildPhotoUrl={buildPhotoUrl}
          onClose={() => setLightboxIndex(null)}
          onNavigate={setLightboxIndex}
          canDownload={canDownload}
        />
      )}
    </div>
  )
}
