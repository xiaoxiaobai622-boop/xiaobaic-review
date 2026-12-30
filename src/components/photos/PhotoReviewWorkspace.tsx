'use client'

import { useCallback, useMemo, useState, type ComponentProps } from 'react'
import { Check, GitCompareArrows, Loader2, Share2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import ThumbnailReel from '@/components/ThumbnailReel'
import ReviewLayout from '@/components/review/ReviewLayout'
import ReviewInfoPanel from '@/components/review/ReviewInfoPanel'
import ReviewLoginActions from '@/components/ReviewLoginActions'
import CreateShareDialog from '@/components/CreateShareDialog'
import { VideoReviewStatusControl } from '@/components/VideoReviewStatusSelect'
import { getEffectiveVideoReviewStatus } from '@/lib/video-review-status'
import PhotoReviewViewer from '@/components/PhotoReviewViewer'
import PhotoComments from './PhotoComments'
import PhotoAssetsDialog from './PhotoAssetsDialog'
import { photoMutation, photoRequest } from '@/hooks/usePhotoLibrary'
import { currentPhoto, groupPhotos, photoContentUrl, type PhotoLibrary, type PhotoRecord } from '@/lib/photo-library-types'
import { getReviewCapabilities } from '@/lib/review-capabilities'
import type { Shape } from '@/types/annotations'

export type PhotoReviewWorkspaceProps = {
  mediaKind: 'photo'
  projectId: string
  projectTitle: string
  team?: { name?: string | null; avatarUrl?: string | null } | null
  login?: Pick<ComponentProps<typeof ReviewLoginActions>, 'onIdentityChange' | 'openSignal' | 'onOpenChange'>
  library: PhotoLibrary
  photoId: string
  onSelect: (id: string) => void
  onBack?: () => void
  onRefresh: () => void
  onRequireLogin?: () => void
  shareToken?: string | null
  editable?: boolean
  internal?: boolean
  defaultCompare?: boolean
}

export function usePhotoReviewState() {
  const [drawings, setDrawings] = useState<{ id: string; shapes: Shape[] } | null>(null)
  const [highlight, setHighlight] = useState<{ id: string; shapes: Shape[] } | null>(null)
  return { drawings, setDrawings, highlight, setHighlight }
}

export function PhotoApprovalButton({ photo, shareToken, onRefresh, onRequireLogin, compact = false }: {
  photo: PhotoRecord
  shareToken?: string | null
  onRefresh: () => void
  onRequireLogin?: () => void
  compact?: boolean
}) {
  const t = useTranslations('photoReview')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <div className="flex flex-wrap items-center gap-2">
    <Button size="sm" type="button" className={compact ? "h-[28px] shrink-0" : undefined} variant={photo.approved ? 'outline' : 'default'} disabled={busy || photo.status !== 'READY'} onClick={async () => {
      if (onRequireLogin) { onRequireLogin(); return }
      setBusy(true); setError('')
      try {
        await photoRequest(`/api/photos/${photo.id}`, shareToken, photoMutation('PATCH', { approved: !photo.approved }))
        onRefresh()
      } catch (error) { setError(error instanceof Error ? error.message : t('operationFailed')) }
      finally { setBusy(false) }
    }}>{busy ? <Loader2 className="mr-1 h-4 w-4 motion-safe:animate-spin" /> : <Check className="mr-1 h-4 w-4" />}{t(photo.approved ? 'revokeApproval' : 'approve')}</Button>
    {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
  </div>
}

export default function PhotoReviewWorkspace({ projectId, projectTitle, team, login, library, photoId, onSelect, onBack, onRefresh, onRequireLogin,
  shareToken, editable = false, internal = false, defaultCompare = false }: PhotoReviewWorkspaceProps) {
  const t = useTranslations('photoReview')
  const { drawings, setDrawings, highlight, setHighlight } = usePhotoReviewState()
  const [assets, setAssets] = useState<PhotoRecord | null>(null)
  const [sharePhoto, setSharePhoto] = useState<import('@/components/CreateShareDialog').ShareTarget | null>(null)
  const [sharing, setSharing] = useState(false)
  const [statusError, setStatusError] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [hideDiscussion, setHideDiscussion] = useState(false)
  const [compare, setCompare] = useState(defaultCompare)
  const groups = useMemo(() => groupPhotos(library.photos), [library.photos])
  const groupsByName = useMemo(() => Object.fromEntries(groups), [groups])
  const photos = useMemo(() => [...groups.values()].flatMap(versions => currentPhoto(versions) ?? []), [groups])
  const thumbnails = useMemo(() => new Map(photos.filter(photo => photo.hasThumbnail)
    .map(photo => [photo.name, photoContentUrl(library.contentToken, photo.id, 'thumb')])), [photos, library.contentToken])
  const active = library.photos.find(photo => photo.id === photoId)
  const versions = active ? groups.get(active.name) ?? [active] : []
  const onNavigate = useCallback((direction: number) => {
    if (!active || photos.length < 2) return
    const index = photos.findIndex(photo => photo.name === active.name)
    const next = photos[(index + direction + photos.length) % photos.length]
    if (next) onSelect(next.id)
  }, [active, onSelect, photos])

  if (!active) return <div className="grid min-h-48 place-content-center gap-3 text-center text-sm text-muted-foreground">
    {t('unavailable')}{onBack && <Button variant="outline" onClick={onBack}>{t('back')}</Button>}
  </div>
  const readyCount = versions.filter(photo => photo.status === 'READY').length
  const capabilities = getReviewCapabilities({
    viewer: internal ? { hasTeamAccess: true, teamRole: editable ? 'ADMIN' : 'MEMBER', isProjectCreator: editable } : null,
    project: { hideFeedback: !library.canComment, clientCanApprove: library.canApprove },
    link: internal ? null : {
      permissions: ['view', ...(library.canComment ? ['comment'] : []), ...(library.canDownload ? ['download'] : []), ...(library.canAttach ? ['attach'] : [])],
      visibleVersionCount: readyCount, isExternalViewer: true,
    },
  })
  const canApprove = library.canApprove && capabilities.canApprove
  const canDownload = library.canDownload && capabilities.canDownloadOriginal
  const canComment = library.canComment && capabilities.canComment
  const draft = drawings?.id === active.id ? drawings.shapes : []
  const setDraft = (shapes: Shape[]) => { setDrawings({ id: active.id, shapes }); setHighlight(null) }
  const restricted = library.restrictCommentsToLatestVersion && !active.isLatestReadyVersion

  function selectPhoto(id: string) {
    setHighlight(null)
    setCompare(false)
    onSelect(id)
  }

  return <>
    <ReviewLayout mediaKind="photo" stageRevision={active.id} drawerOpen={drawerOpen} composerHost showDiscussion={canComment && !hideDiscussion}
      header={<ThumbnailReel
        videosByName={groupsByName} thumbnailsByName={thumbnails} activeVideoName={active.name}
        onVideoSelect={name => {
          const photo = currentPhoto(groups.get(name) ?? [])
          if (photo) selectPhoto(photo.id)
        }}
        versionSelection={{
          id: active.id, label: t('version'), onChange: selectPhoto,
          options: versions.map(photo => ({
            id: photo.id, version: photo.version,
            versionLabel: photo.status === 'ROLLED_BACK' ? `${photo.versionLabel} · ${t('rolledBack')}` : photo.versionLabel,
          })),
        }}
        adjacentLabels={{ previous: t('previous'), next: t('next') }}
        showComparisonAction={false} onBackToGrid={onBack} showBackButton={Boolean(onBack)}
        teamName={team?.name ?? undefined} teamAvatarUrl={team?.avatarUrl}
        showSupport={internal} onExpandedChange={setDrawerOpen}
        showCommentToggle={canComment} isCommentPanelVisible={!hideDiscussion}
        onToggleCommentPanel={() => setHideDiscussion(value => !value)}
        trailingAction={<ReviewLoginActions compact {...login} />}
        beforeToolbarAction={<div className="flex items-center gap-2">
          {internal && active.status === 'READY' && <VideoReviewStatusControl value={getEffectiveVideoReviewStatus(active)} disabled={!editable} className="!h-[28px] !min-w-0 !px-2" onValueChange={reviewStatus => {
            setStatusError('')
            void photoRequest(`/api/photos/${active.id}`, shareToken, photoMutation('PATCH', { reviewStatus }))
              .then(onRefresh).catch(error => setStatusError(error instanceof Error ? error.message : t('operationFailed')))
          }} />}
          {capabilities.canCompareVersions && readyCount > 1 && <Button type="button" variant="outline" size="sm"
            className="h-[28px] shrink-0 gap-1.5 rounded-[8px] px-2 text-[13px] shadow-none sm:px-3"
            aria-label={t('compare')} aria-pressed={compare && !highlight} onClick={() => { setHighlight(null); setCompare(value => !value) }}>
            <GitCompareArrows className="h-4 w-4" aria-hidden="true" /><span className="hidden sm:inline">{t('compare')}</span>
          </Button>}
          {editable && capabilities.canShareLink && <Button type="button" size="sm" data-review-mint-outline
            className="h-[28px] shrink-0 gap-1.5 rounded-[8px] px-2.5 text-[13px] shadow-none" aria-label={t('shareReview')} onClick={() => {
              setSharePhoto({ scopeType: 'PHOTO', scopeId: active.id, name: active.name, versions: versions.filter(photo => photo.status === 'READY') })
              setSharing(true)
            }}><Share2 className="h-4 w-4" aria-hidden="true" /><span className="hidden sm:inline">{t('shareReview')}</span></Button>}
          {canApprove && <PhotoApprovalButton photo={active} shareToken={shareToken} onRefresh={onRefresh} onRequireLogin={onRequireLogin} compact />}
          {statusError && <span role="alert" className="text-xs text-destructive">{statusError}</span>}
        </div>}
      />}
      player={<div data-review-video-stage className="h-[max(16rem,42dvh)] min-w-0 overflow-hidden rounded-[8px] sm:h-auto sm:min-h-0 sm:flex-1 lg:mx-auto lg:w-full lg:max-w-[var(--review-stage-max-w,82%)]">
        <PhotoReviewViewer key={active.name} photo={active} versions={versions} token={library.contentToken} draft={draft}
          highlighted={highlight?.id === active.id ? highlight.shapes : []} onDraft={setDraft} onSelect={selectPhoto} onNavigate={onNavigate}
          canDraw={canComment && !hideDiscussion && !restricted && active.status === 'READY'} canCompare={capabilities.canCompareVersions}
          canDownload={canDownload} onAssets={editable || (canDownload && active.assetCount > 0) ? () => setAssets(active) : undefined}
          compareControl={{ open: compare, onChange: setCompare }} />
      </div>}
      discussion={canComment ? <PhotoComments canUseInternalComments={library.canUseInternalComments === true} key={active.id} projectId={projectId} photo={active} token={library.contentToken} shareToken={shareToken} byGroup
        canComment={canComment} canAttach={library.canAttach && capabilities.canAttachFiles} canDownload={canDownload} internal={internal}
        draft={draft} onDraft={setDraft} latestRestricted={restricted} onFocus={(id, shapes) => { setCompare(false); onSelect(id); setHighlight({ id, shapes }) }}
        onChange={onRefresh} onRequireLogin={onRequireLogin} reviewPanel={{
          showComposer: !hideDiscussion,
          info: <ReviewInfoPanel photo={active} projectTitle={projectTitle} isVideoApproved={active.approved} />,
        }} /> : undefined}
    />
    {editable && <CreateShareDialog projectId={projectId} open={sharing} preset="REVIEW" onOpenChange={setSharing} target={sharePhoto} />}
    <PhotoAssetsDialog photo={assets} onClose={() => setAssets(null)} projectId={projectId} token={library.contentToken}
      shareToken={shareToken} editable={editable} canDownload={canDownload} onChange={onRefresh} />
  </>
}
