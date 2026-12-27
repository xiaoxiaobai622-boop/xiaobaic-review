'use client'

import { useEffect, useRef, useState, useCallback, type ReactNode } from 'react'
import { useTranslations } from 'next-intl'
import { useSearchParams, usePathname, useRouter } from 'next/navigation'
import ThumbnailGrid from '@/components/ThumbnailGrid'
import ReviewBetaBanner from '@/components/ReviewBetaBanner'
import { OTPInput } from '@/components/OTPInput'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { Button } from '@/components/ui/button'
import { Lock, Check, Mail, KeyRound, FileText, Images, Film } from 'lucide-react'
import BrandLogo from '@/components/BrandLogo'
import { InitialsAvatar } from '@/components/InitialsAvatar'
import { loadShareToken, saveShareToken, shareFetch, subscribeShareToken, renewShareToken, notifyShareSessionExpired, readShareTokenRaw } from '@/lib/share-token-store'
import { appAlert } from '@/components/AppDialogProvider'
import ThemeToggle from '@/components/ThemeToggle'
import LanguageToggle from '@/components/LanguageToggle'
import PrivacyBanner, { PRIVACY_STORAGE_KEY } from '@/components/PrivacyBanner'
import ReverseShareUploadPanel from '@/components/ReverseShareUploadPanel'
import ShareExpiryNote from '@/components/ShareExpiryNote'
import ReviewWorkspace from '@/components/review/ReviewWorkspace'
import { ReviewWorkspaceSkeleton } from '@/components/review/ReviewWorkspaceSkeleton'
import ShareShell from '@/components/share/ShareShell'
import ShareReviewLeftSidebar from '@/components/share/ShareReviewLeftSidebar'
import ShareReviewMediaDrawer from '@/components/share/ShareReviewMediaDrawer'
import { parseShareCategory, type ShareCategory } from '@/components/share/ShareRail'
import { getReviewCapabilities, type ReviewCapabilities } from '@/lib/review-capabilities'
import { apiFetch, attemptRefresh } from '@/lib/api-client'
import { getAccessToken, getRefreshToken } from '@/lib/token-store'
import PhotoShareBrowser from '@/components/photos/PhotoShareBrowser'
import ShareViewToggle, { loadShareViewMode, type ShareViewMode } from '@/components/ShareViewToggle'
import ReviewLoginActions from '@/components/ReviewLoginActions'
import ReviewMoreMenu from '@/components/ReviewMoreMenu'
import { SharedHover } from '@/components/ui/SharedHover'
import { useStorageProvider } from '@/components/StorageConfigProvider'
import { InitialPending } from '@/components/InitialPending'

interface SharePageClientProps {
  token: string
}

interface ProjectRefreshOptions {
  onlyIfVideoCatalogChanged?: boolean
  skipComments?: boolean
}

const THUMBNAIL_TOKEN_CACHE_PREFIX = 'share-thumb-token:'
const THUMBNAIL_URL_CACHE_PREFIX = 'share-thumb-url:'
const VIDEO_SEEK_CACHE_PREFIX = 'share-video-seek:'
const COMMENT_REFRESH_INTERVAL_MS = 30_000
// A minted stream token is only alive server-side for the client session
// timeout, and that clock keeps sliding solely while the URL is being fetched.
// Treat a cached one as stale before it can lapse into a 403 on the player.
const STREAM_TOKEN_MAX_AGE_MS = 10 * 60_000
// The share bearer itself hard-expires 45 minutes after it was claimed, while a
// review tab stays open far longer than that. The server answers a mint made
// against a dead one with 401 and a SecurityEvent row; retiring it locally
// skips that doomed round trip instead of paying for the refusal.
const SHARE_BEARER_MIN_LIFE_MS = 15_000

// Only `exp` is read here, and only to decide whether the request can possibly
// be honoured — the client never has the secret, so this is not verification.
function bearerExpiresAt(jwt: string): number | null {
  try {
    const payload = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    return typeof payload?.exp === 'number' ? payload.exp * 1000 : null
  } catch {
    return null
  }
}

function getVideoCatalogSignature(projectData: any): string {
  const videos = Array.isArray(projectData?.videos) ? projectData.videos : []
  return videos
    .map((video: any) => [
      video.id,
      video.version,
      video.status,
      video.approved ? 1 : 0,
      video.thumbnailPath || '',
    ].join(':'))
    .sort()
    .join('|')
}

function getVideoIdentitySignature(videos: any): string {
  return (Array.isArray(videos) ? videos : [])
    .map((video: any) => `${video.id}:${video.version}`)
    .join('|')
}

/** Keep folder deep links scoped across the initial load and every refresh. */
function scopeProjectToFolder(projectData: any, folderId: string | null): any {
  if (!folderId || !projectData?.videosByName) return projectData

  const videosByName = Object.entries(projectData.videosByName).reduce<Record<string, any[]>>(
    (scoped: Record<string, any[]>, [name, videos]) => {
      const folderVideos = (Array.isArray(videos) ? videos : [])
        .filter((video: any) => video.folderId === folderId)
      if (folderVideos.length > 0) scoped[name] = folderVideos
      return scoped
    }, {})

  return {
    ...projectData,
    videosByName,
    videos: Object.values(videosByName).flat(),
  }
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let nextIndex = 0

  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await mapper(items[index])
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return results
}

function getThumbnailTokenCacheKey(token: string, videoId: string): string {
  return `${THUMBNAIL_TOKEN_CACHE_PREFIX}${token}:${videoId}`
}

function readCachedThumbnailToken(token: string, videoId: string): string | null {
  try {
    return sessionStorage.getItem(getThumbnailTokenCacheKey(token, videoId))
  } catch {
    return null
  }
}

function writeCachedThumbnailToken(token: string, videoId: string, value: string): void {
  try {
    sessionStorage.setItem(getThumbnailTokenCacheKey(token, videoId), value)
  } catch {
    // Session storage can be unavailable in private browsing; ignore.
  }
}

function getThumbnailUrlCacheKey(token: string, videoId: string): string {
  return `${THUMBNAIL_URL_CACHE_PREFIX}${token}:${videoId}`
}

function readCachedThumbnailUrl(token: string, videoId: string): string | null {
  try {
    return sessionStorage.getItem(getThumbnailUrlCacheKey(token, videoId))
  } catch {
    return null
  }
}

function writeCachedThumbnailUrl(token: string, videoId: string, value: string): void {
  try {
    sessionStorage.setItem(getThumbnailUrlCacheKey(token, videoId), value)
  } catch {
    // Session storage can be unavailable in private browsing; ignore.
  }
}

function getVideoSeekCacheKey(token: string, videoId: string): string {
  return `${VIDEO_SEEK_CACHE_PREFIX}${token}:${videoId}`
}

function readVideoSeekCache(token: string, videoId: string): number {
  try {
    const value = Number.parseFloat(sessionStorage.getItem(getVideoSeekCacheKey(token, videoId)) || '0')
    return Number.isFinite(value) ? Math.max(0, value) : 0
  } catch {
    return 0
  }
}

function writeVideoSeekCache(token: string, videoId: string, time: number): void {
  try {
    if (time > 3) {
      // Preserve sub-second playback position so returning to the grid does
      // not move the reviewer away from the exact annotated frame.
      sessionStorage.setItem(getVideoSeekCacheKey(token, videoId), Math.max(0, time).toFixed(6))
    }
  } catch {
    // Session storage can be unavailable in private browsing; ignore.
  }
}

