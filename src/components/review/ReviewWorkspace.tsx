'use client'

import type { ThumbnailSource } from '@/components/share/ReviewThumbnail'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, GitCompareArrows, Share2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import PhotoReviewWorkspace, { type PhotoReviewWorkspaceProps } from '@/components/photos/PhotoReviewWorkspace'
import ThumbnailReel from '@/components/ThumbnailReel'
import VideoPlayer from '@/components/VideoPlayer'
import CommentSection from '@/components/CommentSection'
import ReviewInfoPanel from '@/components/review/ReviewInfoPanel'
import ReviewLoginActions from '@/components/ReviewLoginActions'
import VideoReviewStatusSelect from '@/components/VideoReviewStatusSelect'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import type { ReviewCapabilities } from '@/lib/review-capabilities'
import type { PlanCapability } from '@/lib/team-entitlements'
import { EnterpriseUpgradeDialog } from '@/components/EnterpriseUpgradeDialog'
import ReviewLayout from '@/components/review/ReviewLayout'
import ShareReviewLeftSidebar from '@/components/share/ShareReviewLeftSidebar'
import { cn } from '@/lib/utils'
import { getLatestVideo } from '@/lib/video-comment-counts'

/**
 * 一套审片壳：两条入口只提供数据源与登录身份，控件可见性全部来自 capabilities。
 * 页面里不再出现 isAdmin={false} / allowComparison={false} / showVisibilitySelector={false}
 * 这类按路由写死的权限常量。
 */
export interface ReviewWorkspaceProps {
  project: {
    id: string
    title: string
    description?: string | null
    status: string
    hasSharePassword?: boolean
    watermarkEnabled?: boolean
    timestampDisplay?: string | null
    clientCanApprove?: boolean
    allowAssetDownload?: boolean
    settings?: { maxCommentAttachments?: number } | null
    team?: { id?: string | null; name?: string | null; avatarUrl?: string | null } | null
  }
  videos: any[]
  videosByName: Record<string, any[]>
  thumbnailsByName: ReadonlyMap<string, ThumbnailSource>
  activeVideoName: string
  comments: any[]
  capabilities: ReviewCapabilities
  source: 'admin' | 'share'
  shareToken?: string | null
  /** 分享入口的地址 slug（CommentSection 走分享接口时用），后台入口为 null。 */
  projectSlug?: string | null
  isGuest?: boolean
  defaultQuality?: '720p' | '1080p'
  planCapabilities?: {
    canPlay1080p?: boolean
    canPlaySourceQuality?: boolean
    canDownloadAssets?: boolean
    canUseInternalComments?: boolean
  }
  clientName?: string
  clientEmail?: string | null
  /** 后台入口当前登录账号；批注署名与乐观更新要用，分享入口为 null。 */
  adminUser?: any
  recipients?: Array<{ id: string; name: string | null; email: string | null }>
  allowClientAssetUpload?: boolean
  isPasswordProtected?: boolean
  identity?: {
    name?: string | null
    email?: string | null
    isReviewAuthenticated?: boolean
    onRequireLogin?: () => void
    onIdentityChange?: (identity: { name: string | null; email: string | null } | null) => void
    openSignal?: number
    onOpenChange?: (open: boolean) => void
  }
  actions: {
    onVideoSelect: (videoName: string) => void
    onBackToGrid?: () => void
    onVideoStateChange?: (state: any) => void
    onStreamAuthExpired?: import('@/lib/hls-lease').RenewStream
    onApprove?: () => void | Promise<void>
    onRefresh?: () => void | Promise<void>
    onShareLink?: (video?: any) => void | Promise<void>
    shareCopied?: boolean
    onDownloadToken?: (videoId: string) => Promise<string | null>
    onCommentFocus?: (commentId: string) => void
    onToggleComments?: () => void
  }
  hideComments?: boolean
  /** 审片页右上「更多」里出现「客服」；公开分享页保持 false。 */
  showSupportMenu?: boolean
  /** 当前入口是否允许出现批注栏（权限/反馈开关）；和用户手动收起区分，收起时保留输入状态。 */
  commentPanelAvailable?: boolean
  focusCommentId?: string | null
  restrictCommentsToLatestVersion?: boolean
  smtpConfigured?: boolean
  /** 后台页的下载入口仍在项目信息里，播放器这枚按钮保持隐藏。 */
  hidePlayerDownload?: boolean
  /** 公开分享页审片壳：顶栏通栏铺满，lg 起下方内容区向右让出左侧 56px 分类栏。 */
  railOffset?: boolean
  slots?: {
    leadingAction?: ReactNode
    /** 顶栏右侧身份前的补充信息（例如分享链接剩余次数）。 */
    toolbarMeta?: ReactNode
    /** 顶栏右侧的额外动作（例如客户教程帮助按钮）。 */
    toolbarExtra?: ReactNode
    /** 头像菜单里额外的管理项（例如推送本集）。 */
    menuExtra?: ReactNode
    emptyState?: ReactNode
  }
  initialSeekTime?: number | null
  initialVideoIndex?: number
  followLatestVersion?: boolean
  usePreviewForApprovedPlayback?: boolean
  timestampDisplayMode?: 'TIMECODE' | 'AUTO'
  /** 流令牌仍在首次水合期间，先保留双栏骨架占位而不是闪出「暂无视频」。 */
  videosLoading?: boolean
  /** 公开分享审片页由外层窄栏与顶栏共用左侧抽屉。 */
  drawerOpen?: boolean
  onDrawerOpenChange?: (open: boolean) => void
  onTitleTriggerClick?: () => void
  drawerContent?: ReactNode
  leftSidebar?: ReactNode
  desktopDockedDrawer?: boolean
}

