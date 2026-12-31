'use client'

import { appAlert } from '@/components/AppDialogProvider'

import { memo, useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useTranslations } from 'next-intl'
import { Video } from '@prisma/client'
import { Button } from './ui/button'
import { ShareDownloadDenied } from '@/lib/share-error-codes'
import { DownloadPlanDialog, type DownloadSelection } from '@/components/projects/DownloadPlanDialog'
import { Download, LockKeyhole, Info, CheckCircle2, Keyboard, LoaderCircle, RotateCcw } from 'lucide-react'
import { formatTimestamp, formatFileSize, formatDate } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './ui/dialog'
import { VideoAssetDownloadModal } from './VideoAssetDownloadModal'
import { getAccessToken } from '@/lib/token-store'

interface ProjectInfoProps {
  selectedVideo: Video & { name?: string; approved?: boolean; downloadUrl?: string; cleanPreview720Path?: string | null; cleanPreview1080Path?: string | null; cleanPreview2160Path?: string | null }
  displayLabel: string
  isVideoApproved: boolean
  projectId: string
  projectTitle?: string
  projectDescription?: string
  clientName?: string
  isPasswordProtected?: boolean
  watermarkEnabled?: boolean
  defaultQuality: '720p' | '1080p'
  onApprove?: () => Promise<void>
  isAdmin?: boolean
  clientCanApprove?: boolean
  isGuest?: boolean
  onDownload?: () => void
  downloadRestricted?: boolean
  hideDownloadButton?: boolean
  allowAssetDownload?: boolean
  shareToken?: string | null
  onDownloadToken?: (videoId: string) => Promise<string | null>
  activeVideoName?: string
  authenticatedEmail?: string | null
  authenticatedName?: string | null
  className?: string
  usePreviewForApprovedPlayback?: boolean
  playbackQuality?: '720p' | '1080p'
  isSourceQuality?: boolean
  sourceQualityUnavailableReason?: string | null
  hideApprovalAction?: boolean
}

