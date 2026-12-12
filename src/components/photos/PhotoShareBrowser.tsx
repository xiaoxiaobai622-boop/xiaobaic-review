'use client'

import { useState, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import ReviewWorkspace from '@/components/review/ReviewWorkspace'
import type { PhotoReviewWorkspaceProps } from './PhotoReviewWorkspace'
import PhotoGallery from './PhotoGallery'
import { usePhotoLibrary } from '@/hooks/usePhotoLibrary'
import { currentPhoto } from '@/lib/photo-library-types'

export default function PhotoShareBrowser({ projectId, title, shareToken, initialPhotoId, viewMode, editable, internal,
  onRequireLogin, onSelectPhoto, onBackToOverview, galleryHeader, team, login }: {
  projectId: string
  title: string
  shareToken?: string | null
  initialPhotoId?: string | null
  viewMode?: 'grid' | 'list'
  editable?: boolean
  internal?: boolean
  onRequireLogin?: () => void
  onSelectPhoto?: (id: string) => void
  onBackToOverview?: () => void
  galleryHeader?: ReactNode
  team?: PhotoReviewWorkspaceProps['team']
  login?: PhotoReviewWorkspaceProps['login']
}) {
  const t = useTranslations('photoReview')
  const { library, refresh, error } = usePhotoLibrary(projectId, shareToken)
  const [selected, setSelected] = useState<string | null>(null)
  if (!library) return <>{galleryHeader}<p role={error ? 'alert' : 'status'} className="p-4 text-sm text-muted-foreground">{error || t('loading')}</p></>
  const direct = library.scope.scopeType === 'PHOTO' || library.scope.scopeType === 'PHOTO_VERSION'
  const selectedId = selected ?? initialPhotoId ?? (direct ? currentPhoto(library.photos)?.id ?? library.photos[0]?.id : null)
  const showReview = Boolean(selectedId) || direct
  const select = (id: string) => { setSelected(id); onSelectPhoto?.(id) }
  const back = () => { setSelected(null); onBackToOverview?.() }

  return <>
    {showReview && <ReviewWorkspace mediaKind="photo" projectId={projectId} projectTitle={title}
      library={library} photoId={selectedId ?? ''} team={team} login={login} onSelect={select} onBack={direct ? undefined : back}
      shareToken={shareToken} onRefresh={() => void refresh()} onRequireLogin={onRequireLogin} editable={editable} internal={internal} />}
    {!direct && <div hidden={showReview}>{!showReview && galleryHeader}<div className={galleryHeader ? "px-3 py-3 sm:px-6" : undefined}><PhotoGallery library={library} projectId={projectId} shareToken={shareToken} viewMode={viewMode} onOpen={select} /></div></div>}
  </>
}