export default function ReviewWorkspace(props: ReviewWorkspaceProps | PhotoReviewWorkspaceProps) {
  if ('mediaKind' in props && props.mediaKind === 'photo') return <PhotoReviewWorkspace {...props} />
  return <VideoReviewWorkspace {...props as ReviewWorkspaceProps} />
}

function latestByName(videos: any[], name: string) {
  const group = videos.filter((video) => video.name === name)
  return getLatestVideo(group) as any ?? group[0] ?? null
}

function hasPlaybackUrl(video: any): boolean {
  return Boolean(
    video?.hlsUrl720p || video?.streamUrl720p || video?.streamUrl1080p
  )
}

function VideoReviewWorkspace(props: ReviewWorkspaceProps) {
  const {
    project, videos, videosByName, thumbnailsByName, activeVideoName, comments,
    capabilities, source, shareToken = null, projectSlug = null, isGuest = false, defaultQuality = '720p',
    planCapabilities,
    clientName = '', clientEmail = null, adminUser = null, recipients = [], allowClientAssetUpload = false,
    isPasswordProtected = false, identity, actions, hideComments = false, commentPanelAvailable = true, slots,
    initialSeekTime, initialVideoIndex, followLatestVersion = true, focusCommentId = null, restrictCommentsToLatestVersion = false, smtpConfigured = false, hidePlayerDownload = false,
    railOffset = false,
    usePreviewForApprovedPlayback = false, timestampDisplayMode,
    showSupportMenu = false,
    videosLoading = false,
    drawerOpen,
    onDrawerOpenChange,
    onTitleTriggerClick,
    drawerContent,
    leftSidebar,
    desktopDockedDrawer = true,
  } = props
  const tu = useTranslations('videoUi')
  const tv = useTranslations('videos')
  const t = useTranslations('share')

  // A catalog refresh can add a same-name version above the one being watched.
  // Pin the version the viewer actually selected/started and keep its already
  // minted URLs while the parent re-tokenizes the new catalog entry. Without
  // this, automaticVideoIndex=0 would silently switch versions (pause + 0).
  const [knownVideos, setKnownVideos] = useState<Map<string, any>>(() => new Map())
  const [pinnedVideoId, setPinnedVideoId] = useState<string | null>(null)
  const [videoMenuOpen, setVideoMenuOpen] = useState(false)
  const [upgradeFeature, setUpgradeFeature] = useState<PlanCapability | null>(null)
  const resolvedMenuOpen = drawerOpen !== undefined ? drawerOpen : videoMenuOpen
  const handleCloseDrawer = () => {
    if (onDrawerOpenChange) {
      onDrawerOpenChange(false)
    } else {
      setVideoMenuOpen(false)
    }
  }
  const resolvedLeftSidebar = leftSidebar !== undefined
    ? leftSidebar
    : (
        <ShareReviewLeftSidebar
          open={resolvedMenuOpen}
          category="video"
          videosByName={videosByName}
          thumbnailsByName={thumbnailsByName}
          activeVideoName={activeVideoName}
          comments={comments}
          hasPhotos={false}
          imageCount={0}
          onVideoSelect={actions.onVideoSelect}
          onOpenPhoto={() => {}}
          onClose={handleCloseDrawer}
        />
      )
  const stableVideos = useMemo(() => {
    return videos.map((video: any) => {
      if (video.previewRequestFinished || hasPlaybackUrl(video)) return video
      const previous = knownVideos.get(video.id)
      if (!previous) return video
      return {
        ...video,
        hlsUrl720p: previous.hlsUrl720p || '',
        streamUrl720p: previous.streamUrl720p || '',
        streamUrl1080p: previous.streamUrl1080p || '',
      }
    })
  }, [videos, knownVideos])
  useEffect(() => {
    setKnownVideos((current) => {
      const next = new Map(current)
      const ids = new Set(videos.map((video: any) => video.id))
      let changed = false
      for (const id of next.keys()) {
        if (!ids.has(id)) {
          next.delete(id)
          changed = true
        }
      }
      for (const video of videos) {
        if (!hasPlaybackUrl(video)) {
          if (video.previewRequestFinished && next.delete(video.id)) changed = true
          continue
        }
        const previous = next.get(video.id)
        if (
          !previous ||
          previous.hlsUrl720p !== video.hlsUrl720p ||
          previous.streamUrl720p !== video.streamUrl720p ||
          previous.streamUrl1080p !== video.streamUrl1080p
        ) {
          next.set(video.id, video)
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [videos])
  const pinnedVideo = pinnedVideoId
    ? stableVideos.find((video: any) => video.id === pinnedVideoId) ?? null
    : null
  const pinnedIndex = pinnedVideo
    ? stableVideos.findIndex((video: any) => video.id === pinnedVideo.id)
    : -1
  const playerVideoIndex = pinnedIndex >= 0 ? pinnedIndex : (initialVideoIndex ?? 0)
  const onVideoStateChangeAction = actions.onVideoStateChange
  const handleVideoStateChange = useCallback((state: any) => {
    const id = state?.selectedVideo?.id
    if (id) setPinnedVideoId((current) => current === id ? current : id)
    onVideoStateChangeAction?.(state)
  }, [onVideoStateChangeAction])

  const playableNames = useMemo(() => Array.from(new Set(videos.map((video) => video.name))), [videos])
  const activeIndex = playableNames.indexOf(activeVideoName)
  const previousVideoName = activeIndex > 0 ? playableNames[activeIndex - 1] : null
  const nextVideoName = activeIndex >= 0 && activeIndex < playableNames.length - 1 ? playableNames[activeIndex + 1] : null
  const fallbackRawVideo = activeVideoName && videosByName[activeVideoName]?.length
    ? videosByName[activeVideoName][0]
    : undefined
  const selectedVideo = pinnedVideo ?? latestByName(videos, activeVideoName) ?? fallbackRawVideo
  const showCommentPanel = commentPanelAvailable && !hideComments
  const canCompare = capabilities.canCompareVersions && videos.length > 1
  const menuExtra = slots?.menuExtra ? (
    <>
      {slots.menuExtra}
      <div className="my-1 border-t border-border" />
    </>
  ) : undefined

  const canPlay1080p = planCapabilities?.canPlay1080p ?? true
  const canPlaySourceQuality = planCapabilities?.canPlaySourceQuality ?? true
  const canUseInternalComments = planCapabilities?.canUseInternalComments ?? true
  // A shared URL always uses client-facing copy, even if a studio account is signed in.
  const isExternalVisitor = source === 'share'

  return <>
    <EnterpriseUpgradeDialog
      open={Boolean(upgradeFeature)}
      onOpenChange={(open) => { if (!open) setUpgradeFeature(null) }}
      feature={upgradeFeature ?? 'enterprise_upgrade'}
      teamId={isExternalVisitor ? null : (project.team?.id ?? null)}
      teamName={isExternalVisitor ? null : (project.team?.name ?? null)}
      isExternalVisitor={isExternalVisitor}
    />
    <ReviewLayout
    mediaKind="video"
    stageRevision={videos.length}
    railOffset={railOffset}
    drawerOpen={resolvedMenuOpen}
    leftSidebar={resolvedLeftSidebar}
    composerHost
    showDiscussion={showCommentPanel}
    header={
      <ThumbnailReel
        showSupport={showSupportMenu}
        videosByName={videosByName}
        thumbnailsByName={thumbnailsByName}
        activeVideoName={activeVideoName}
        onVideoSelect={actions.onVideoSelect}
        onBackToGrid={actions.onBackToGrid}
        showBackButton={Boolean(actions.onBackToGrid)}
        showComparisonAction={false}
        teamName={project.team?.name || ''}
        teamAvatarUrl={project.team?.avatarUrl || null}
        expanded={drawerOpen}
        onExpandedChange={onDrawerOpenChange ?? setVideoMenuOpen}
        onTitleClick={onTitleTriggerClick}
        drawerContent={drawerContent}
        desktopDockedDrawer={desktopDockedDrawer}
        showCommentToggle={commentPanelAvailable && Boolean(actions.onToggleComments)}
        isCommentPanelVisible={showCommentPanel}
        onToggleCommentPanel={actions.onToggleComments}
        comments={comments}
        leadingAction={slots?.leadingAction}
        beforeToolbarAction={
          <div className="flex items-center gap-2">
            {capabilities.canManageApproval && (
              <VideoReviewStatusSelect
                projectId={project.id}
                video={selectedVideo}
                onUpdated={actions.onRefresh}
              />
            )}
            <TooltipProvider delayDuration={150}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-disabled={!canCompare}
                    aria-label={tv('compare')}
                    tabIndex={canCompare ? 0 : -1}
                    onClick={(event) => {
                      if (!canCompare) {
                        event.preventDefault()
                        return
                      }
                      window.dispatchEvent(new CustomEvent('openReviewComparison'))
                    }}
                    className={cn(
                      'h-[28px] shrink-0 gap-1.5 rounded-[8px] px-2 text-[13px] shadow-none sm:px-3',
                      !canCompare && 'cursor-not-allowed border-border/60 text-muted-foreground opacity-60 hover:bg-transparent hover:text-muted-foreground'
                    )}
                  >
                    <GitCompareArrows className="h-4 w-4" />
                    <span className="hidden sm:inline">{tv('compare')}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {canCompare ? tv('compare') : tv('noComparableVersions')}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
            <div id="review-toolbar-download" className="flex shrink-0 items-center empty:hidden" />
            {capabilities.canShareLink && actions.onShareLink && (
              <Button data-review-mint-outline type="button" variant="default" size="sm" className="h-[28px] shrink-0 gap-1.5 rounded-[8px] border border-transparent px-2.5 text-[13px] shadow-none" onClick={() => void actions.onShareLink?.(selectedVideo)}>
                {actions.shareCopied ? <Check className="h-4 w-4" /> : <Share2 className="h-4 w-4" />}
                <span className="hidden sm:inline">{actions.shareCopied ? tu('copied') : tu('share')}</span>
              </Button>
            )}
          </div>
        }
        trailingAction={
          <>
            {(slots?.toolbarExtra || slots?.toolbarMeta) && (
              <div className="flex items-center gap-2 empty:hidden">
                {slots?.toolbarExtra}
                {slots?.toolbarMeta}
              </div>
            )}
            <ReviewLoginActions
              compact
              hideTrigger
              menuExtra={menuExtra}
              onIdentityChange={identity?.onIdentityChange}
              openSignal={identity?.openSignal}
              onOpenChange={identity?.onOpenChange}
            />
          </>
        }
      />
    }
    empty={videos.length === 0 && !videosLoading ? (slots?.emptyState ?? (
     <div className="flex-1 flex items-center justify-center p-4">
       <Card className="bg-card">
         <CardContent className="py-12 text-center">
           <p className="text-muted-foreground">{t('noVideosReady')}</p>
         </CardContent>
       </Card>
     </div>
          )) : undefined}
    player={videos.length === 0 ? (
         <div className="flex min-h-0 flex-col lg:h-full" role="status" aria-live="polite" aria-busy="true">
           <span className="sr-only">{tv('loadingVideo')}</span>
           <div className="relative w-full lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
             <div
               data-review-video-stage
               data-review-player-surface
               className="relative aspect-video w-full overflow-visible bg-[hsl(var(--review-player-bg))]"
             >
               <div className="skeleton h-full w-full" />
               <div className="relative z-player-controls">
                 <div
                   className="review-video-controls pointer-events-none absolute left-0 right-0 top-full z-30 min-h-0 bg-[hsl(var(--review-controls-bg))]"
                   style={{ borderRadius: '0 0 8px 8px' }}
                 >
                   <div data-testid="video-timeline" className="relative h-8">
                     <div className="h-[6px] w-full bg-[#34363f]" />
                     <div data-testid="annotation-lane" className="absolute inset-x-0 bottom-0 h-[26px] bg-[hsl(var(--review-controls-bg))]" />
                   </div>
                   <div className="flex h-9 items-center justify-between px-3">
                     <div className="flex items-center gap-2">
                       <div className="skeleton h-4 w-20 rounded" />
                       <div className="skeleton h-3.5 w-16 rounded" />
                     </div>
                     <div className="skeleton h-4 w-20 rounded" />
                   </div>
                 </div>
               </div>
             </div>
           </div>
         </div>
       ) : (
         <VideoPlayer
           videos={stableVideos}
           projectId={project.id}
           projectStatus={project.status as any}
           defaultQuality={defaultQuality}
           canPlay1080p={canPlay1080p}
           canPlaySourceQuality={canPlaySourceQuality}
           onRestrictedQuality={(feature) => setUpgradeFeature(feature)}
           projectTitle={project.title}
           projectDescription={isGuest ? undefined : project.description ?? undefined}
           clientName={clientName}
           isPasswordProtected={isPasswordProtected}
           watermarkEnabled={project.watermarkEnabled}
           activeVideoName={activeVideoName}
           initialSeekTime={initialSeekTime}
           initialVideoIndex={playerVideoIndex}
           followLatestVersion={false}
           isAdmin={capabilities.canSeeInternalComments}
           isGuest={isGuest}
           allowAssetDownload={Boolean(project.allowAssetDownload)}
           clientCanApprove={project.clientCanApprove}
           shareToken={shareToken}
           onStreamAuthExpired={actions.onStreamAuthExpired}
           hideDownloadButton={hidePlayerDownload || (!isExternalVisitor && !capabilities.canDownloadOriginal)}
           downloadRestricted={isExternalVisitor && !capabilities.canDownloadOriginal}
           onDownloadToken={actions.onDownloadToken}
           onApprove={capabilities.canApprove ? actions.onApprove : undefined}
           authenticatedEmail={identity?.email ?? null}
           authenticatedName={identity?.name ?? null}
           onVideoStateChange={handleVideoStateChange}
           hideApprovalAction={capabilities.canManageApproval || !capabilities.canApprove}
           allowComparison={capabilities.canCompareVersions}
           onPreviousVideo={previousVideoName ? () => actions.onVideoSelect(previousVideoName) : undefined}
           onNextVideo={nextVideoName ? () => actions.onVideoSelect(nextVideoName) : undefined}
           hasPreviousVideo={Boolean(previousVideoName)}
           hasNextVideo={Boolean(nextVideoName)}
           comments={showCommentPanel ? comments : []}
           timestampDisplayMode={timestampDisplayMode}
           onCommentFocus={actions.onCommentFocus}
           usePreviewForApprovedPlayback={usePreviewForApprovedPlayback}
           fillContainer={true}
           playerSurfaceClassName="bg-[hsl(var(--review-player-bg))]"
           playerSurfaceColor="hsl(var(--review-player-bg))"
           controlsSurfaceClassName="review-video-controls bg-[hsl(var(--review-controls-bg))]"
           projectInfoClassName="mt-2 lg:order-3 xl:mt-0"
         />
       )}
    discussion={commentPanelAvailable ? (
      <CommentSection
        projectId={project.id}
        projectSlug={projectSlug}
        comments={comments}
        focusCommentId={focusCommentId}
        clientName={clientName}
        clientEmail={clientEmail ?? undefined}
        isApproved={project.status === 'APPROVED'}
        restrictToLatestVersion={restrictCommentsToLatestVersion}
        videos={videos}
        isAdminView={source === 'admin'}
        adminUser={adminUser}
        smtpConfigured={smtpConfigured}
        isPasswordProtected={isPasswordProtected}
        recipients={recipients}
        shareToken={shareToken}
        showShortcutsButton={true}
        sendInsideComposer={true}
        timestampDisplayMode={timestampDisplayMode}
        mobileCollapsible={true}
        initialMobileCollapsed={true}
        authenticatedEmail={identity?.email ?? null}
        authenticatedName={identity?.name ?? null}
        allowClientAssetUpload={allowClientAssetUpload}
        maxCommentAttachments={project.settings?.maxCommentAttachments ?? 10}
        onToggleVisibility={actions.onToggleComments}
        showToggleButton={false}
        showVisibilitySelector={capabilities.canSetCommentVisibility}
        visibilitySelectorDisabled={!capabilities.canSetCommentVisibility}
        canUseInternalComments={canUseInternalComments}
        onInternalCommentRestricted={() => setUpgradeFeature('internal_comments')}
        showComposer={showCommentPanel}
        infoContent={(
          <ReviewInfoPanel
            video={selectedVideo}
            projectTitle={project.title}
            projectDescription={project.description}
            clientName={clientName}
            isPasswordProtected={isPasswordProtected}
            isVideoApproved={Boolean((selectedVideo as any)?.approved)}
            defaultQuality={defaultQuality}
            usePreviewForApprovedPlayback={usePreviewForApprovedPlayback}
          />
        )}
        isReviewAuthenticated={identity?.isReviewAuthenticated}
        onRequireLogin={identity?.onRequireLogin}
      />
    ) : undefined}
  />
  </>
}