function ProjectInfo({
  selectedVideo,
  isVideoApproved,
  projectId,
  projectTitle,
  projectDescription,
  clientName,
  isPasswordProtected,
  watermarkEnabled = true,
  defaultQuality,
  onApprove,
  isAdmin = false,
  isGuest = false,
  downloadRestricted = false,
  hideDownloadButton = false,
  allowAssetDownload = true,
  shareToken = null,
  onDownloadToken,
  activeVideoName,
  authenticatedEmail = null,
  authenticatedName = null,
  className,
  usePreviewForApprovedPlayback = false,
  playbackQuality,
  isSourceQuality = false,
  sourceQualityUnavailableReason = null,
  hideApprovalAction = false,
}: ProjectInfoProps) {
  const [showInfoDialog, setShowInfoDialog] = useState(false)
  const [showApprovalConfirm, setShowApprovalConfirm] = useState(false)
  const [loading, setLoading] = useState(false)
  const [showDownloadModal, setShowDownloadModal] = useState(false)
  const [hasAssets, setHasAssets] = useState(false)
  const [showShortcutsDialog, setShowShortcutsDialog] = useState(false)
  const [toolbarTarget, setToolbarTarget] = useState<HTMLElement | null>(null)
  const canManageApproval = Boolean(onApprove && !isGuest && isAdmin)

  useEffect(() => {
    setToolbarTarget(document.getElementById('review-toolbar-download'))
  }, [])

  useEffect(() => {
    const openApproval = () => {
      if (canManageApproval) setShowApprovalConfirm(true)
    }
    window.addEventListener('openVideoApproval', openApproval)
    return () => window.removeEventListener('openVideoApproval', openApproval)
  }, [canManageApproval])

  useEffect(() => {
    const openInfo = () => setShowInfoDialog(true)
    window.addEventListener('openReviewInfo', openInfo)
    return () => window.removeEventListener('openReviewInfo', openInfo)
  }, [])

  const t = useTranslations('videos')
  const tc = useTranslations('common')

  const buildAuthHeaders = (shareTokenOverride?: string | null) => {
    const headers: Record<string, string> = {}
    const token = shareTokenOverride || (isAdmin ? getAccessToken() : null)
    if (token) {
      headers.Authorization = `Bearer ${token}`
    }
    return headers
  }

  const triggerDownload = (url: string) => {
    const link = document.createElement('a')
    link.href = url
    link.download = ''
    link.rel = 'noopener'
    link.style.display = 'none'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const [restriction, setRestriction] = useState<DownloadSelection | null>(null)
  const showRestriction = () => setRestriction({
    kind: 'video',
    name: selectedVideo.originalFileName || selectedVideo.name || activeVideoName || '',
    bytes: Number(selectedVideo.originalFileSize || 0),
  })

  const handleDownload = async () => {
    if (downloadRestricted) return showRestriction()
    let downloadUrl = (selectedVideo as any).downloadUrl as string | null | undefined
    if (!downloadUrl && onDownloadToken) {
      try {
        downloadUrl = await onDownloadToken(selectedVideo.id)
      } catch (error) {
        if (error instanceof ShareDownloadDenied) return showRestriction()
        appAlert(tc('errorTryAgain'))
        return
      }
    }
    if (!downloadUrl) {
      appAlert(t('downloadApprovedOnly'))
      return
    }

    if (allowAssetDownload && !isGuest && !isAdmin) {
      const authHeaders = buildAuthHeaders(shareToken)
      fetch(`/api/videos/${selectedVideo.id}/assets`, {
        headers: authHeaders,
      })
        .then(async (response) => {
          if (response.ok) {
            const data = await response.json()
            if (data.assets && data.assets.length > 0) {
              setHasAssets(true)
              setShowDownloadModal(true)
              return true
            }
          }
          return false
        })
        .catch(() => {
          return false
        })
        .then((hasAssets) => {
          if (!hasAssets) {
            triggerDownload(downloadUrl)
          }
        })
      return
    }

    triggerDownload(downloadUrl)
  }

  const handleApprovalAction = async () => {
    if (loading) return

    setLoading(true)

    const authHeaders = buildAuthHeaders(shareToken)
    const endpoint = isVideoApproved
      ? `/api/projects/${projectId}/unapprove-video`
      : `/api/projects/${projectId}/approve`

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          selectedVideoId: selectedVideo.id,
          ...(!isVideoApproved && {
            authorName: authenticatedName || undefined,
            authorEmail: authenticatedEmail || undefined,
          }),
        }),
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => null)
        throw new Error(
          errorData?.error || (isVideoApproved ? t('failedToUnapproveVideo') : t('failedToApproveVideo'))
        )
      }

      if (activeVideoName) {
        sessionStorage.setItem('approvedVideoName', activeVideoName)
      }

      window.location.reload()
    } catch (error) {
      let message: string
      if (error instanceof Error) {
        message = error.message
      } else if (isVideoApproved) {
        message = t('failedToUnapproveVideo')
      } else {
        message = t('failedToApproveVideo')
      }
      appAlert(message)
      setLoading(false)
      setShowApprovalConfirm(false)
    }
  }

  // Listen for shortcuts dialog open request from CommentSection
  useEffect(() => {
    const handleOpenShortcuts = () => {
      setShowShortcutsDialog(true)
    }

    window.addEventListener('openShortcutsDialog', handleOpenShortcuts)
    return () => {
      window.removeEventListener('openShortcutsDialog', handleOpenShortcuts)
    }
  }, [])

  let approvalActionLabel: string
  if (loading) {
    approvalActionLabel = isVideoApproved ? t('unapproving') : t('approving')
  } else {
    approvalActionLabel = isVideoApproved ? t('unapprove') : t('approve')
  }

  const downloadButton = !hideDownloadButton ? (
    <Button
      data-tutorial="download-btn"
      onClick={handleDownload}
      variant="default"
      size="sm"
      className="pointer-events-auto hidden h-[28px] shrink-0 gap-1.5 rounded-[8px] border border-transparent px-2.5 text-[13px] shadow-none xl:inline-flex [@media(any-pointer:coarse)]:min-h-[54px]"
      title={downloadRestricted ? '此链接仅供在线审阅' : t('downloadOriginal')}
      aria-haspopup={downloadRestricted ? 'dialog' : undefined}
    >
      <Download className="h-4 w-4" />
      <span className="hidden sm:inline">{tc('download')}</span>
      {downloadRestricted && <LockKeyhole aria-label="未开放" className="size-3.5" />}
    </Button>
  ) : null

  return (
    <>
      <DownloadPlanDialog audience="visitor" selection={restriction} onClose={() => setRestriction(null)} />
      {downloadButton && toolbarTarget ? createPortal(downloadButton, toolbarTarget) : null}
      <div className="pointer-events-none fixed right-[500px] top-2 z-40 hidden h-10 items-center bg-transparent text-card-foreground xl:flex 2xl:right-[568px]">
      {/* Shortcuts Dialog */}
      <Dialog open={showShortcutsDialog} onOpenChange={setShowShortcutsDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Keyboard className="w-5 h-5 text-primary" />
              {t('keyboardShortcuts')}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t('videoPlaybackControls')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between items-center py-2 border-b border-border">
              <span className="text-muted-foreground">{t('playPause')}</span>
              <kbd className="px-2 py-1 bg-muted text-muted-foreground rounded text-xs font-mono">Ctrl+Space</kbd>
            </div>
            <div className="flex justify-between items-center py-2 border-b border-border">
              <span className="text-muted-foreground">{t('decreaseSpeed')}</span>
              <kbd className="px-2 py-1 bg-muted text-muted-foreground rounded text-xs font-mono">Ctrl+,</kbd>
            </div>
            <div className="flex justify-between items-center py-2 border-b border-border">
              <span className="text-muted-foreground">{t('increaseSpeed')}</span>
              <kbd className="px-2 py-1 bg-muted text-muted-foreground rounded text-xs font-mono">Ctrl+.</kbd>
            </div>
            <div className="flex justify-between items-center py-2 border-b border-border">
              <span className="text-muted-foreground">{t('resetSpeed')}</span>
              <kbd className="px-2 py-1 bg-muted text-muted-foreground rounded text-xs font-mono">Ctrl+/</kbd>
            </div>
            <div className="flex justify-between items-center py-2 border-b border-border">
              <span className="text-muted-foreground">{t('previousFrame')}</span>
              <kbd className="px-2 py-1 bg-muted text-muted-foreground rounded text-xs font-mono">Ctrl+J</kbd>
            </div>
            <div className="flex justify-between items-center py-2">
              <span className="text-muted-foreground">{t('nextFrame')}</span>
              <kbd className="px-2 py-1 bg-muted text-muted-foreground rounded text-xs font-mono">Ctrl+L</kbd>
            </div>
            <p className="text-xs text-muted-foreground mt-4 pt-4 border-t border-border">
              {t('frameSteppingHint')}
            </p>
          </div>
        </DialogContent>
      </Dialog>

      {/* Header: Name + Action Buttons in single row */}
      <div className="flex items-center justify-end gap-3">
        {/* Left: Video Name */}
        <h3 className="sr-only">{(selectedVideo as any).name}</h3>

        {/* Right: Action Buttons */}
        <div className="pointer-events-auto flex shrink-0 gap-2 whitespace-nowrap">
          {/* Approval action for the currently selected video version */}
          {!hideApprovalAction && canManageApproval && (
            <Button
              data-tutorial="approve-btn"
              onClick={() => setShowApprovalConfirm(true)}
              variant={isVideoApproved ? 'outline' : 'success'}
              size="sm"
              className="shrink-0 whitespace-nowrap"
              title={isVideoApproved ? t('unapproveVideo') : t('approveVideoVersion')}
            >
              {isVideoApproved ? (
                <RotateCcw className="w-4 h-4 sm:mr-2" />
              ) : (
                <CheckCircle2 className="w-4 h-4 sm:mr-2" />
              )}
              <span className="hidden sm:inline">{isVideoApproved ? t('unapprove') : t('approve')}</span>
            </Button>
          )}

          {/* Info Dialog Button - Hide in guest mode */}
          {!isGuest && (
            <Dialog open={showInfoDialog} onOpenChange={setShowInfoDialog}>
              <DialogTrigger asChild>
                <Button data-tutorial="info-btn" variant="outline" size="sm" title={t('viewVideoInfo')} className="sr-only">
                  <Info className="w-4 h-4 sm:mr-2" />
                  <span className="hidden sm:inline">{t('info')}</span>
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle className="flex items-center gap-2">
                    <Info className="w-5 h-5 text-primary" />
                    {t('videoInformation')}
                  </DialogTitle>
                  <DialogDescription className="text-muted-foreground">
                    {t('videoInfoDescription')}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 text-xs sm:text-sm">
                  {/* Project Info Section */}
                  {(projectTitle || clientName || projectDescription) && (
                    <div className="space-y-2 pb-3 border-b border-border">
                      {projectTitle && (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-muted-foreground text-xs">{t('project')}</span>
                          <span className="font-medium">{projectTitle}</span>
                        </div>
                      )}
                      {clientName && (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-muted-foreground text-xs">{t('forLabel')}</span>
                          <span className="font-medium">{isPasswordProtected ? clientName : t('clientLabel')}</span>
                        </div>
                      )}
                      {projectDescription && (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-muted-foreground text-xs">{tc('description')}</span>
                          <span className="font-medium whitespace-pre-wrap">{projectDescription}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Original File Specs Section */}
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">{t('originalFileSpecs')}</p>
                    <div className="flex flex-col gap-1">
                      <span className="text-muted-foreground text-xs">{t('filename')}</span>
                      <span className="font-medium break-all">{selectedVideo.originalFileName}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{t('resolution')}</span>
                      <span className="font-medium">{selectedVideo.width}x{selectedVideo.height}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{t('codec')}</span>
                      <span className="font-medium">{selectedVideo.codec || 'N/A'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{t('duration')}</span>
                      <span className="font-medium">{formatTimestamp(selectedVideo.duration)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{t('fps')}</span>
                      <span className="font-medium">{selectedVideo.fps ? selectedVideo.fps.toFixed(2) : 'N/A'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{t('fileSize')}</span>
                      <span className="font-medium">{formatFileSize(Number(selectedVideo.originalFileSize))}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">{t('uploadDate')}</span>
                      <span className="font-medium">{formatDate(selectedVideo.createdAt)}</span>
                    </div>
                  </div>

                  {/* Playback Status */}
                  <div className="pt-3 border-t border-border">
                    <div className="flex flex-col sm:flex-row sm:justify-between gap-1">
                      <span className="text-muted-foreground">{t('playbackStatus')}</span>
                      <span className="font-medium break-words">
                        {(() => {
                          const videoAny = selectedVideo as any
                          const hasPreviewPaths = !!(videoAny.preview720Path || videoAny.preview1080Path)
                          const hasPreviewStreams = !!(videoAny.streamUrl720p || videoAny.streamUrl1080p)
                          const hasPreview = hasPreviewPaths || hasPreviewStreams
                          const hasHls = !!videoAny.hlsUrl720p
                          const qualityLabel = playbackQuality || defaultQuality
                          if (isSourceQuality) return t('sourceQuality')
                          if (isVideoApproved) {
                            return usePreviewForApprovedPlayback || hasHls
                              ? t('approvedPreview', { quality: qualityLabel })
                              : t('approvedOriginal')
                          }
                          if (hasHls) return t('previewQuality')
                          if (!hasPreview) {
                            return t('originalQuality')
                          }
                          return t('downscaledPreview', { quality: qualityLabel })
                        })()}
                      </span>
                    </div>
                    {sourceQualityUnavailableReason && (
                      <p className="mt-1 text-xs text-warning">{t('sourceQualityUnavailable')}</p>
                    )}
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          )}

          {/* Fallback for non-review pages: the review top bar portals this button into its toolbar slot. */}
          {downloadButton && !toolbarTarget ? downloadButton : null}
        </div>
      </div>

      {/* Approval Confirmation Modal */}
      <Dialog open={showApprovalConfirm} onOpenChange={setShowApprovalConfirm}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {isVideoApproved ? (
                <RotateCcw className="w-5 h-5 text-muted-foreground" />
              ) : (
                <CheckCircle2 className="w-5 h-5 text-success" />
              )}
              {isVideoApproved ? t('unapproveVideo') : t('approveVideo')}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {isVideoApproved ? t('confirmUnapproveVideo') : t('confirmApprovalDescription')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2 text-sm">
              <div className="flex gap-2">
                <span className="text-muted-foreground">{t('videoLabel')}:</span>
                <span className="font-medium">{(selectedVideo as any).name}</span>
              </div>
              <div className="flex gap-2">
                <span className="text-muted-foreground">{tc('version')}:</span>
                <span className="font-medium">{selectedVideo.versionLabel}</span>
              </div>
            </div>
            {!isVideoApproved && (
              <p className="text-xs text-muted-foreground">
                {t('approvalDownloadHint')}
              </p>
            )}
            <div data-dialog-actions="" className="flex flex-wrap justify-end gap-2 pt-2">
              <Button
                onClick={() => setShowApprovalConfirm(false)}
                variant="ghost"
                disabled={loading}
                size="default"
              >
                {tc('cancel')}
              </Button>
              <Button
                onClick={handleApprovalAction}
                disabled={loading}
                variant={isVideoApproved ? 'outline' : 'default'}
                size="default"
              >
                {loading && <LoaderCircle className="animate-spin" />}
                {approvalActionLabel}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>


      {/* Download Modal - Only for clients with assets */}
      {hasAssets && (
        <VideoAssetDownloadModal
          videoId={selectedVideo.id}
          videoName={(selectedVideo as any).name || ''}
          versionLabel={selectedVideo.versionLabel}
          isOpen={showDownloadModal}
          onClose={() => setShowDownloadModal(false)}
          shareToken={shareToken}
          isAdmin={isAdmin}
        />
      )}
    </div>
    </>
  )
}

// Project metadata and download actions do not depend on the playhead. Memoize
// the panel so throttled playback updates do not reconcile its dialogs/buttons.
export default memo(ProjectInfo)
