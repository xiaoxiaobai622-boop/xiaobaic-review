'use client'

import { FileText, Images } from 'lucide-react'
import { useTranslations } from 'next-intl'
import PhotoGallery from '@/components/photos/PhotoGallery'
import { usePhotoLibrary } from '@/hooks/usePhotoLibrary'
import type { ShareCategory } from './ShareRail'

interface ShareReviewMediaDrawerProps {
  category: Exclude<ShareCategory, 'video'>
  projectId?: string
  shareToken?: string | null
  hasPhotos: boolean
  imageCount: number | null
  onOpenPhoto: (photoId: string) => void
}

function DrawerPhotos({ projectId, shareToken, onOpenPhoto }: {
  projectId: string
  shareToken: string
  onOpenPhoto: (photoId: string) => void
}) {
  const t = useTranslations('photoReview')
  const { library, error } = usePhotoLibrary(projectId, shareToken)
  if (!library) return <p className="p-3 text-sm text-muted-foreground" role={error ? 'alert' : 'status'}>{error || t('loading')}</p>
  return <div className="p-2"><PhotoGallery library={library} projectId={projectId} shareToken={shareToken} onOpen={onOpenPhoto} viewMode="list" /></div>
}

export default function ShareReviewMediaDrawer({ category, projectId, shareToken, hasPhotos, imageCount, onOpenPhoto }: ShareReviewMediaDrawerProps) {
  const t = useTranslations('share')
  if (category === 'docs') {
    return <div className="flex flex-col items-center px-4 py-10 text-center">
      <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">{t('notAvailableYet')}</span>
      <FileText className="mt-4 h-9 w-9 text-muted-foreground" aria-hidden="true" />
      <p className="mt-3 text-sm font-medium text-foreground">{t('docsUnavailableTitle')}</p>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{t('docsUnavailableBody')}</p>
    </div>
  }
  if (hasPhotos && imageCount !== 0 && projectId && shareToken) {
    return <DrawerPhotos projectId={projectId} shareToken={shareToken} onOpenPhoto={onOpenPhoto} />
  }
  return <div className="flex flex-col items-center px-4 py-10 text-center">
    <Images className="h-9 w-9 text-muted-foreground" aria-hidden="true" />
    <p className="mt-3 text-sm font-medium text-foreground">{t('imagesEmptyTitle')}</p>
    <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{t('imagesEmptyBody')}</p>
  </div>
}