export default function SharePageClient({ token }: SharePageClientProps) {
  const t = useTranslations('share')
  const tc = useTranslations('common')
  const searchParams = useSearchParams()
  const collectionMode = searchParams?.get('mode') === 'collect'
  const pathname = usePathname()
  const router = useRouter()
  const storageProvider = useStorageProvider()
  const supportsHls = storageProvider === 's3'

  const activeTab = parseShareCategory(searchParams?.get('tab'))
  const urlTimestamp = searchParams?.get('t') ? parseFloat(searchParams.get('t')!) : null
  // 图片/文档分类不进入播放器；URL 里残留的 video 参数不参与视图判断。
  const urlVideoName = activeTab === 'video' ? (searchParams?.get('video') || null) : null
  const urlFolderId = searchParams?.get('folder') || null
  const urlVersion = searchParams?.get('version') ? parseInt(searchParams.get('version')!, 10) : null
  const urlFocusCommentId = searchParams?.get('comment') || null

  const [focusCommentId, setFocusCommentId] = useState<string | null>(urlFocusCommentId)
  const [isPasswordProtected, setIsPasswordProtected] = useState<boolean | null>(null)
  // 410/403/404 以前直接 return，导致页面永远停在加载态。
  const [accessFailure, setAccessFailure] = useState<'expired' | 'denied' | 'missing' | 'server' | null>(null)
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [isGuest, setIsGuest] = useState(false)
  const [authMode, setAuthMode] = useState<string>('PASSWORD')
  const [guestMode, setGuestMode] = useState(false)
  const [password, setPassword] = useState('')
  const [email, setEmail] = useState('')
  const [authenticatedEmail, setAuthenticatedEmail] = useState<string | null>(null) // Track OTP-authenticated email
  const [authenticatedName, setAuthenticatedName] = useState<string | null>(null) // Track OTP-authenticated name
  const [otp, setOtp] = useState('')
  const [otpSent, setOtpSent] = useState(false)
  const [loading, setLoading] = useState(false)
  const [sendingOtp, setSendingOtp] = useState(false)
  const [error, setError] = useState('')
  const [project, setProject] = useState<any>(null)
  const [comments, setComments] = useState<any[]>([])
  const [defaultQuality, setDefaultQuality] = useState<'720p' | '1080p' | '2160p'>('720p')
  const [activeVideoName, setActiveVideoName] = useState<string>('')
  const [activeVideos, setActiveVideos] = useState<any[]>([])
  const [activeVideosRaw, setActiveVideosRaw] = useState<any[]>([])
  const [tokensLoading, setTokensLoading] = useState(false)
  const [initialSeekTime, setInitialSeekTime] = useState<number | null>(null)
  const [initialVideoIndex, setInitialVideoIndex] = useState<number>(0)
  const [shareToken, setShareToken] = useState<string | null>(null)
  const [linkCopied, setLinkCopied] = useState(false)
  const refetchForIdentityRef = useRef<() => void>(() => {})
  const [hideComments, setHideComments] = useState(false)
  const [viewState, setViewState] = useState<'grid' | 'player'>(() => (urlVideoName ? 'player' : 'grid'))
  const [thumbnailsByName, setThumbnailsByName] = useState<Map<string, string>>(new Map())
  const [thumbnailsLoading, setThumbnailsLoading] = useState(true)
  const [viewMode, setViewMode] = useState<ShareViewMode>('grid')
  const [imageCount, setImageCount] = useState<number | null>(null)
  const [reviewPhotoId, setReviewPhotoId] = useState<string | null>(null)
  const [reviewDrawerCategory, setReviewDrawerCategory] = useState<ShareCategory | null>(null)
  const [reviewAuthenticated, setReviewAuthenticated] = useState(false)
  // Account-login contact for uploads. Kept apart from authenticatedEmail, which
  // the OTP recipient lookup and comment notifications already own.
  const [accountEmail, setAccountEmail] = useState<string | null>(null)
  const [authenticatedAvatarUrl, setAuthenticatedAvatarUrl] = useState<string | null>(null)
  const [loginOpenSignal, setLoginOpenSignal] = useState(0)

  const sharePermissions = Array.isArray(project?.sharePermissions)
    ? project.sharePermissions as string[]
    : ['view', 'comment', 'download']
  const canComment = sharePermissions.includes('comment')
  const canDownload = sharePermissions.includes('download') && !isGuest
  // The original video is the one download the share API hands to an anonymous
  // visitor — `video-token?quality=original` decides on the link's own
  // permissions. Photos and attached assets stay login-only, matching the routes.
  const canDownloadOriginal = sharePermissions.includes('download')

  // Guest responses intentionally omit project.id. Comments still carry the
  // same server-validated project id, which keeps the composer usable without
  // broadening the guest project metadata response.
  const commentProjectId = project?.id || comments.find((comment: any) => typeof comment?.projectId === 'string')?.projectId || ''

  const handleWechatIdentity = useCallback((identity: { name: string | null; email: string | null; avatarUrl?: string | null } | null) => {
    setReviewAuthenticated(Boolean(identity))
    if (identity?.name) setAuthenticatedName(identity.name)
    setAccountEmail(identity?.email ?? null)
    setAuthenticatedAvatarUrl(identity ? (identity.avatarUrl ?? null) : null)
  }, [])

  useEffect(() => {
    const handleReviewAuthChange = (event: Event) => {
      const detail = (event as CustomEvent<{ authenticated?: boolean; name?: string | null; email?: string | null; avatarUrl?: string | null }>).detail
      setReviewAuthenticated(detail?.authenticated === true)
      if (detail?.authenticated && detail.name) setAuthenticatedName(detail.name)
      setAccountEmail(detail?.authenticated ? detail.email ?? null : null)
      setAuthenticatedAvatarUrl(detail?.authenticated ? detail.avatarUrl ?? null : null)
      // 登录态确定后重取项目：分享接口要靠账号 Bearer 才能算出 viewer 能力。
      if (detail?.authenticated) refetchForIdentityRef.current()
    }
    window.addEventListener('review-auth-changed', handleReviewAuthChange)
    return () => window.removeEventListener('review-auth-changed', handleReviewAuthChange)
  }, [])

  const requireReviewLogin = useCallback(() => {
    setLoginOpenSignal((value) => value + 1)
  }, [])

  // Consume the one-shot login request so remounting the player does not reopen it.
  const handleLoginOpenChange = useCallback((open: boolean) => {
    if (open) setLoginOpenSignal(0)
  }, [])

  useEffect(() => {
    refetchForIdentityRef.current = () => {
      void fetchProjectData()
    }
  })

  // 登录态落定后重取一次项目：分享接口需要账号 Bearer 才能返回 viewer 能力。
  useEffect(() => {
    if (!reviewAuthenticated) return
    void fetchProjectData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewAuthenticated])


  useEffect(() => {
    const requestedView = searchParams?.get('view')
    setViewMode(requestedView === 'list' || requestedView === 'grid' ? requestedView : loadShareViewMode())
  }, [searchParams])

  const handleViewModeChange = useCallback((mode: ShareViewMode) => {
    setViewMode(mode)
    const params = new URLSearchParams(searchParams?.toString() || '')
    params.set('view', mode)
    router.replace(`${pathname}?${params.toString()}`, { scroll: false })
  }, [pathname, router, searchParams])

  const handleCategoryChange = useCallback((category: ShareCategory) => {
    if (viewState === 'player') {
      // 审片页点击左侧分类栏：像顶栏标题一样打开/切换侧边抽屉，不退出播放器。
      setReviewDrawerCategory((current) => (current === category ? null : category))
      return
    }
    const params = new URLSearchParams(searchParams?.toString() || '')
    params.set('tab', category)
    if (category !== 'video') {
      // 离开审片页时清掉播放器参数；分享 token 在路径里，不受影响。
      params.delete('video')
      params.delete('version')
      params.delete('t')
      params.delete('comment')
      setViewState('grid')
    }
    router.replace(`${pathname}?${params.toString()}`, { scroll: false })
  }, [pathname, router, searchParams, viewState])

  const storageKey = token || ''
  const tokenCacheRef = useRef<Map<string, { video: any; mintedAt: number }>>(new Map())
  const inFlightTokenRequestsRef = useRef<Map<string, { promise: Promise<string>; signal?: AbortSignal }>>(new Map())
  const commentsRequestRef = useRef<Promise<void> | null>(null)
  const playbackTimesRef = useRef<Map<string, number>>(new Map())
  const activeVideoIdRef = useRef<string | null>(null)
  const projectVideoCatalogRef = useRef('')
  const activeVideosRawRef = useRef<any[]>([])
  const shareTokenRef = useRef<string | null>(shareToken)

  useEffect(() => {
    shareTokenRef.current = shareToken
  }, [shareToken])

  useEffect(() => {
    activeVideosRawRef.current = activeVideosRaw
  }, [activeVideosRaw])

  /** Read GDPR analytics consent from localStorage */
  const getConsentHeader = useCallback((): Record<string, string> => {
    try {
      const stored = localStorage.getItem(PRIVACY_STORAGE_KEY)
      if (stored === 'true') return { 'X-Analytics-Consent': 'true' }
      if (stored === 'declined') return { 'X-Analytics-Consent': 'false' }
    } catch { /* ignore */ }
    return {}
  }, [])

  useEffect(() => {
    if (!storageKey) return
    const stored = loadShareToken(storageKey)
    if (stored) {
      setShareToken(stored)
    }
  }, [storageKey])

  // A renewal happens below React (comment composer, uploads, media tokens).
  // Mirror the replacement into this page's state so later effects mint with
  // the same bearer instead of the dead one.
  useEffect(() => {
    if (!storageKey) return
    return subscribeShareToken(storageKey, (next) => {
      if (next !== shareTokenRef.current) setShareToken(next)
    })
  }, [storageKey])

  useEffect(() => {
    const handleSessionExpired = (event: Event) => {
      const slug = (event as CustomEvent<{ slug?: string }>).detail?.slug
      if (slug && slug !== token) return
      void appAlert(t('sessionExpiredRefresh'))
    }
    window.addEventListener('share-session-expired', handleSessionExpired as EventListener)
    return () => window.removeEventListener('share-session-expired', handleSessionExpired as EventListener)
  }, [t, token])

  useEffect(() => {
    const handleVideoPosition = (event: Event) => {
      const detail = (event as CustomEvent).detail || {}
      if (typeof detail.time === 'number' && detail.videoId) {
        playbackTimesRef.current.set(detail.videoId, detail.time)
        activeVideoIdRef.current = detail.videoId
      }
    }
    window.addEventListener('videoPositionChanged', handleVideoPosition)
    return () => window.removeEventListener('videoPositionChanged', handleVideoPosition)
  }, [])

  // Server extracts recipientId from token - client never decodes token
  useEffect(() => {
    if (!project?.authenticatedRecipientId || !project?.recipients?.length) return
    const recipient = project.recipients.find((r: any) => r.id === project.authenticatedRecipientId)
    if (recipient?.email) {
      if (!authenticatedEmail) setAuthenticatedEmail(recipient.email)
      if (!authenticatedName && recipient.name) setAuthenticatedName(recipient.name)
    }
  }, [project?.authenticatedRecipientId, project?.recipients, authenticatedEmail, authenticatedName])

  useEffect(() => {
    if (!authenticatedEmail || authenticatedName || !project?.recipients?.length) return
    const recipient = project.recipients.find(
      (r: any) => r.email?.toLowerCase() === authenticatedEmail.toLowerCase()
    )
    if (recipient?.name) setAuthenticatedName(recipient.name)
  }, [authenticatedEmail, authenticatedName, project?.recipients])

  const fetchComments = useCallback(async () => {
    if (!token || !shareToken || !canComment) return

    if (commentsRequestRef.current) return commentsRequestRef.current

    const request = (async () => {
      try {
        const accountToken = getAccessToken()
        const response = await shareFetch(token, `/api/share/${token}/comments`, {
          cache: 'no-store',
          headers: {
            ...(shareToken ? { 'X-Share-Token': `Bearer ${shareToken}` } : {}),
            ...(accountToken ? { Authorization: `Bearer ${accountToken}` } : {}),
          },
        })
        if (response.ok) {
          const commentsData = await response.json()
          if (Array.isArray(commentsData)) setComments(commentsData)
        }
      } catch {
        // Keep showing the last known comments when a refresh fails.
      }
    })()

    commentsRequestRef.current = request
    try {
      await request
    } finally {
      if (commentsRequestRef.current === request) commentsRequestRef.current = null
    }
  }, [canComment, token, shareToken])

  useEffect(() => {
    const belongsToProject = (event: CustomEvent) => {      const eventProjectId = event.detail?.projectId
      return !eventProjectId || !project?.id || eventProjectId === project.id
    }

    const handleCommentPosted = (e: CustomEvent) => {
      if (!belongsToProject(e)) return
      if (Array.isArray(e.detail?.comments)) {
        setComments(e.detail.comments)
      } else {
        void fetchComments()
      }
    }

    const handleCommentDeleted = (e: CustomEvent) => {
      if (belongsToProject(e)) void fetchComments()
    }

    window.addEventListener('commentPosted', handleCommentPosted as EventListener)
    window.addEventListener('commentDeleted', handleCommentDeleted as EventListener)

    return () => {
      window.removeEventListener('commentPosted', handleCommentPosted as EventListener)
      window.removeEventListener('commentDeleted', handleCommentDeleted as EventListener)
    }
  }, [fetchComments, project?.id])

  // Keep comments and timeline markers current when multiple reviewers are
  // working in separate browsers. Hidden tabs stay idle, and focus/visibility
  // changes trigger one deduplicated refresh when the reviewer returns.
  useEffect(() => {
    if (!shareToken || !project || project.hideFeedback || !canComment) return

    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void fetchComments()
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshIfVisible()
    }
    const interval = window.setInterval(refreshIfVisible, COMMENT_REFRESH_INTERVAL_MS)

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('focus', refreshIfVisible)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('focus', refreshIfVisible)
    }
  }, [canComment, fetchComments, project, shareToken])

  const fetchProjectData = useCallback(async (
    tokenOverride?: string | null,
    options: ProjectRefreshOptions = {},
  ) => {
    try {
      const authToken = tokenOverride || shareToken
      // 有登录刷新令牌时先换出 access token，再取项目：分享接口要靠账号 Bearer
      // 才能按“同一个人”算能力，否则第一次请求会以访客身份算完且不再更新。
      if (!getAccessToken()) await attemptRefresh().catch(() => false)
      const accountToken = getAccessToken()
      const projectResponse = await shareFetch(token, `/api/share/${token}`, {
        cache: 'no-store',
        // The catalog poll is the only caller that refreshes in place; the server
        // must not charge it against the link's view budget.
        headers: {
          // 访客令牌走自己的头；Authorization 留给账号 Bearer，服务端才能按
          // 「同一个人」算能力（分享权限仍由 X-Share-Token 那枚令牌限定）。
          ...(authToken ? { 'X-Share-Token': `Bearer ${authToken}` } : {}),
          ...(accountToken ? { Authorization: `Bearer ${accountToken}` } : {}),
          ...(options.onlyIfVideoCatalogChanged ? { 'x-share-refresh': 'catalog' } : {}),
          ...getConsentHeader(),
        },
      })

      // Recover from stale/expired stored share token. A response for a
      // superseded token must not clear the replacement that already won.
      if (projectResponse.status === 401 && authToken) {
        const storedToken = readShareTokenRaw(storageKey)
        if (storedToken && storedToken !== authToken) {
          setShareToken(storedToken)
          return
        }
        saveShareToken(storageKey, null)
        setShareToken(null)
        return
      }

      if (projectResponse.ok) {
        const projectData = scopeProjectToFolder(await projectResponse.json(), urlFolderId)
        const nextCatalogSignature = getVideoCatalogSignature(projectData)

        // 目录没变也不能丢这轮新签发的访客令牌：过期后服务端会在轮询里重新签一枚，
        // 先落盘再早退，否则批注/上传会一直拿着过期令牌报 403。
        if (projectData.shareToken) {
          setShareToken(projectData.shareToken)
          saveShareToken(storageKey, projectData.shareToken)
        } else if (tokenOverride) {
          setShareToken(tokenOverride)
          saveShareToken(storageKey, tokenOverride)
        }

        if (options.onlyIfVideoCatalogChanged && projectVideoCatalogRef.current === nextCatalogSignature) {
          return
        }

        projectVideoCatalogRef.current = nextCatalogSignature
        setProject(projectData)

        // Tokens are scoped by share token + video id. Retain them across
        // project metadata refreshes (approval/status changes) so an open
        // player does not lose its source and remount while polling.

        const nextActiveVideos = activeVideoName
          ? projectData.videosByName?.[activeVideoName]
          : null
        if (Array.isArray(nextActiveVideos)) {
          const currentRawSignature = getVideoIdentitySignature(activeVideosRawRef.current)
          const nextRawSignature = getVideoIdentitySignature(nextActiveVideos)

          if (currentRawSignature !== nextRawSignature) {
            setActiveVideosRaw(nextActiveVideos)
          } else {
            // Merge fresh review metadata without replacing token URLs. This
            // keeps the current media element alive after an approval action.
            const nextById = new Map(nextActiveVideos.map((video: any) => [video.id, video]))
            setActiveVideos((currentVideos) => currentVideos.map((currentVideo: any) => {
              const nextVideo = nextById.get(currentVideo.id)
              if (!nextVideo) return currentVideo
              return {
                ...currentVideo,
                ...nextVideo,
                streamUrl720p: currentVideo.streamUrl720p || nextVideo.streamUrl720p || '',
                streamUrl1080p: currentVideo.streamUrl1080p || nextVideo.streamUrl1080p || '',
                streamUrl2160p: currentVideo.streamUrl2160p || nextVideo.streamUrl2160p || '',
                hlsUrl720p: supportsHls ? (currentVideo.hlsUrl720p || nextVideo.hlsUrl720p || '') : '',
              }
            }))
          }
        }

        if (!options.skipComments && !projectData.hideFeedback && (!Array.isArray(projectData.sharePermissions) || projectData.sharePermissions.includes('comment'))) {
          fetchComments()
        }
      }
    } catch {
    }
  }, [activeVideoName, fetchComments, getConsentHeader, shareToken, storageKey, supportsHls, token, urlFolderId])

  // 首屏的项目数据是在账号令牌恢复前取的，服务端只能按访客算能力。浏览器里有账号
  // 令牌时补一次带 Authorization 的重取，评论/下载等能力才会按当前账号计算；
  // 匿名访客不发这轮请求，免得无谓的 401。
  const accountRefetchedRef = useRef(false)
  useEffect(() => {
    if (accountRefetchedRef.current || !isAuthenticated || !shareToken) return
    if (!getRefreshToken() && !getAccessToken()) return
    accountRefetchedRef.current = true
    void fetchProjectData()
  }, [isAuthenticated, shareToken, fetchProjectData])

  // 图片分类的数量来自相册接口；只更新 badge，不改变栏宽/内容列宽。
  const projectReady = Boolean(project)
  const photoProjectId = project?.id as string | undefined
  const projectHasPhotos = Boolean(project?.hasPhotos)
  useEffect(() => {
    let cancelled = false
    if (!projectReady) {
      setImageCount(null)
      return
    }
    if (!projectHasPhotos || !photoProjectId || !shareToken) {
      setImageCount(0)
      return
    }
    void (async () => {
      try {
        const response = await shareFetch(token, `/api/projects/${photoProjectId}/photos`, { cache: 'no-store' })
        if (!response.ok) throw new Error(String(response.status))
        const data = await response.json().catch(() => null)
        const total = Number(data?.groupCount) || 0
        if (!cancelled) setImageCount(total)
      } catch {
        if (!cancelled) setImageCount(null)
      }
    })()
    return () => { cancelled = true }
  }, [projectReady, projectHasPhotos, photoProjectId, shareToken, token])

  useEffect(() => {
    let isMounted = true

    async function loadProject() {
      try {
        const response = await shareFetch(token, `/api/share/${token}`, {
          cache: 'no-store',
          headers: { ...(shareToken ? { Authorization: `Bearer ${shareToken}` } : {}), ...getConsentHeader() }
        })

        if (!isMounted) return

        if (response.status === 401) {
          const storedToken = readShareTokenRaw(storageKey)
          if (storedToken && storedToken !== shareToken) {
            setShareToken(storedToken)
            return
          }
          saveShareToken(storageKey, null)

          if (shareToken) {
            setShareToken(null)
            return
          }

          const data = await response.json()

          if (data.authMode === 'NONE' && data.guestMode) {
            try {
              const guestResponse = await fetch(`/api/share/${token}/guest`, {
                method: 'POST',
                cache: 'no-store',
                headers: { 'Content-Type': 'application/json', ...getConsentHeader() },
              })
              if (guestResponse.ok) {
                const guestData = await guestResponse.json()
                if (guestData.shareToken) {
                  // Setting the token re-runs this effect (shareToken is in deps).
                  // Don't recurse here — the closure's shareToken is stale (null)
                  // and a recursive call would re-trigger the same 401 → guest path.
                  setShareToken(guestData.shareToken)
                  saveShareToken(storageKey, guestData.shareToken)
                  setIsGuest(true)
                  setIsAuthenticated(true)
                  return
                }
              }
            } catch {
              // fall through
            }
          }

          setIsPasswordProtected(true)
          setIsAuthenticated(false)
          setAuthMode(data.authMode || 'PASSWORD')
          setGuestMode(data.guestMode || false)
          return
        }

        if (response.status === 410) {
          setAccessFailure('expired')
          return
        }

        if (response.status === 403 || response.status === 404) {
          setAccessFailure(response.status === 403 ? 'denied' : 'missing')
          return
        }

        if (response.ok) {
          const projectData = scopeProjectToFolder(await response.json(), urlFolderId)
          if (projectData.shareToken) {
            setShareToken(projectData.shareToken)
            saveShareToken(storageKey, projectData.shareToken)
          }
          if (isMounted) {
            projectVideoCatalogRef.current = getVideoCatalogSignature(projectData)
            setProject(projectData)
            setIsPasswordProtected(!!projectData.recipients && projectData.recipients.length > 0)
            setIsAuthenticated(true)
            setIsGuest(projectData.isGuest || false)

            if (projectData.settings) {
              setDefaultQuality(projectData.previewResolution || projectData.settings.defaultPreviewResolution || '720p')
            }

            if (!projectData.hideFeedback && (!Array.isArray(projectData.sharePermissions) || projectData.sharePermissions.includes('comment'))) {
              fetchComments()
            }
          }
        } else if (isMounted) {
          setAccessFailure('server')
          setIsPasswordProtected(false)
        }
      } catch {
        if (isMounted) {
          setAccessFailure('server')
          setIsPasswordProtected(false)
        }
      }
    }

    loadProject()

    return () => {
      isMounted = false
    }
  }, [token, shareToken, storageKey, fetchComments, getConsentHeader, urlFolderId])

  // Keep an already-open share page current when a new version becomes READY.
  // The response is applied only when the video catalog actually changes, so
  // ordinary polling does not interrupt playback or remint media tokens.
  useEffect(() => {
    if (!isAuthenticated || !shareToken) return

    const refreshVisibleProject = () => {
      if (document.visibilityState !== 'visible') return
      void fetchProjectData(undefined, {
        onlyIfVideoCatalogChanged: true,
        skipComments: true,
      })
    }

    const interval = window.setInterval(refreshVisibleProject, 15_000)
    document.addEventListener('visibilitychange', refreshVisibleProject)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refreshVisibleProject)
    }
  }, [fetchProjectData, isAuthenticated, shareToken])

  useEffect(() => {
    if (project?.videosByName) {
      const videoNames = Object.keys(project.videosByName)
      if (videoNames.length === 0) return

      if (!activeVideoName) {
        let videoNameToUse: string | null = null

        if (urlVideoName && project.videosByName[urlVideoName]) {
          videoNameToUse = urlVideoName
        }
        else {
          const savedVideoName = sessionStorage.getItem('approvedVideoName')
          if (savedVideoName) {
            sessionStorage.removeItem('approvedVideoName')
            if (project.videosByName[savedVideoName]) {
              videoNameToUse = savedVideoName
            }
          }
        }

        if (!videoNameToUse) {
          videoNameToUse = videoNames[0]
        }

        setActiveVideoName(videoNameToUse)

        const videos = project.videosByName[videoNameToUse]
        setActiveVideosRaw(videos)

        // If URL specifies a version, calculate the index
        if (urlVersion !== null && videos) {
          const targetIndex = videos.findIndex((v: any) => v.version === urlVersion)
          setInitialVideoIndex(targetIndex >= 0 ? targetIndex : 0)
        }

        if (urlTimestamp !== null) {
          setInitialSeekTime(urlTimestamp)
        } else {
          const firstVideoId = videos?.[0]?.id
          const savedSeek = firstVideoId ? readVideoSeekCache(token, firstVideoId) : 0
          if (savedSeek > 0) {
            setInitialSeekTime(savedSeek)
          }
        }
      } else {
        const videos = project.videosByName[activeVideoName]
        if (videos) {
          // Polling already merges metadata into the tokenized list. Only
          // replace the raw catalog when the actual version membership/order
          // changes; otherwise token hydration would restart on every refresh.
          const currentRawSignature = getVideoIdentitySignature(activeVideosRawRef.current)
          const nextRawSignature = getVideoIdentitySignature(videos)
          if (currentRawSignature !== nextRawSignature) {
            setActiveVideosRaw(videos)
          }
          if (urlVersion !== null) {
            const targetIndex = videos.findIndex((v: any) => v.version === urlVersion)
            setInitialVideoIndex(targetIndex >= 0 ? targetIndex : 0)
          } else {
            setInitialVideoIndex(0)
          }
        }
      }
    }
  }, [project?.videosByName, activeVideoName, urlVideoName, urlVersion, urlTimestamp, token])

  // De-dupes concurrent identical token requests (the thumbnail grid and active-video effects overlap).
  const fetchVideoToken = useCallback(async (
    videoId: string,
    quality: string,
    signal?: AbortSignal,
    force = false,
  ): Promise<string> => {
    // Read the token at call time: it is rotated whenever the project refreshes,
    // and a mint holding the previous one is rejected long before its TTL ends.
    let authToken = shareTokenRef.current
    if (!authToken) return ''

    const expiresAt = bearerExpiresAt(authToken)
    if (expiresAt !== null && expiresAt - Date.now() < SHARE_BEARER_MIN_LIFE_MS) {
      const next = await renewShareToken(storageKey, authToken)
      if (!next) {
        if (shareTokenRef.current === authToken) {
          saveShareToken(storageKey, null)
          setShareToken(null)
        }
        notifyShareSessionExpired(storageKey)
        return ''
      }
      authToken = next
    }

    const requestKey = `${authToken}:${videoId}:${quality}:${force ? 'force' : 'cache'}`
    const inFlight = inFlightTokenRequestsRef.current.get(requestKey)
    if (inFlight && !inFlight.signal?.aborted) return inFlight.promise
    if (inFlight) inFlightTokenRequestsRef.current.delete(requestKey)

    const requestPromise = (async () => {
      const forceParam = force ? '&force=1' : ''
      const response = await shareFetch(token, `/api/share/${token}/video-token?videoId=${videoId}&quality=${quality}${forceParam}`, {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${authToken}` },
        signal,
      })
      if (response.status === 401) {
        // Only an unverifiable bearer gets this answer. Drop the stored token so
        // the share auth effect claims a fresh one, which re-runs every mint.
        // A reply for a superseded token must not clear the replacement it
        // already displaced.
        if (shareTokenRef.current === authToken) {
          saveShareToken(storageKey, null)
          setShareToken(null)
        }
        return ''
      }
      if (!response.ok) return ''
      const data = await response.json()
      return data.token || ''
    })().finally(() => {
      if (inFlightTokenRequestsRef.current.get(requestKey)?.promise === requestPromise) {
        inFlightTokenRequestsRef.current.delete(requestKey)
      }
    })

    inFlightTokenRequestsRef.current.set(requestKey, { promise: requestPromise, signal })
    return requestPromise
  }, [storageKey, token])

  // The original is minted on click, never ahead of time: it is the largest
  // object behind the link, and the download permission is checked by the mint.
  const requestOriginalDownload = useCallback(async (videoId: string) => {
    const accessToken = await fetchVideoToken(videoId, 'original')
    return accessToken ? `/api/content/${accessToken}?download=true` : null
  }, [fetchVideoToken])

  const fetchTokensForVideos = useCallback(async (
    videos: any[],
    concurrency = 2,
    signal?: AbortSignal,
    force = false,
  ) => {
    if (!shareToken) return videos

    const tokenizedById = new Map<string, any>()
    await mapWithConcurrency(videos, concurrency, async (video: any) => {
      if (signal?.aborted) return
      if (video.status !== 'READY') {
        tokenizedById.set(video.id, video)
        return
      }

      // The same video can be requested with different preview qualities.
      // Include the configured preference so a prior 720p result cannot be
      // reused after the project switches to 1080p/2160p.
      const cacheKey = `${shareToken}:${video.id}:${defaultQuality}`
      if (force) tokenCacheRef.current.delete(cacheKey)
      const cached = force ? undefined : tokenCacheRef.current.get(cacheKey)
      if (cached && Date.now() - cached.mintedAt >= STREAM_TOKEN_MAX_AGE_MS) {
        tokenCacheRef.current.delete(cacheKey)
      } else if (cached) {
        // A progressive token can succeed while the HLS token is temporarily
        // unavailable. In S3 mode that result must not be cached, or future
        // mounts will keep playing the fallback instead of retrying HLS.
        if (!supportsHls || cached.video.hlsUrl720p) {
          tokenizedById.set(video.id, cached.video)
          return
        }
        tokenCacheRef.current.delete(cacheKey)
      }

      try {
        let streamTokenHls = ''
        let streamToken720p = ''
        let streamToken1080p = ''
        let streamToken2160p = ''
        const qualityOrder = defaultQuality === '2160p'
          ? ['2160p', '1080p', '720p']
          : defaultQuality === '1080p'
            ? ['1080p', '720p', '2160p']
            : ['720p', '1080p', '2160p']

        // HLS and the preferred progressive rendition are independent
        // requests. Start them together so the first playable source is not
        // delayed by a serial token round trip.
        const [hlsToken, preferredToken, sourceToken, local1080Token] = await Promise.all([
          supportsHls && video.hasHls ? fetchVideoToken(video.id, 'hls', signal, force) : Promise.resolve(''),
          video.hasProgressivePlayback === false
            ? Promise.resolve('')
            : fetchVideoToken(video.id, qualityOrder[0], signal, force),
          video.hasSourceQuality
            ? fetchVideoToken(video.id, 'source', signal, force).catch(() => '')
            : Promise.resolve(''),
          // The share menu is available whenever the project payload carries a
          // local-1080 state; 720p stays the default, so mint 1080 in parallel
          // only for videos the worker already finished.
          video.hasProgressivePlayback !== false && video.local1080Status === 'READY' && qualityOrder[0] !== '1080p'
            ? fetchVideoToken(video.id, '1080p', signal, force)
            : Promise.resolve(''),
        ])
        if (signal?.aborted) return
        streamTokenHls = hlsToken
        if (qualityOrder[0] === '720p') streamToken720p = preferredToken
        if (qualityOrder[0] === '1080p') streamToken1080p = preferredToken
        if (qualityOrder[0] === '2160p') streamToken2160p = preferredToken
        if (local1080Token) streamToken1080p = local1080Token

        // Fetch a fallback rendition only when the configured quality is not
        // available. A successful preferred token already gives the player an
        // MP4 fallback, so probing more qualities would add avoidable requests
        // to every first playback.
        if (!preferredToken && video.hasProgressivePlayback !== false) {
          for (const quality of qualityOrder.slice(1)) {
            if (signal?.aborted) return
            const streamToken = await fetchVideoToken(video.id, quality, signal, force)
            if (quality === '720p') streamToken720p = streamToken
            if (quality === '1080p') streamToken1080p = streamToken
            if (quality === '2160p') streamToken2160p = streamToken
            if (streamToken) break
          }
        }

        const tokenized = {
          ...video,
          requestPreview720: (abort: AbortSignal) => fetchVideoToken(video.id, '720p', abort),
          streamUrl720p: streamToken720p ? `/api/content/${streamToken720p}` : '',
          hlsUrl720p: streamTokenHls ? `/api/content/${streamTokenHls}` : '',
          streamUrl1080p: streamToken1080p ? `/api/content/${streamToken1080p}` : '',
          streamUrl2160p: streamToken2160p ? `/api/content/${streamToken2160p}` : '',
          sourceUrl: sourceToken ? `/api/content/${sourceToken}` : '',
          downloadUrl: null,
          thumbnailUrl: null,
        }

        // Only cache successful tokenization results. Avoid caching empty URLs
        // from transient failures on first load.
        const hasCacheablePlayback = supportsHls
          ? Boolean(tokenized.hlsUrl720p)
          : Boolean(tokenized.streamUrl720p || tokenized.streamUrl1080p || tokenized.streamUrl2160p)
        if (hasCacheablePlayback) {
          tokenCacheRef.current.set(cacheKey, { video: tokenized, mintedAt: Date.now() })
        }
        tokenizedById.set(video.id, tokenized)
      } catch {
        tokenizedById.set(video.id, video)
      }
    })

    return videos.map((video: any) => tokenizedById.get(video.id) || video)
  }, [defaultQuality, fetchVideoToken, shareToken, supportsHls])

  // A stream URL the server has already let lapse is not something the viewer
  // can fix by reloading: drop this video's cached mint and sign a fresh one so
  // the player remounts on its own. Returning false hands the refusal back to
  // the player, which then says so.
  const recoverStreamAuth = useCallback(async (videoId: string, kind?: import('@/lib/hls-lease').StreamKind) => {
    tokenCacheRef.current.delete(`${shareToken}:${videoId}:${defaultQuality}`)
    const video = activeVideosRawRef.current.find((item: any) => item.id === videoId)
    if (!video) return false
    if (kind) {
      const fresh = await fetchVideoToken(videoId, kind, undefined, true)
      return fresh ? '/api/content/' + fresh : false
    }

    const [refreshed] = await fetchTokensForVideos([video], 1, undefined, true)
    if (!refreshed || refreshed === video || refreshed.id !== videoId) return false
    if (!refreshed.hlsUrl720p && !refreshed.streamUrl720p &&
        !refreshed.streamUrl1080p && !refreshed.streamUrl2160p && !refreshed.sourceUrl) return false

    setActiveVideos((current: any[]) => current.map((item: any) => (
      item.id === videoId ? refreshed : item
    )))
    return true
  }, [defaultQuality, fetchTokensForVideos, fetchVideoToken, shareToken])

  // Choosing another version is handled inside the player, which points straight
  // at the URL minted when the page loaded. After the tab has sat idle past the
  // media session timeout that URL is already refused, so the viewer gets a
  // failure on a click that should simply work. Re-sign it as the selection
  // lands, one round trip ahead of the player's own manifest request.
  useEffect(() => {
    if (!shareToken) return
    const ensureSelectedStreamFresh = (event: Event) => {
      const videoId = (event as CustomEvent<{ videoId?: string }>).detail?.videoId
      if (!videoId) return
      const cached = tokenCacheRef.current.get(`${shareToken}:${videoId}:${defaultQuality}`)
      if (!cached || Date.now() - cached.mintedAt < STREAM_TOKEN_MAX_AGE_MS) return
      void recoverStreamAuth(videoId)
    }
    window.addEventListener('reviewVersionChanged', ensureSelectedStreamFresh as EventListener)
    return () => {
      window.removeEventListener('reviewVersionChanged', ensureSelectedStreamFresh as EventListener)
    }
  }, [defaultQuality, recoverStreamAuth, shareToken])

  useEffect(() => {
    let isMounted = true
    const controller = new AbortController()

    async function loadTokens() {
      if (viewState !== 'player') {
        setActiveVideos([])
        setTokensLoading(false)
        return
      }
      if (!activeVideosRaw || activeVideosRaw.length === 0) {
        setTokensLoading(false)
        return
      }
      if (!shareToken) {
        setTokensLoading(true)
        return
      }
      setTokensLoading(true)

      // The selected version is the only version needed for the first paint.
      // Show it as soon as its token is ready and hydrate older versions in the
      // background so a large version history cannot block playback.
      const priorityIndex = Math.max(0, Math.min(initialVideoIndex, activeVideosRaw.length - 1))
      const priorityVideo = activeVideosRaw[priorityIndex]
      const remainingVideos = activeVideosRaw.filter((_, index) => index !== priorityIndex)
      const priorityTokenized = await fetchTokensForVideos([priorityVideo], 1, controller.signal)

      if (!isMounted || controller.signal.aborted) return
      const initialVideos = activeVideosRaw.map((video: any) => (
        video.id === priorityVideo.id ? priorityTokenized[0] : video
      ))
      setActiveVideos(initialVideos)
      setTokensLoading(false)

      if (remainingVideos.length === 0) return

      // Keep background version hydration from competing with the selected
      // video's initial manifest and first segment.
      await new Promise((resolve) => window.setTimeout(resolve, 500))
      if (!isMounted || controller.signal.aborted) return
      const remainingTokenized = await fetchTokensForVideos(remainingVideos, 2, controller.signal)
      if (!isMounted || controller.signal.aborted) return
      const hydratedById = new Map(remainingTokenized.map((video: any) => [video.id, video]))
      setActiveVideos((currentVideos) => currentVideos.map((video: any) => hydratedById.get(video.id) || video))
    }

    loadTokens().catch(() => {
      // Aborted token requests are expected when a viewer clicks through videos quickly.
    })

    return () => {
      isMounted = false
      controller.abort()
    }
  }, [activeVideosRaw, fetchTokensForVideos, initialVideoIndex, shareToken, viewState])

  useEffect(() => {
    let isMounted = true
    let thumbnailTimer: number | null = null

    async function loadThumbnails() {
      if (!project?.videosByName || !shareToken) {
        return
      }

      const newThumbnails = new Map<string, string>()
      const groups = Object.entries(project.videosByName as Record<string, any[]>)
      const hasAllCached = groups.every(([, videos]) => {
        const videoWithThumb = videos.find((v: any) => v.thumbnailPath)
        return videoWithThumb && Boolean(
          readCachedThumbnailUrl(token, videoWithThumb.id) ||
          readCachedThumbnailToken(token, videoWithThumb.id)
        )
      })
      if (!hasAllCached) {
        setThumbnailsLoading(true)
      }

      try {
        const thumbnailConcurrency = urlVideoName ? 2 : 4
        await mapWithConcurrency(groups, thumbnailConcurrency, async ([name, videos]) => {
            // Find a video with a thumbnail
            const videoWithThumb = videos.find((v: any) => v.thumbnailPath)
            if (videoWithThumb) {
              const cachedThumbnailUrl = readCachedThumbnailUrl(token, videoWithThumb.id)
              if (cachedThumbnailUrl) {
                newThumbnails.set(name, cachedThumbnailUrl)
                return
              }

              const cachedThumbToken = readCachedThumbnailToken(token, videoWithThumb.id)
              const thumbToken = cachedThumbToken || await fetchVideoToken(videoWithThumb.id, 'thumbnail')
              if (thumbToken && isMounted) {
                if (!cachedThumbToken) {
                  writeCachedThumbnailToken(token, videoWithThumb.id, thumbToken)
                }
                const contentUrl = `/api/content/${thumbToken}`
                let finalUrl = contentUrl
                try {
                  const probe = await fetch(contentUrl, { cache: 'force-cache', redirect: 'follow' })
                  if (probe.ok && probe.url) {
                    finalUrl = probe.url
                  }
                  probe.body?.cancel()
                } catch {
                  // Fall back to the token URL if the redirect cannot be resolved.
                }
                writeCachedThumbnailUrl(token, videoWithThumb.id, finalUrl)
                newThumbnails.set(name, finalUrl)
              }
            }
          })

        if (isMounted) {
          setThumbnailsByName(newThumbnails)
        }
      } catch {
        // Failed to load thumbnails
      } finally {
        if (isMounted) {
          setThumbnailsLoading(false)
        }
      }
    }

    // A deep link opens the player immediately. Defer the non-critical
    // thumbnail fan-out so it cannot contend with the first playback token
    // and media request.
    if (urlVideoName) {
      thumbnailTimer = window.setTimeout(() => { void loadThumbnails() }, 250)
    } else {
      void loadThumbnails()
    }

    return () => {
      isMounted = false
      if (thumbnailTimer !== null) window.clearTimeout(thumbnailTimer)
    }
  }, [project?.videosByName, shareToken, token, fetchVideoToken, urlVideoName])

  useEffect(() => {
    if (viewState !== 'player') {
      setReviewDrawerCategory(null)
    }
  }, [viewState])

  useEffect(() => {
    if (!project?.videosByName) return

    if (activeTab !== 'video') {
      setViewState('grid')
      return
    }

    if (urlVideoName && project.videosByName[urlVideoName]) {
      setViewState('player')
      return
    }

    setViewState('grid')
  }, [activeTab, project?.videosByName, urlVideoName])

  const handleVideoSelect = useCallback((videoName: string) => {
    const videos = project.videosByName[videoName]
    const firstVideoId = videos?.[0]?.id
    const savedSeek = firstVideoId ? readVideoSeekCache(token, firstVideoId) : 0
    setInitialSeekTime(savedSeek > 0 ? savedSeek : null)
    // A newly selected group has its own version list; never carry the
    // previous group's version index into it.
    setInitialVideoIndex(0)
    setActiveVideoName(videoName)
    setActiveVideosRaw(project.videosByName[videoName])
    // Detach the previous media element immediately. Otherwise a fast
    // next/previous sequence can leave the old HLS request attached while the
    // new token is still loading, and its late error can blank the new player.
    setActiveVideos([])
    setTokensLoading(true)
    setViewState('player')

    const params = new URLSearchParams(searchParams?.toString() || '')
    params.set('tab', 'video')
    params.set('video', videoName)
    params.delete('version')
    params.delete('t')
    params.delete('comment')
    router.replace(`${pathname}?${params.toString()}`, { scroll: false })
  }, [project?.videosByName, searchParams, pathname, router, token])

  const handleBackToGrid = useCallback(() => {
    const videoId = activeVideoIdRef.current
    const currentTime = videoId ? playbackTimesRef.current.get(videoId) : undefined
    if (videoId && typeof currentTime === 'number') {
      writeVideoSeekCache(token, videoId, currentTime)
    }

    setViewState('grid')

    const params = new URLSearchParams(searchParams?.toString() || '')
    params.delete('video')
    const newUrl = params.toString() ? `${pathname}?${params.toString()}` : pathname
    router.replace(newUrl || '', { scroll: false })
  }, [searchParams, pathname, router, token])

  async function handleSendOtp(e: React.FormEvent) {
    e.preventDefault()
    if (!email) return

    setSendingOtp(true)
    setError('')

    try {
      const response = await fetch(`/api/share/${token}/send-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })

      const data = await response.json()

      if (response.ok) {
        setOtpSent(true)
      } else {
        setError(data.error || t('failedToSendCode'))
      }
    } catch {
      setError(tc('errorTryAgain'))
    } finally {
      setSendingOtp(false)
    }
  }

  async function handleOtpSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!email || !otp) return

    setLoading(true)
    setError('')

    try {
      const response = await fetch(`/api/share/${token}/verify-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getConsentHeader() },
        body: JSON.stringify({ email, code: otp }),
      })

      if (response.ok) {
        const data = await response.json()
        if (data.shareToken) {
          setShareToken(data.shareToken)
          saveShareToken(storageKey, data.shareToken)
        }
        setIsAuthenticated(true)
        setIsGuest(false)
        setAuthenticatedEmail(email)
      } else {
        // Generic error to prevent email enumeration
        setError(t('invalidCode'))
      }
    } catch {
      setError(tc('errorTryAgain'))
    } finally {
      setLoading(false)
    }
  }

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError('')

    try {
      const response = await fetch(`/api/share/${token}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getConsentHeader() },
        body: JSON.stringify({ password }),
      })

      if (response.ok) {
        const data = await response.json()
        if (data.shareToken) {
          setShareToken(data.shareToken)
          saveShareToken(storageKey, data.shareToken)
        }
        setIsAuthenticated(true)
        setIsGuest(false)
      } else {
        setError(t('incorrectPassword'))
      }
    } catch {
      setError(tc('error'))
    } finally {
      setLoading(false)
    }
  }

  async function handleGuestEntry() {
    setLoading(true)
    setError('')

    try {
      const response = await fetch(`/api/share/${token}/guest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getConsentHeader() },
      })

      if (response.ok) {
        const data = await response.json()
        if (data.shareToken) {
          setShareToken(data.shareToken)
          saveShareToken(storageKey, data.shareToken)
        }
        setIsAuthenticated(true)
        setIsGuest(true)
      } else {
        setError(t('unableToAccessGuest'))
      }
    } catch {
      setError(tc('error'))
    } finally {
      setLoading(false)
    }
  }

  const videoCount = project?.videosByName ? Object.keys(project.videosByName).length : null
  // 新增功能、头像/团队菜单都是团队账号的内部能力；匿名/外部访客只保留安全入口。
  const viewerRole = project?.viewer?.role
  const isTeamMember = viewerRole === 'MEMBER' || viewerRole === 'MANAGER'
  const whatsNewEnabled = isTeamMember
  const accountMenuEnabled = isTeamMember
  const categoryCounts = {
    videos: videoCount,
    images: project ? imageCount : null,
    docs: null,
  }
  // 所有状态共用同一副外壳：栏宽从首帧固定，异步数据只更新 badge。
  const withShareShell = (content: ReactNode, options?: { videoList?: boolean; review?: boolean }) => (
    <ShareShell
      active={viewState === 'player' ? (reviewDrawerCategory ?? 'video') : activeTab}
      counts={categoryCounts}
      onSelect={handleCategoryChange}
      whatsNewEnabled={whatsNewEnabled}
      accountMenuEnabled={accountMenuEnabled}
      onRequireLogin={project ? requireReviewLogin : undefined}
      externalViewerName={!accountMenuEnabled && reviewAuthenticated ? (authenticatedName || t('guestAvatar')) : null}
      externalViewerAvatarUrl={!accountMenuEnabled && reviewAuthenticated ? authenticatedAvatarUrl : null}
      videoListSurface={options?.videoList}
      reviewSurface={options?.review}
    >
      {content}
    </ShareShell>
  )

  if (accessFailure) {
    return withShareShell(
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-background p-4">
        <div role="alert" className="w-full max-w-md rounded-lg border border-border bg-card p-6 text-center">
          <Lock className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden />
          <p className="mt-3 text-sm text-foreground">
            {accessFailure === 'expired'
              ? t('linkInvalid')
              : accessFailure === 'denied'
                ? t('accessDenied')
                : accessFailure === 'server'
                  ? '服务暂时不可用，请稍后重试'
                  : t('projectNotFound')}
          </p>
          <Button variant="outline" className="mt-4" onClick={() => window.location.reload()}>{tc('retry')}</Button>
        </div>
      </div>
    )
  }

  if (isPasswordProtected === null) {
    const initialPlayer = Boolean(urlVideoName)
    return withShareShell(
      <InitialPending>
        <ReviewWorkspaceSkeleton embedded mode={initialPlayer ? 'player' : 'grid'} label={tc('loading')} />
      </InitialPending>,
    )
  }

  if (isPasswordProtected && !isAuthenticated) {
    return withShareShell(
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto bg-background p-4">
        <div className="fixed right-3 top-[calc(var(--share-tabs-height,0px)+0.75rem)] z-20 flex items-center gap-2 lg:top-3">
          <LanguageToggle />
          <ThemeToggle />
        </div>
        <div className="w-full max-w-md flex flex-col items-center gap-4">
          <BrandLogo height={64} className="mx-auto" />
          <Card className="bg-card border-border w-full">
            <CardHeader className="text-center space-y-3">
              <div className="flex justify-center">
                <Lock className="w-12 h-12 text-muted-foreground" />
              </div>
              <CardTitle className="text-foreground">{t('authRequired')}</CardTitle>
              <p className="text-muted-foreground text-sm mt-2">
                {authMode === 'PASSWORD' && t('passwordPrompt')}
                {authMode === 'OTP' && t('otpPrompt')}
                {authMode === 'BOTH' && t('bothPrompt')}
              </p>
            </CardHeader>
            <CardContent className="space-y-6">
              {(authMode === 'PASSWORD' || authMode === 'BOTH') && !otpSent && (
                <div className="space-y-4">
                  {authMode === 'BOTH' && (
                    <div className="flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-muted-foreground" />
                    <p className="text-sm font-medium text-foreground">{t('password')}</p>
                  </div>
                )}
                <form onSubmit={handlePasswordSubmit} className="space-y-4">
                  <PasswordInput
                    placeholder={t('enterPassword')}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoFocus={authMode === 'PASSWORD'}
                  />
                  <Button
                    type="submit"
                    variant="default"
                    size="default"
                    disabled={loading || !password}
                    className="w-full"
                  >
                    <Check className="w-4 h-4 mr-2" />
                    {loading ? t('verifying') : tc('submit')}
                  </Button>
                </form>
              </div>
            )}

            {authMode === 'BOTH' && !otpSent && (
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-border"></div>
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-card px-2 text-muted-foreground">{tc('or')}</span>
                </div>
              </div>
            )}

            {(authMode === 'OTP' || authMode === 'BOTH') && (
              <div className="space-y-4">
                {authMode === 'BOTH' && (
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-muted-foreground" />
                    <p className="text-sm font-medium text-foreground">{t('emailVerification')}</p>
                  </div>
                )}
                {!otpSent ? (
                  <form onSubmit={handleSendOtp} className="space-y-4">
                    <Input
                      type="email"
                      placeholder={t('enterEmail')}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      autoFocus={authMode === 'OTP'}
                      required
                    />
                    <Button
                      type="submit"
                      variant="default"
                      size="default"
                      disabled={sendingOtp || !email}
                      className="w-full"
                    >
                      <Mail className="w-4 h-4 mr-2" />
                      {sendingOtp ? t('sendingCode') : t('sendCode')}
                    </Button>
                  </form>
                ) : (
                  <form onSubmit={handleOtpSubmit} className="space-y-4">
                    <div className="space-y-3">
                      <p className="text-sm text-muted-foreground text-center">
                        {t('codePrompt', { email })}
                      </p>
                      <OTPInput
                        value={otp}
                        onChange={setOtp}
                        disabled={loading}
                        autoFocus
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="default"
                        onClick={() => {
                          setOtpSent(false)
                          setOtp('')
                          setError('')
                        }}
                        className="flex-1"
                      >
                        {tc('back')}
                      </Button>
                      <Button
                        type="submit"
                        variant="default"
                        size="default"
                        disabled={loading || otp.length !== 6}
                        className="flex-1"
                      >
                        <Check className="w-4 h-4 mr-2" />
                        {loading ? t('verifying') : t('verify')}
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {error && (
              <div role="alert" aria-live="assertive" className="p-3 bg-destructive-visible border border-destructive-visible rounded-lg">
                <p className="text-sm text-destructive">{error}</p>
              </div>
            )}

            {guestMode && !otpSent && (
              <>
                <div className="relative">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-border"></div>
                  </div>
                  <div className="relative flex justify-center text-xs uppercase">
                    <span className="bg-card px-2 text-muted-foreground">{t('notRecipient')}</span>
                  </div>
                </div>
                <Button
                  type="button"
                  size="default"
                  onClick={handleGuestEntry}
                  disabled={loading}
                  className="w-full bg-warning text-warning-foreground hover:bg-warning/90 shadow-elevation active:opacity-80 transition-colors duration-[var(--motion-base)]"
                >
                  {t('continueAsGuest')}
                </Button>
              </>
            )}
            </CardContent>
          </Card>
        </div>
      </div>
    )
  }

  if (!project) {
    return withShareShell(
      <div className="flex min-h-0 flex-1 items-center justify-center bg-background p-4">
        <Card className="bg-card border-border">
          <CardContent className="py-12 text-center">
            <p className="text-muted-foreground">{t('projectNotFound')}</p>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (collectionMode && project.allowReverseShare && shareToken) {
    return (
      <div className="relative min-h-screen">
        <div className="fixed right-4 top-4 z-30">
          <ReviewLoginActions onIdentityChange={handleWechatIdentity} compact openSignal={loginOpenSignal} onOpenChange={handleLoginOpenChange} />
        </div>
        <ReverseShareUploadPanel
          shareToken={shareToken}
          shareSlug={token}
          projectName={project.title}
          maxFiles={project.settings?.maxReverseShareFiles ?? 10}
          variant="embedded"
          isReviewAuthenticated={reviewAuthenticated}
          onRequireLogin={requireReviewLogin}
          authorName={authenticatedName}
          authorEmail={accountEmail}
        />
      </div>
    )
  }

  const photoLink = typeof project.photoScope === 'string' && project.photoScope.startsWith('PHOTO')
  if ((photoLink || reviewPhotoId) && project.id && shareToken) {
    return <div className="relative min-h-screen bg-background">
      <PhotoShareBrowser projectId={project.id} title={project.title} team={project.team} shareToken={shareToken} initialPhotoId={reviewPhotoId} viewMode={viewMode}
        login={{ onIdentityChange: handleWechatIdentity, openSignal: loginOpenSignal, onOpenChange: handleLoginOpenChange }}
        onRequireLogin={!reviewAuthenticated ? requireReviewLogin : undefined}
        galleryHeader={<header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-popover px-4 py-2">
          <h1 className="min-w-0 truncate text-sm font-semibold">{project.title}</h1>
          <SharedHover className="flex items-center gap-2" radius={6}>
            <LanguageToggle compact /><ThemeToggle compact />
            <ReviewLoginActions onIdentityChange={handleWechatIdentity} compact openSignal={loginOpenSignal} onOpenChange={handleLoginOpenChange} />
            <ReviewMoreMenu />
          </SharedHover>
        </header>}
        onBackToOverview={!photoLink ? () => {
          setReviewPhotoId(null)
          setViewState('grid')
          setReviewDrawerCategory(null)
          const params = new URLSearchParams(searchParams?.toString() || '')
          params.set('tab', 'images')
          params.delete('video')
          params.delete('version')
          params.delete('comment')
          params.delete('t')
          router.replace(`${pathname}?${params}`, { scroll: false })
        } : undefined} />
    </div>
  }

  // Filter to READY videos first
  const readyVideos = activeVideos.filter((v: any) => v.status === 'READY')
  const projectHasReadyVideos = Boolean(
    project?.videosByName &&
    Object.values(project.videosByName as Record<string, any[]>).some(
      (group) => Array.isArray(group) && group.some((v) => v?.status === 'READY')
    )
  )
  const targetGroupVideos = activeVideoName ? project?.videosByName?.[activeVideoName] : undefined
  const targetHasReadyVideos = Array.isArray(targetGroupVideos)
    ? targetGroupVideos.some((v) => v?.status === 'READY')
    : projectHasReadyVideos
  const isHydratingPlayerVideos = targetHasReadyVideos && (tokensLoading || readyVideos.length === 0)

  const activeVideoIds = new Set(activeVideos.map((v: any) => v.id))
  const filteredComments = comments.filter((comment: any) => !comment.videoId || activeVideoIds.has(comment.videoId))
  const displayClientName = project.clientName?.trim().toLowerCase() === 'client'
    ? t('clientFallback')
    : project.clientName
  const teamDisplayName = String(project.team?.name || project.settings?.companyName || 'Studio').trim() || 'Studio'
  const teamAvatarUrl = project.team?.avatarUrl || null

  // Whether to show comment panel
  const showCommentPanel = !project.hideFeedback && canComment

  if (viewState === 'grid') {
    return (
      <>
      {withShareShell(
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background [--card:0_0%_100%] dark:[--card:222_24%_15.75%] lg:gap-[var(--studio-shell-gap)] lg:pr-[2px] lg:pb-[2px]">
        <ReviewBetaBanner className="border-b border-border bg-popover dark:bg-muted/60 lg:rounded-[8px] lg:border-b-0" />
        <div className="relative z-20 flex flex-shrink-0 items-center justify-between gap-2 border-b border-border bg-popover px-3 py-2.5 sm:px-4 lg:rounded-[8px] lg:border-b-0 lg:px-4 lg:py-3">
          <div className="relative z-10 flex min-w-0 flex-1 items-center gap-2.5" data-tutorial="grid-actions">
            <InitialsAvatar name={teamDisplayName} src={teamAvatarUrl} size="sm" isInternal />
            <h1 className="min-w-0 truncate text-base font-semibold tracking-tight text-foreground sm:text-lg" title={project.title}>
              {project.title}
            </h1>
            <ShareExpiryNote expiresAt={project.shareExpiresAt ?? null} viewsRemaining={project.shareViewsRemaining ?? null} />
          </div>

          <div className="relative z-10 ml-auto flex min-w-0 shrink-0 items-center gap-1 sm:gap-2">
            {project.allowReverseShare && project.shareType !== 'DELIVERY' && shareToken && (
              <ReverseShareUploadPanel
                shareToken={shareToken}
                shareSlug={token}
                projectName={project.title}
                maxFiles={project.settings?.maxReverseShareFiles ?? 10}
                triggerLabel={t('uploadLink')}
                isReviewAuthenticated={reviewAuthenticated}
                onRequireLogin={requireReviewLogin}
                authorName={authenticatedName}
                authorEmail={accountEmail}
              />
            )}
            <ReviewLoginActions
              onIdentityChange={handleWechatIdentity}
              compact
              hideTrigger
              openSignal={loginOpenSignal}
              onOpenChange={handleLoginOpenChange}
            />
            <ReviewMoreMenu />
            <span aria-hidden="true" className="h-[20px] w-px shrink-0 rounded-full bg-border" />
            <SharedHover className="flex items-center gap-1" radius={6} graceMs={90}>
              <LanguageToggle compact />
              <ThemeToggle compact />
            </SharedHover>
            {activeTab !== 'docs' && <ShareViewToggle viewMode={viewMode} onChange={handleViewModeChange} />}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-popover lg:rounded-[8px]" data-hide-scrollbar>
            <div className="w-full px-3 py-4 sm:px-6 sm:py-5 lg:px-6 lg:py-5">
              {activeTab === 'video' && (
                videoCount === 0 ? (
                  <div className="mx-auto flex max-w-xl flex-col items-center px-6 py-16 text-center">
                    <Film className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
                    <p className="mt-3 text-sm text-muted-foreground">{t('noVideosReady')}</p>
                  </div>
                ) : (
                  <ThumbnailGrid
                    videosByName={project.videosByName}
                    thumbnailsByName={thumbnailsByName}
                    thumbnailsLoading={thumbnailsLoading}
                    onVideoSelect={handleVideoSelect}
                    projectDescription={isGuest ? undefined : project.description}
                    allowAssetDownload={canDownload}
                    viewMode={viewMode}
                    albumCount={0}
                    comments={comments}
                  />
                )
              )}
              {activeTab === 'images' && (
                imageCount === 0 ? (
                  <div className="mx-auto flex max-w-xl flex-col items-center px-6 py-16 text-center">
                    <Images className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
                    <h2 className="mt-4 text-lg font-semibold text-foreground">{t('imagesEmptyTitle')}</h2>
                    <p className="mt-2 text-sm text-muted-foreground">{t('imagesEmptyBody')}</p>
                  </div>
                ) : project.hasPhotos && project.id && shareToken ? (
                  <PhotoShareBrowser projectId={project.id} title={project.title} team={project.team} shareToken={shareToken} viewMode={viewMode}
                    onSelectPhoto={setReviewPhotoId} onRequireLogin={!reviewAuthenticated ? requireReviewLogin : undefined} />
                ) : (
                  <div className="mx-auto flex max-w-xl flex-col items-center px-6 py-16 text-center">
                    <Images className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
                    <h2 className="mt-4 text-lg font-semibold text-foreground">{t('imagesEmptyTitle')}</h2>
                    <p className="mt-2 text-sm text-muted-foreground">{t('imagesEmptyBody')}</p>
                  </div>
                )
              )}
              {activeTab === 'docs' && (
                <div className="mx-auto flex max-w-xl flex-col items-center px-6 py-16 text-center">
                  <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                    {t('notAvailableYet')}
                  </span>
                  <FileText className="mt-4 h-10 w-10 text-muted-foreground" aria-hidden="true" />
                  <h2 className="mt-4 text-lg font-semibold text-foreground">{t('docsUnavailableTitle')}</h2>
                  <p className="mt-2 text-sm text-muted-foreground">{t('docsUnavailableBody')}</p>
                  <p className="mt-2 text-xs text-muted-foreground">{t('docsUnavailableHint')}</p>
                </div>
              )}
            </div>
        </div>
      </div>
      )}

      {/* Privacy Disclosure Banner */}
      {project.settings?.privacyDisclosureEnabled && (
        <PrivacyBanner customText={project.settings.privacyDisclosureText} slug={token} shareToken={shareToken} />
      )}
      </>
    )
  }

  const timestampDisplayMode = project.timestampDisplay === 'AUTO' ? 'AUTO' : 'TIMECODE'

  // 服务端下发的 viewer 能力；旧接口没有该字段时按访客口径兜底（不低于当前行为）。
  const capabilities: ReviewCapabilities = project.viewer?.capabilities ?? getReviewCapabilities({
    viewer: null,
    project: { hideFeedback: Boolean(project.hideFeedback), clientCanApprove: Boolean(project.clientCanApprove) },
    link: { permissions: sharePermissions, visibleVersionCount: readyVideos.length, isExternalViewer: true },
  })

  const copyCurrentShareLink = async (video?: any) => {
    const projectId = commentProjectId || project?.id
    if (!projectId || !video?.id) return
    try {
      const response = await apiFetch(`/api/projects/${projectId}/share-links`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'REVIEW',
          scopeType: 'VIDEO',
          scopeId: video.id,
          name: video.name ? `${video.name} · 审阅分享` : '审阅分享',
          permissions: ['view', 'comment', ...(sharePermissions.includes('attach') ? ['attach'] : [])],
          authMode: 'NONE',
        }),
      })
      if (!response.ok) return
      const data = await response.json().catch(() => null)
      const url = data?.shareLink?.url
      if (!url) return
      await navigator.clipboard.writeText(url)
      setLinkCopied(true)
      window.setTimeout(() => setLinkCopied(false), 1600)
    } catch {
      // 创建单视频分享失败时不误报「已复制」。
    }
  }

  return (
    <>
      {withShareShell(
      <ReviewWorkspace
        railOffset
        project={{
          id: commentProjectId || project.id,
          title: project.title,
          description: project.description,
          status: project.status,
          hasSharePassword: isPasswordProtected || false,
          watermarkEnabled: project.watermarkEnabled,
          allowAssetDownload: canDownload,
          clientCanApprove: project.clientCanApprove,
          settings: project.settings,
          team: project.team,
        }}
        videos={readyVideos}
        videosLoading={isHydratingPlayerVideos}
        videosByName={project.videosByName}
        thumbnailsByName={thumbnailsByName}
        activeVideoName={activeVideoName}
        comments={filteredComments}
        capabilities={capabilities}
        source="share"
        shareToken={shareToken}
        projectSlug={token}
        isGuest={isGuest}
        defaultQuality={defaultQuality}
        clientName={displayClientName}
        clientEmail={project.clientEmail}
        recipients={project.recipients || []}
        allowClientAssetUpload={capabilities.canAttachFiles}
        isPasswordProtected={isPasswordProtected || false}
        identity={{
          name: authenticatedName,
          email: authenticatedEmail,
          isReviewAuthenticated: reviewAuthenticated,
          onRequireLogin: requireReviewLogin,
          onIdentityChange: handleWechatIdentity,
          openSignal: loginOpenSignal,
          onOpenChange: handleLoginOpenChange,
        }}
        actions={{
          onVideoSelect: handleVideoSelect,
          onBackToGrid: handleBackToGrid,
          onApprove: isGuest ? undefined : () => fetchProjectData(),
          onRefresh: () => fetchProjectData(),
          onStreamAuthExpired: recoverStreamAuth,
          onShareLink: copyCurrentShareLink,
          shareCopied: linkCopied,
          onDownloadToken: requestOriginalDownload,
          onCommentFocus: setFocusCommentId,
          onToggleComments: () => setHideComments((value) => !value),
        }}
        hideComments={!showCommentPanel || hideComments}
        commentPanelAvailable={showCommentPanel}
        slots={{
          toolbarMeta: (
            <ShareExpiryNote
              expiresAt={project.shareExpiresAt ?? null}
              viewsRemaining={project.shareViewsRemaining ?? null}
              className="mr-1 hidden sm:block"
            />
          ),
        }}
        initialSeekTime={initialSeekTime}
        initialVideoIndex={initialVideoIndex}
        followLatestVersion={urlVersion === null}
        focusCommentId={focusCommentId}
        restrictCommentsToLatestVersion={project.restrictCommentsToLatestVersion}
        smtpConfigured={project.smtpConfigured}
        timestampDisplayMode={timestampDisplayMode}
        usePreviewForApprovedPlayback={project.usePreviewForApprovedPlayback}
        drawerOpen={reviewDrawerCategory !== null}
        desktopDockedDrawer
        onDrawerOpenChange={(open) => {
          if (!open) setReviewDrawerCategory(null)
          else setReviewDrawerCategory((current) => current ?? 'video')
        }}
        onTitleTriggerClick={() =>
          setReviewDrawerCategory((current) => (current === 'video' ? null : 'video'))
        }
        leftSidebar={
          <ShareReviewLeftSidebar
            open={reviewDrawerCategory !== null}
            category={reviewDrawerCategory}
            videosByName={project.videosByName}
            thumbnailsByName={thumbnailsByName}
            activeVideoName={activeVideoName}
            comments={filteredComments}
            projectId={project.id}
            shareToken={shareToken}
            hasPhotos={Boolean(project.hasPhotos)}
            imageCount={imageCount}
            onVideoSelect={handleVideoSelect}
            onOpenPhoto={setReviewPhotoId}
            onClose={() => setReviewDrawerCategory(null)}
          />
        }
        drawerContent={
          reviewDrawerCategory && reviewDrawerCategory !== 'video' ? (
            <ShareReviewMediaDrawer
              category={reviewDrawerCategory}
              projectId={project.id}
              shareToken={shareToken}
              hasPhotos={Boolean(project.hasPhotos)}
              imageCount={imageCount}
              onOpenPhoto={setReviewPhotoId}
            />
          ) : undefined
        }
      />
      )}
      {project.settings?.privacyDisclosureEnabled && (
        <PrivacyBanner customText={project.settings.privacyDisclosureText} slug={token} shareToken={shareToken} />
      )}
    </>
  )
}
