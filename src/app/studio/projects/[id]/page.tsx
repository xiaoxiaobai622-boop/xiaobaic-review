'use client'

import { useEffect, useState, useCallback, useMemo, useRef, type ElementType } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import Link from 'next/link'
import { openEnterpriseSupport } from '@/lib/enterprise-support'
import { PLAN_ENTITLEMENT_ERROR_CODE } from '@/lib/plan-errors'
import { planPeriod, type TeamGiftInfo } from '@/lib/beta-gift'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import AdminVideoManager from '@/components/AdminVideoManager'
import { downloadAudience, DownloadPlanDialog, DownloadRestrictionProvider, type DownloadSelection } from '@/components/projects/DownloadPlanDialog'
import OverlayMenu from '@/components/OverlayMenu'
import { SharedHover } from '@/components/ui/SharedHover'
import motion from '@/components/ui/surface-motion.module.css'
import { usePresence, useRetainedValue } from '@/hooks/usePresence'
import { InitialPending } from '@/components/InitialPending'
import { useSubmenuClamp } from '@/hooks/useSubmenuClamp'
import ProjectActions from '@/components/ProjectActions'
import ProjectMembersButton from '@/components/ProjectMembersButton'
import PanelToggleButton from '@/components/PanelToggleButton'
import VideoPlayer from '@/components/VideoPlayer'
import CommentSection from '@/components/CommentSection'
import ProjectUploadsBlock from '@/components/ProjectUploadsBlock'
import type { PhotoAlbumRecord } from '@/lib/photo-library-types'
import AdminPhotoManager, { type PhotoWorkspaceActions } from '@/components/AdminPhotoManager'
import RecycleBinBlock from '@/components/RecycleBinBlock'
import ShareLinksPanel from '@/components/ShareLinksPanel'
import { ProjectSettingsPanel, type ProjectSettingsSection } from '@/components/ProjectSettingsPanel'
import { ProjectMembersPanel } from '@/components/ProjectMembersPanel'
import CreateShareDialog, { type SharePreset, type ShareTarget } from '@/components/CreateShareDialog'
import VideoDisplayMenu from '@/components/projects/VideoDisplayMenu'
import VideoSortMenu from '@/components/projects/VideoSortMenu'
import VideoFieldsMenu from '@/components/projects/VideoFieldsMenu'
import ProjectSwitcher from '@/components/projects/ProjectSwitcher'
import ProjectFolderBreadcrumb from '@/components/projects/ProjectFolderBreadcrumb'
import { ProjectWorkspaceSkeleton } from '@/components/projects/ProjectWorkspaceSkeleton'
import { ProjectDocsWorkspace } from '@/components/projects/ProjectDocsWorkspace'
import { VIDEO_REVIEW_STATUS_OPTIONS, getEffectiveVideoReviewStatus, type VideoReviewStatus } from '@/lib/video-review-status'
import { groupBy } from '@/lib/array-compat'
import {
  loadVideoDisplayPrefs,
  loadVideoSortPrefs,
  saveVideoDisplayPrefs,
  saveVideoSortPrefs,
  type VideoDisplayPrefs,
  type VideoSortPrefs,
  VIDEO_GRID_TEMPLATE,
  VIDEO_CARD_MAX_WIDTH,
} from '@/lib/video-view-prefs'
import { ArrowLeft, Settings, Video, FolderUp, Images, Trash2, Check, ExternalLink, Upload, Clock3, Layers3, X, RotateCcw, Loader2, TriangleAlert, Plus, Users, Link2, Share2, Download, Package, Pencil, ChevronRight, MessageSquare, PackageCheck, PanelRight, MonitorPlay, Search, FileText } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { useTranslations } from 'next-intl'
import { logError } from '@/lib/logging'
import { cn } from '@/lib/utils'
import { copyTextToClipboard } from '@/lib/clipboard'
import { isVideoCandidate, VIDEO_INPUT_ACCEPT } from '@/lib/video-file-signature'
import { hasProgressivePlayback } from '@/lib/video-playback'
import { getLatestVideo } from '@/lib/video-comment-counts'
import { useAuth } from '@/components/AuthProvider'
import { getOverwriteTargets } from '@/lib/overwrite-plan'
import { getActiveTeamId } from '@/lib/team-store'
import { STUDIO_HEADER_SHELL_CLASS, STUDIO_SIDEBAR_TRACK_PX } from '@/app/studio/shell'
import { useStudioTitle } from '@/lib/use-studio-title'
import ProjectFolderCard from '@/components/projects/ProjectFolderCard'
import ProjectGroupHeader from '@/components/projects/ProjectGroupHeader'
import toolbarStyles from '@/components/projects/ProjectToolbar.module.css'
import { appAlert, appConfirm, appPrompt } from '@/components/AppDialogProvider'

// Force dynamic rendering (no static pre-rendering)
export const dynamic = 'force-dynamic'

const VIDEO_VIEW_MODE_KEY = 'vitransfer-admin-video-view-mode'
const SIDEBAR_COLLAPSED_KEY = 'vitransfer-admin-project-sidebar-collapsed'
const INFO_AREA_COLLAPSED_KEY = 'vitransfer-admin-project-info-collapsed'
const REVIEW_PANE_KEY = 'vitransfer-admin-project-review-pane'
const REVIEW_COMMENTS_PANE_KEY = 'vitransfer-admin-project-review-comments-pane'
// 服务端令牌按会话缓存，客户端只挡住「每 5 秒轮询都重签一遍」；真过期交给播放器的 onStreamAuthExpired 重签。
const REVIEW_STREAM_TTL_MS = 10 * 60 * 1000

const CONTEXT_MENU_ITEM_CLASS_NAME = 'flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent'
const MENU_SEPARATOR_CLASS_NAME = 'my-1 border-t border-border'

// 页内审阅的宽屏列模板（基础两列是「项目侧栏 + 素材网格」，打开面板后按对标追加等高竖栏：
// 素材网格 | 播放器 | 批注，并排、各自滚动，整行仍铺满视口高度）。
// 三条可变列走 CSS 变量（--shell-grid / --shell-player / --shell-comments），拖动分离器时只改变量，
// 模板结构本身不动 —— Tailwind 只扫源码，运行时拼出来的 class 扫不到，但变量值是内联 style，不受影响。
// 余量归谁：素材网格是唯一那条弹性列（1fr），播放器和批注栏一律按 px 定宽（拖过 = 拖出来的值，
// 没拖过 = 窗口三等分）。关掉任一块面板腾出来的空间只会被素材网格吸收，另一块面板一寸都不涨 ——
// 早先是「行尾那条弹性列」吸收，关掉批注时播放器从 440 涨到 575，等于继承了兄弟的地盘，他否掉了。
// · 播放器下限 440px：实测播控条本身要 404px，再加左右内边距，440 以下开始裁字。
// · 网格下限 248px：让卡片不被压的理论值是 262（线上卡 230 + 这一列 main 的 p-4 左右 32px），
//   但 lg 那一档整行只有 984 可用，262 会溢出 12px。取 248 让最窄那档装得下，
//   代价只有窗口窄到 1024 且真把网格压到底时，卡片比线上窄 14px。
// · 批注下限 240px：对标那条信息栏约 360px。
// · 并排从 lg（1024）起：288 + 248 + 2 + 440 = 978，装得进 1024 减掉容器左右留白的 984。
// · 批注那条要 288 + 248 + 2 + 440 + 2 + 240 = 1220，lg 那 984 装不下，所以它从 xl（1280，容器 1240）
//   才收成第四列；1024–1279 期间它横跨整行压在播放器下面（面板自己带 lg:col-span-4 / xl:col-span-1 换形）。
// · 只开批注不开播放器时，行里根本没有播放器那一列，模板直接是「侧栏 | 网格 | 2 | 批注」，
//   从 lg 就并排：288 + 248 + 2 + 240 = 778，比播放器那一档还宽松。
// · 未拖之前的默认：不是一律三等分，而是按他浏览器里拖到手感对了的那一屏定的固定份额 ——
//   在「100% - 侧栏 - 两枚把手」这条 room 里，播放器拿 36%、批注拿 20%，素材网格拿剩下的 44%。
//   份额只乘 room，与「开着几块」无关，所以关一块面板不许改变留下来的那一块（同上一条）。
//   出处：他 2560 宽那一屏的窗口截图实测三列 = 网格 556 : 播放器 454 : 批注 246（截图像素，
//   比例与缩放无关）→ 0.443 / 0.361 / 0.196，取整成 0.44 / 0.36 / 0.20。
// · 实测（一次性几何探针 + dev 编译出的真 CSS，1024/1280/1484/1920/2560 五档 × 未拖 / 拖到 560+280 两套变量）：
//   任何一档都不许出现正的溢出，素材网格恒 ≥248，且关掉任一块面板另一块的宽度和都开着时一致。
// · 窄于 lg 没有并排余量，两块面板通栏压在素材网格下面。
const SHELL_TRACK_MIN = { grid: 248, player: 440, comments: 240 } as const
// 未拖之前各拿 room 的几成（见上条出处）。窗口窄到份额低于下限时，下限优先。
const SHELL_PANE_SHARE = { player: 0.36, comments: 0.2 } as const
const SHELL_COL_WIDTHS_KEY = 'vitransfer-admin-project-shell-cols'

// 类名必须整串字面量写死：Tailwind 只扫源码，运行时拼出来的 class 扫不到（实测 `${'6px'}` 一插值，
// 那两条模板就直接从 CSS 里消失）。
const SHELL_GRID_COLS = {
  withSidebar: {
    plain: 'lg:grid-cols-[var(--studio-sidebar-track-width)_var(--shell-grid)]',
    player: 'lg:grid-cols-[var(--studio-sidebar-track-width)_var(--shell-grid)_2px_var(--shell-player)]',
    comments: 'lg:grid-cols-[var(--studio-sidebar-track-width)_var(--shell-grid)_2px_var(--shell-comments)]',
    both: 'lg:grid-cols-[var(--studio-sidebar-track-width)_var(--shell-grid)_2px_var(--shell-player)] xl:grid-cols-[var(--studio-sidebar-track-width)_var(--shell-grid)_2px_var(--shell-player)_2px_var(--shell-comments)]',
  },
  collapsed: {
    plain: 'lg:grid-cols-[var(--shell-grid)]',
    player: 'lg:grid-cols-[var(--shell-grid)_2px_var(--shell-player)]',
    comments: 'lg:grid-cols-[var(--shell-grid)_2px_var(--shell-comments)]',
    both: 'lg:grid-cols-[var(--shell-grid)_2px_var(--shell-player)] xl:grid-cols-[var(--shell-grid)_2px_var(--shell-player)_2px_var(--shell-comments)]',
  },
} as const

// 面板定宽的钳位：下限永远优先（窗口窄到真装不下时宁可拖不动，也不许把面板压到下限以下）。
function clampPaneWidth(px: number, minPx: number, maxPx: number): number {
  return Math.round(Math.min(Math.max(px, minPx), Math.max(minPx, maxPx)))
}

// 对标的「分离器」：每枚管它右边那一块面板的宽度（左边那枚管播放器，只开批注时管批注栏；
// 右边那枚管播放器与批注栏之间的边界），素材网格永远是吸收余量的那一条，所以整行始终铺满、不会溢出。
// value 是这一列当前的 px 定宽，未拖之前没有定值，就不报 aria-valuenow。
// 双击/方向键 Home 复位成默认宽度（和 Frame.io 一样没有把手外观，靠 hover 变主色提示可拖）。
function ShellColumnSeparator({ label, value, onDrag, onReset, className }: {
  label: string
  value: number | null
  onDrag: (deltaPx: number) => void
  onReset: () => void
  className: string
}) {
  const anchorRef = useRef<number | null>(null)
  const release = (event: React.PointerEvent<HTMLDivElement>) => {
    anchorRef.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    document.documentElement.style.cursor = ''
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value ?? undefined}
      tabIndex={0}
      className={`group relative hidden cursor-col-resize touch-none focus-visible:outline-none ${className}`}
      onPointerDown={(event) => {
        event.preventDefault()
        anchorRef.current = event.clientX
        event.currentTarget.setPointerCapture(event.pointerId)
        document.documentElement.style.cursor = 'col-resize'
      }}
      onPointerMove={(event) => {
        if (anchorRef.current === null) return
        onDrag(event.clientX - anchorRef.current)
        anchorRef.current = event.clientX
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') onDrag(-16)
        else if (event.key === 'ArrowRight') onDrag(16)
        else if (event.key === 'Home') onReset()
        else return
        event.preventDefault()
      }}
    >
      {/* 静止时这一轨什么都不画：2px 轨道让画布（--background）透出来，两侧的白色栏面之间就是
          对标实测的那条缝（next.frame.io 三处边界都是 2 CSS px 的 #ECEDF4）。hover／键盘聚焦时才在
          缝正中亮起主色，作为「这里可拖」的提示。轨道只有 2px 太窄抓不住，所以垫一枚透明的
          加宽层把命中区撑到 6px（左右各溢出 2px），拖动的手感和改窄之前一样。 */}
      <span aria-hidden className="absolute inset-y-0 -left-[2px] -right-[2px]" />
      <span className="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-transparent transition-colors group-hover:bg-primary group-focus-visible:bg-primary" />
      <span className="absolute inset-y-0 left-1/2 w-full -translate-x-1/2 bg-primary/15 opacity-0 group-focus-visible:opacity-100" />
    </div>
  )
}


const COMMON_ASPECT_RATIOS = [
  { label: '1:1', value: 1 },
  { label: '4:3', value: 4 / 3 },
  { label: '3:4', value: 3 / 4 },
  { label: '16:9', value: 16 / 9 },
  { label: '9:16', value: 9 / 16 },
  { label: '21:9', value: 21 / 9 },
  { label: '9:21', value: 9 / 21 },
]

function triggerBrowserDownload(url: string) {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
}

function formatFileSize(value: string | number | null | undefined): string {
  const bytes = Number(value)
  if (!Number.isFinite(bytes) || bytes < 0) return '-'
  if (bytes === 0) return '0 B'

  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const size = bytes / Math.pow(1024, unitIndex)
  return `${size >= 100 || unitIndex === 0 ? size.toFixed(0) : size.toFixed(2)} ${units[unitIndex]}`
}

function greatestCommonDivisor(a: number, b: number): number {
  let x = Math.abs(Math.round(a))
  let y = Math.abs(Math.round(b))
  while (y > 0) {
    const remainder = x % y
    x = y
    y = remainder
  }
  return x || 1
}

function formatAspectRatio(width: number | null | undefined, height: number | null | undefined): string {
  if (!width || !height || width <= 0 || height <= 0) return '-'
  const ratio = width / height
  const commonRatio = COMMON_ASPECT_RATIOS.find((candidate) =>
    Math.abs(ratio - candidate.value) / candidate.value <= 0.03
  )
  if (commonRatio) return commonRatio.label

  const divisor = greatestCommonDivisor(width, height)
  return `${Math.round(width) / divisor}:${Math.round(height) / divisor}`
}

function getFileExtension(fileName: string | null | undefined): string {
  const extension = fileName?.split('.').pop()
  return extension && extension !== fileName ? extension.toUpperCase() : '-'
}

function isImageFile(fileType: string | null | undefined, fileName: string | null | undefined): boolean {
  if (fileType?.toLowerCase().startsWith('image/')) return true
  return /\.(jpe?g|png|gif|webp|bmp|tiff?|heic|avif)$/i.test(fileName || '')
}

function countVideoComments(comments: any[], videoId: string): number {
  const countTree = (comment: any): number => 1 + (comment.replies || []).reduce(
    (total: number, reply: any) => total + countTree(reply),
    0
  )
  return comments
    .filter((comment: any) => comment.videoId === videoId)
    .reduce((total: number, comment: any) => total + countTree(comment), 0)
}

/**
 * 项目页那一层浮栏只有两种：设置窗（记着要落在哪一节）与成员窗。
 * 共用一枚状态＝互斥是结构来的，不用两处 setState 互相记得关掉对方。
 */
type ProjectOverlayState = { kind: 'settings'; section: ProjectSettingsSection } | { kind: 'members' } | null

/**
 * 团队状态胶囊，形照 frame.io 顶栏那组（用户截图实测）：琥珀金实底（#EFB402）+ 深色字
 * 「✦ 团队 · 套餐状态」，右侧一枚灰字状态，悬停弹出白色气泡卡（居中标题 + 说明 + 右上角关闭）。
 * 状态只有两档——已停用／长期有效：内测不限时，而且现在没有任何界面写得到到期日，
 * 报倒计时就等于报一个谁也改不了的旧日期。停用那一档灰字标红。
 */
function TeamExpiryText() {
  const [state, setState] = useState<{ plan: string; days: string; danger: boolean; tipTitle: string; tipBody: string } | null>(null)
  const [giftInfo, setGiftInfo] = useState<TeamGiftInfo>()
  const revision = useBetaGiftBoundary(giftInfo)
  const [tipOpen, setTipOpen] = useState(false)
  const tipPresence = usePresence(tipOpen, 140)

  useEffect(() => {
    let cancelled = false
    apiFetch('/api/team-center', { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) return
      const data = await response.json()
      const team = (data.teams || []).find((item: any) => item.team.id === data.activeTeamId) || data.teams?.[0]
      if (!team || cancelled) return
      const current = team.team
      const disabled = current.status === 'DISABLED'
      const isEnterprise = Boolean(current.entitlements?.isEnterprise)
      const hasLegacy = Boolean(current.entitlements?.hasLegacyEntitlement)
      const creator = current.entitlements?.displayPlan === 'CREATOR'
      setGiftInfo(current.entitlements)
      const planLabel = disabled ? '已停用' : isEnterprise ? '企业版' : creator ? '创作者版' : '免费版'
      const statusText = disabled ? '已停用' : hasLegacy && !creator && !isEnterprise
        ? '原内测权益已保留' : planPeriod(current.entitlements)
      const tipTitle = disabled ? '团队已停用' : creator ? '创作者版团队' : isEnterprise ? '企业版团队' : hasLegacy ? '免费版（原内测权益已保留）' : '免费版团队'
      const tipBody = disabled
        ? '团队已被平台停用，请联系平台管理员。'
        : isEnterprise
          ? '已开通企业版，支持 1080P 与原画质审阅、下载及内部评论。'
          : hasLegacy
            ? '存量老团队已保留原有高清/原画质审阅、下载与内部评论权益。'
            : creator ? '支持 720P 审阅、画面批注、分享审阅和外部文件收录。' : '免费版支持 720P 逐帧审阅与公开评论；如需 1080P、原画质、下载或内部评论，可联系客服开通企业版。'
      if (!cancelled) setState({
        plan: planLabel,
        days: statusText,
        danger: disabled,
        tipTitle,
        tipBody,
      })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [revision])

  if (!state) return null
  const { tipTitle, tipBody } = state
  return (
    <span className="relative flex shrink-0 items-center gap-2">
      <span
        className="inline-flex cursor-default items-center gap-1.5 rounded-full bg-[#eeb400] px-2.5 py-1 text-xs font-medium text-[#191b29]"
        onMouseEnter={() => setTipOpen(true)}
        onMouseLeave={() => setTipOpen(false)}
      >
        {/* 四角星 ✦，fill 实心，同 frame.io */}
        <svg viewBox="0 0 24 24" className="h-3 w-3" fill="currentColor" aria-hidden="true">
          <path d="M12 1.5c.75 5.9 4.6 9.75 10.5 10.5-5.9.75-9.75 4.6-10.5 10.5-.75-5.9-4.6-9.75-10.5-10.5C7.4 11.25 11.25 7.4 12 1.5Z" />
        </svg>
        团队
        <span className="opacity-60">•</span>
        {state.plan}
      </span>
      <span className={`text-xs ${state.danger ? 'font-medium text-destructive' : 'text-muted-foreground'}`}>{state.days}</span>
      {tipPresence.mounted && (
        <div
          data-state={tipPresence.state}
          data-side="bottom"
          aria-hidden={!tipOpen || undefined}
          inert={!tipOpen || undefined}
          className={cn(
            motion.surface,
            motion.anchored,
            'absolute left-1/2 top-full z-50 mt-2 w-72 -translate-x-1/2 origin-top rounded-xl bg-popover p-4 text-center shadow-lg',
          )}
        >
          <button
            type="button"
            aria-label="关闭"
            className="absolute right-3 top-3 text-muted-foreground transition-colors hover:text-foreground"
            onClick={() => setTipOpen(false)}
          >
            <X className="h-4 w-4" />
          </button>
          <p className="text-sm font-semibold">{tipTitle}</p>
          <p className="mt-1.5 text-sm leading-6 text-muted-foreground">{tipBody}</p>
        </div>
      )}
    </span>
  )
}

export default function ProjectPage() {
  const id = useParams<{ id: string }>()?.id
  return id ? <ProjectWorkspace key={id} id={id} /> : null
}

const EMPTY_PROJECT_COMMENTS: any[] = []

function ProjectWorkspace({ id }: { id: string }) {
  const t = useTranslations('projects')
  const tc = useTranslations('common')
  const tu = useTranslations('videoUi')
  // The 版本信息 panel reuses the video-version strings, which live in `videos`.
  const tv = useTranslations('videos')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { user, canAccessProtectedContent } = useAuth()
  const activeTeam = user?.teams?.find((item) => item.team.id === getActiveTeamId()) || user?.teams?.[0]
  const activeTeamName = activeTeam?.team.name

  useEffect(() => {
    document.documentElement.classList.add('project-workspace-scroll-lock')
    return () => document.documentElement.classList.remove('project-workspace-scroll-lock')
  }, [])

  const [project, setProject] = useState<any>(null)
  const [downloadLimit, setDownloadLimit] = useState<DownloadSelection | null>(null)
  useStudioTitle(canAccessProtectedContent ? project?.title : undefined)
  const [loading, setLoading] = useState(true)
  const showSkeleton = !canAccessProtectedContent || (loading && !project)
  const [comments, setComments] = useState<any[] | null>(null)
  const projectComments = comments ?? EMPTY_PROJECT_COMMENTS
  const requestGeneration = useRef({ project: 0, comments: 0 })
  const [loadError, setLoadError] = useState<string | null>(null)
  const [videoViewMode, setVideoViewMode] = useState<'list' | 'grid'>('grid')
  const [videoDisplay, setVideoDisplay] = useState<VideoDisplayPrefs>(() => loadVideoDisplayPrefs())
  const [videoSort, setVideoSort] = useState<VideoSortPrefs>(() => loadVideoSortPrefs())
  const [videoQuery, setVideoQuery] = useState('')
  const [videoSearchOpen, setVideoSearchOpen] = useState(false)
  const [videoStatuses, setVideoStatuses] = useState<Set<VideoReviewStatus>>(new Set())
  const photoText = useTranslations('photoReview')
  const [photoAlbumId, setPhotoAlbumId] = useState<string | null>(searchParams?.get('photoAlbum') ?? null)
  const [photoAlbumName, setPhotoAlbumName] = useState('')
  const [photoAlbums, setPhotoAlbums] = useState<PhotoAlbumRecord[]>([])
  const [photoViewer, setPhotoViewer] = useState(false)
  const [photoComments, setPhotoComments] = useState(false)
  const [photoInspector, setPhotoInspector] = useState(false)
  const openPhotoViewer = useCallback(() => setPhotoViewer(true), [])
  const changePhotoAlbum = useCallback((albumId: string | null, name?: string) => {
    setPhotoAlbumId(albumId)
    setPhotoAlbumName(name ?? '')
  }, [])
  const [activeWorkspace, setActiveWorkspace] = useState<'videos' | 'documents' | 'photos' | 'uploads' | 'shares' | 'trash'>('videos')
  const [docsResetKey, setDocsResetKey] = useState(0)
  const [photoCounts, setPhotoCounts] = useState<{ albums: number; photos: number } | null>(null)
  const [uploadsCount, setUploadsCount] = useState<number | null>(null)
  const [collectionRefreshKey, setCollectionRefreshKey] = useState(0)
  const [recycleBinCount, setRecycleBinCount] = useState<number | null>(null)
  const [sharesCount, setSharesCount] = useState<number | null>(null)
  const [recycleBinRefreshKey, setRecycleBinRefreshKey] = useState(0)
  const [workspaceRefreshKey, setWorkspaceRefreshKey] = useState(0)
  const [workspaceRefreshing, setWorkspaceRefreshing] = useState(false)
  const [uploadRequestKey, setUploadRequestKey] = useState(0)
  const [uploadRequestFiles, setUploadRequestFiles] = useState<File[] | undefined>(undefined)
  const [uploadRequestFolderId, setUploadRequestFolderId] = useState<string | null>(null)
  const folderUploadInputRef = useRef<HTMLInputElement>(null)
  const [selectedVideoGroupName, setSelectedVideoGroupName] = useState<string | null>(null)
  // 右上角那对面板开关：整块项目侧栏、侧栏下半的信息区（项目信息 / 版本信息）。
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [infoAreaCollapsed, setInfoAreaCollapsed] = useState(false)
  // 页内播放器面板：显隐是一个开关，播放令牌在这个页里现签（审片页的取令牌管线在它自己的页面里，不搬过来）。
  const [reviewPaneVisible, setReviewPaneVisible] = useState(false)
  const [reviewCommentsVisible, setReviewCommentsVisible] = useState(false)
  // 两块面板各自的 px 定宽（null = 未拖过，用窗口三等分算）。素材网格不存：它永远是吸收余量的弹性列。
  const [shellCols, setShellCols] = useState<{ player: number | null; comments: number | null }>({ player: null, comments: null })
  const shellGridRef = useRef<HTMLDivElement | null>(null)
  const [reviewStreams, setReviewStreams] = useState<any[]>([])
  const [reviewStreamStatus, setReviewStreamStatus] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [reviewStreamAttempt, setReviewStreamAttempt] = useState(0)
  const reviewTokenCacheRef = useRef(new Map<string, { token: string; mintedAt: number }>())
  const reviewStreamSignatureRef = useRef('')
  const [rollbackTarget, setRollbackTarget] = useState<any | null>(null)
  const retainedRollbackTarget = useRetainedValue(rollbackTarget, 150)
  const [rollingBackVideoId, setRollingBackVideoId] = useState<string | null>(null)
  const [rollbackError, setRollbackError] = useState('')
  const [deletingVersionId, setDeletingVersionId] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const workspaceRef = useRef<HTMLElement | null>(null)
  const photoActionsRef = useRef<PhotoWorkspaceActions>(null)
  const selectionBarHostRef = useRef<HTMLDivElement | null>(null)
  const contextMenuRef = useRef<HTMLDivElement | null>(null)

  const closeContextMenu = (restoreFocus = true) => {
    setContextMenuOpen(false)
    if (restoreFocus) document.getElementById('review-workspace')?.focus()
  }

  const handleContextMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return

    event.preventDefault()
    const menu = contextMenuRef.current
    if (!menu) return
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], button, a')]
      .filter((el) => !el.hasAttribute('disabled') && !el.closest('[hidden]'))
    if (items.length === 0) return

    const current = items.indexOf(document.activeElement as HTMLElement)
    let next = 0
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
    else if (event.key === 'ArrowUp') next = current <= 0 ? items.length - 1 : current - 1
    else if (event.key === 'End') next = items.length - 1
    items[next]?.focus()
  }

  useEffect(() => {
    const workspace = workspaceRef.current
    const host = selectionBarHostRef.current
    if (!workspace || !host) return
    const update = () => {
      if (window.innerWidth < 1024) {
        host.style.left = '0px'
        host.style.width = '100vw'
        host.style.bottom = '0px'
        return
      }
      const rect = workspace.getBoundingClientRect()
      host.style.left = `${rect.left}px`
      host.style.width = `${rect.width}px`
      host.style.bottom = `${Math.max(0, window.innerHeight - rect.bottom)}px`
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(workspace)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [loading, showSkeleton, activeWorkspace, project?.id, sidebarCollapsed, infoAreaCollapsed, reviewPaneVisible, reviewCommentsVisible, shellCols.player, shellCols.comments])
  // 项目设置与项目成员不再是另一条路由：null＝没开，开了记着开的是哪一扇、设置窗要落在哪一节。
  const [overlay, setOverlay] = useState<ProjectOverlayState>(null)
  const retainedOverlay = useRetainedValue(overlay, 150)
  const openSettings = (section: ProjectSettingsSection) => setOverlay({ kind: 'settings', section })
  const openMembers = () => setOverlay({ kind: 'members' })
  const closeOverlay = () => setOverlay(null)
  const [projectFolders, setProjectFolders] = useState<Array<{ id: string; name: string; createdAt?: string; _count?: { videos: number } }>>([])
  const [folderSectionCollapsed, setFolderSectionCollapsed] = useState(false)
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(() => new Set())
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)

  useEffect(() => {
    setSelectedFolderIds(new Set())
  }, [id, activeFolderId, activeWorkspace, videoDisplay.flattenFolders])

  useEffect(() => {
    const validIds = new Set(projectFolders.map((folder) => folder.id))
    setSelectedFolderIds((current) => {
      if (current.size === 0) return current
      const next = new Set([...current].filter((folderId) => validIds.has(folderId)))
      return next.size === current.size ? current : next
    })
  }, [projectFolders])
  const [folderMenu, setFolderMenu] = useState<{ id: string } | null>(null)
  const [folderMenuOpen, setFolderMenuOpen] = useState(false)
  const [folderShareMenuId, setFolderShareMenuId] = useState<string | null>(null)
  const retainedFolderShareId = useRetainedValue(folderShareMenuId, 120)
  const folderMenuRef = useRef<HTMLDivElement | null>(null)
  const folderMenuTriggerRef = useRef<HTMLButtonElement | null>(null)
  const folderShareSubmenuRef = useRef<HTMLDivElement | null>(null)
  useSubmenuClamp(folderShareSubmenuRef, folderShareMenuId !== null, 'right')

  const closeFolderMenu = (restoreFocus = true) => {
    setFolderMenuOpen(false)
    setFolderShareMenuId(null)
    if (restoreFocus) requestAnimationFrame(() => folderMenuTriggerRef.current?.focus())
    // Keep the measured position until the exit animation has finished.
    window.setTimeout(() => setFolderMenu(null), 160)
  }

  const focusFolderShareMenu = (afterRender = false) => {
    const run = () => {
      folderMenuRef.current
        ?.querySelector<HTMLElement>('[data-submenu-panel="folder-share"]')
        ?.querySelector<HTMLElement>('[role="menuitem"], button')
        ?.focus()
    }
    if (afterRender) requestAnimationFrame(() => requestAnimationFrame(run))
    else run()
  }

  const handleFolderMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') {
      const active = document.activeElement as HTMLElement | null
      if (active?.getAttribute('data-submenu-trigger') === 'folder-share') {
        event.preventDefault()
        if (folderShareMenuId === folderMenu?.id) focusFolderShareMenu()
        else { setFolderShareMenuId(folderMenu?.id ?? null); focusFolderShareMenu(true) }
      }
      return
    }
    if (event.key === 'ArrowLeft') {
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('[data-submenu-panel="folder-share"]')) {
        event.preventDefault()
        setFolderShareMenuId(null)
        folderMenuRef.current?.querySelector<HTMLElement>('[data-submenu-trigger="folder-share"]')?.focus()
      }
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return

    event.preventDefault()
    const menu = folderMenuRef.current
    if (!menu) return
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], button')]
      .filter((el) => el.closest('[role="menu"]') === menu && !el.hasAttribute('disabled'))
    if (items.length === 0) return

    const current = items.indexOf(document.activeElement as HTMLElement)
    let next = 0
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
    else if (event.key === 'ArrowUp') next = current <= 0 ? items.length - 1 : current - 1
    else if (event.key === 'End') next = items.length - 1
    items[next]?.focus()
  }
  const [shareDialog, setShareDialog] = useState<{ preset: SharePreset; target: ShareTarget; mode?: 'create' | 'copy' } | null>(null)
  const retainedShareDialog = useRetainedValue(shareDialog, 150)
  const [copiedFolderId, setCopiedFolderId] = useState<string | null>(null)
  const [folderDropTargetId, setFolderDropTargetId] = useState<string | null | undefined>(undefined)
  const [folderCoverUrls, setFolderCoverUrls] = useState<Record<string, string[]>>({})

  const handlePhotoCounts = useCallback((albumCount: number, photoCount: number) => {
    setPhotoCounts({ albums: albumCount, photos: photoCount })
  }, [])

  const handleUploadsCount = useCallback((count: number) => {
    setUploadsCount(count)
  }, [])

  useEffect(() => {
    // Keep the measured anchor until the close animation ends. Clearing it while
    // the menu is still mounted makes a fixed-position portal fall back to the
    // viewport's static position (top-left) for a frame.
    const closeMenu = () => { setContextMenuOpen(false); setFolderMenu(null); setFolderShareMenuId(null) }
    window.addEventListener('click', closeMenu)
    return () => window.removeEventListener('click', closeMenu)
  }, [id])

  // Restore viewer preferences across projects. The workspace itself is not
  // restored: opening a project from the center always starts on videos.
  useEffect(() => {
    const requestedWorkspace = searchParams?.get('workspace')
    if (requestedWorkspace === 'videos' || requestedWorkspace === 'documents' || requestedWorkspace === 'photos' || requestedWorkspace === 'uploads' || requestedWorkspace === 'shares' || requestedWorkspace === 'trash') {
      setActiveWorkspace(requestedWorkspace)
      return
    }
    setActiveWorkspace('videos')
    try {
      const savedVideoView = localStorage.getItem(VIDEO_VIEW_MODE_KEY)
      if (savedVideoView === 'list' || savedVideoView === 'grid') setVideoViewMode(savedVideoView)
      setSidebarCollapsed(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1')
      setInfoAreaCollapsed(localStorage.getItem(INFO_AREA_COLLAPSED_KEY) === '1')
      setReviewPaneVisible(localStorage.getItem(REVIEW_PANE_KEY) === '1')
      setReviewCommentsVisible(localStorage.getItem(REVIEW_COMMENTS_PANE_KEY) === '1')
      const savedShellCols = JSON.parse(localStorage.getItem(SHELL_COL_WIDTHS_KEY) || 'null')
      // 旧格式里存的 grid 直接忽略：素材网格不再冻宽。
      setShellCols({
        player: Number.isFinite(savedShellCols?.player) ? savedShellCols.player : null,
        comments: Number.isFinite(savedShellCols?.comments) ? savedShellCols.comments : null,
      })
    } catch {}
  }, [searchParams])

  // Navigating between projects reuses this component, so a folder left open in
  // the previous project filtered the new project down to an empty grid.
  useEffect(() => {
    setActiveFolderId(null)
  }, [id])

  useEffect(() => {
    const requestedFolder = searchParams?.get('folder') || null
    if (!requestedFolder) {
      setActiveFolderId(null)
      return
    }
    if (projectFolders.some((folder) => folder.id === requestedFolder)) {
      setActiveFolderId(requestedFolder)
    } else if (!loading) {
      setActiveFolderId(null)
    }
  }, [loading, projectFolders, searchParams])

  const selectFolder = useCallback((nextFolderId: string | null) => {
    setActiveFolderId(nextFolderId)
    setFolderDropTargetId(undefined)
    const nextParams = new URLSearchParams(searchParams?.toString() || '')
    nextParams.set('workspace', 'videos')
    if (nextFolderId) nextParams.set('folder', nextFolderId)
    else nextParams.delete('folder')
    window.history.pushState(null, '', `?${nextParams.toString()}`)
  }, [searchParams])

  // 搜索整页那一行跳进来时带 ?asset=：选中它、拉开审阅面板，
  // 动作和窄栏就地选中（railOpenAsset）同一套，只是那枚在同一页里、这枚要换页。
  useEffect(() => {
    const requestedAsset = searchParams?.get('asset')
    if (!requestedAsset) return
    setSelectedVideoGroupName(requestedAsset)
    setReviewPaneVisible(true)
    try { localStorage.setItem(REVIEW_PANE_KEY, '1') } catch {}
  }, [searchParams])

  const changeVideoViewMode = (mode: 'list' | 'grid') => {
    setVideoViewMode(mode)
    try { localStorage.setItem(VIDEO_VIEW_MODE_KEY, mode) } catch {}
  }

  const openVideoUpload = () => {
    setUploadRequestFiles(undefined)
    setUploadRequestFolderId(activeFolderId)
    changeWorkspace('videos')
    setUploadRequestKey((key) => key + 1)
  }

  useEffect(() => { saveVideoDisplayPrefs(videoDisplay) }, [videoDisplay])
  useEffect(() => { saveVideoSortPrefs(videoSort) }, [videoSort])

  const changeWorkspace = (workspace: 'videos' | 'documents' | 'photos' | 'uploads' | 'shares' | 'trash') => {
    setActiveWorkspace(workspace)
    if (workspace === 'documents') setDocsResetKey((value) => value + 1)
    if (workspace === 'trash') setRecycleBinRefreshKey((value) => value + 1)
    if (workspace !== 'videos') setSelectedVideoGroupName(null)
    const nextParams = new URLSearchParams(searchParams?.toString() || '')
    nextParams.set('workspace', workspace)
    window.history.replaceState(null, '', `?${nextParams.toString()}`)
  }

  const toggleReviewPane = () => {
    const next = !reviewPaneVisible
    setReviewPaneVisible(next)
    try { localStorage.setItem(REVIEW_PANE_KEY, next ? '1' : '0') } catch {}
  }

  const toggleReviewCommentsPane = () => {
    const next = !reviewCommentsVisible
    setReviewCommentsVisible(next)
    try { localStorage.setItem(REVIEW_COMMENTS_PANE_KEY, next ? '1' : '0') } catch {}
  }

  // 版本信息住在侧栏下半区，所以两块面板被收起时点卡片上的「版本信息」会没有反馈：选中素材就把它们拉回来。
  const showVersionInfo = (videoGroup: { name: string; videos: any[] }) => {
    setSelectedVideoGroupName(videoGroup.name)
    if (sidebarCollapsed) {
      setSidebarCollapsed(false)
      try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '0') } catch {}
    }
    if (infoAreaCollapsed) {
      setInfoAreaCollapsed(false)
      try { localStorage.setItem(INFO_AREA_COLLAPSED_KEY, '0') } catch {}
    }
  }

  const fetchProjectComments = useCallback(async () => {
    if (!canAccessProtectedContent) return
    const request = ++requestGeneration.current.comments
    try {
      const response = await apiFetch(`/api/comments?projectId=${id}`)
      if (!response.ok) return
      const data = await response.json()
      if (request === requestGeneration.current.comments && Array.isArray(data)) setComments(data)
    } catch (error) {
      logError('Error fetching project comments:', error)
    } finally {
      if (request === requestGeneration.current.comments) setComments(previous => previous ?? EMPTY_PROJECT_COMMENTS)
    }
  }, [canAccessProtectedContent, id])

  const fetchProject = useCallback(async () => {
    if (!canAccessProtectedContent) return
    const request = ++requestGeneration.current.project
    try {
      const response = await apiFetch(`/api/projects/${id}?includeComments=false`)
      if (request !== requestGeneration.current.project) return
      if (!response.ok) {
        if ([401, 403, 404].includes(response.status)) {
          requestGeneration.current.comments++
          setProject(null)
          setComments(null)
        }
        if (response.status === 404) {
          router.push('/studio/projects')
          return
        }
        setLoadError(
          response.status === 403
            ? '当前账号没有权限访问该项目'
            : `项目加载失败（HTTP ${response.status}），请稍后重试`,
        )
        return
      }
      const data = await response.json()
      if (request !== requestGeneration.current.project) return
      setLoadError(null)
      setProject(data)
      setProjectFolders(data.folders || [])
    } catch (error) {
      if (request !== requestGeneration.current.project) return
      logError('Error fetching project:', error)
      setLoadError('项目加载失败，请检查网络或服务状态后重试')
    } finally {
      if (request === requestGeneration.current.project) setLoading(false)
    }
  }, [canAccessProtectedContent, id, router])

  useEffect(() => {
    const generation = requestGeneration.current
    void fetchProject()
    return () => { generation.project++ }
  }, [fetchProject])

  const loadedProjectId = project?.id
  const feedbackHidden = project?.hideFeedback
  useEffect(() => {
    const generation = requestGeneration.current
    if (loadedProjectId && !feedbackHidden) void fetchProjectComments()
    return () => { generation.comments++ }
  }, [loadedProjectId, feedbackHidden, fetchProjectComments])

  // Each workspace block owns its own list fetch, so a refresh remounts them all —
  // otherwise the nav counts and the visible list keep whatever was loaded on mount.
  async function refreshWorkspace() {
    setWorkspaceRefreshing(true)
    try {
      await fetchProject()
      if (!project?.hideFeedback) void fetchProjectComments()
      setWorkspaceRefreshKey((key) => key + 1)
    } finally {
      setWorkspaceRefreshing(false)
    }
  }

  // Polling and comment events hand back a fresh `project` object, so the cover
  // effect keys off the folder/video identity it actually renders. Without this
  // every poll re-mints every cover.
  const folderCoverSignatureRef = useRef('')

  useEffect(() => {
    if (!project?.folders?.length || !project?.videos?.length) {
      setFolderCoverUrls({})
      folderCoverSignatureRef.current = ''
      return
    }

    const folders = project.folders as Array<{ id: string }>
    const videos = project.videos as any[]
    const signature = folders
      .map(folder => `${folder.id}=${videos
        .filter(video => video.folderId === folder.id && video.thumbnailPath)
        .map(video => `${video.name}@${video.version}`)
        .join(',')}`)
      .join('|')
    if (signature === folderCoverSignatureRef.current) return

    let cancelled = false
    const loadFolderCovers = async () => {
      const coverGroups = await Promise.all(folders.map(async folder => {
        const latestByName = new Map<string, any>()
        for (const video of videos) {
          if (video.folderId !== folder.id || !video.thumbnailPath) continue
          const current = latestByName.get(video.name)
          if (!current || Number(video.version || 0) > Number(current.version || 0)) latestByName.set(video.name, video)
        }
        const candidates = [...latestByName.values()].slice(0, 3)
        const urls = await Promise.all(candidates.map(async (video) => {
          try {
            const query = new URLSearchParams({ videoId: video.id, projectId: String(id), quality: 'thumbnail' })
            const response = await apiFetch(`/api/studio/video-token?${query.toString()}`, { cache: 'no-store' })
            if (!response.ok) return null
            const data = await response.json()
            return data.token ? `/api/content/${data.token}` : null
          } catch {
            return null
          }
        }))
        return { folderId: folder.id, urls: urls.filter(Boolean) as string[] }
      }))

      if (cancelled) return
      setFolderCoverUrls(Object.fromEntries(coverGroups.map(group => [group.folderId, group.urls])))
      folderCoverSignatureRef.current = signature
    }
    void loadFolderCovers()
    return () => { cancelled = true }
  }, [id, project?.folders, project?.videos])

  // Listen for immediate updates (approval changes, comment deletes/posts, etc.)
  useEffect(() => {
    const handleUpdate = () => fetchProject()
    const handleCommentDeleted = () => fetchProjectComments()

    const handleCommentPosted = (e: Event) => {
      const customEvent = e as CustomEvent
      if (customEvent.detail?.projectId && customEvent.detail.projectId !== id) return
      if (customEvent.detail?.comments) {
        requestGeneration.current.comments++
        setComments(customEvent.detail.comments)
      } else {
        void fetchProjectComments()
      }
    }

    window.addEventListener('videoApprovalChanged', handleUpdate)
    window.addEventListener('commentDeleted', handleCommentDeleted)
    window.addEventListener('commentPosted', handleCommentPosted as EventListener)

    return () => {
      window.removeEventListener('videoApprovalChanged', handleUpdate)
      window.removeEventListener('commentDeleted', handleCommentDeleted)
      window.removeEventListener('commentPosted', handleCommentPosted as EventListener)
    }
  }, [fetchProject, fetchProjectComments, id])

  // 窄栏搜索面板点到本项目某条素材时走这里：素材的选中态住在本页，事件总线是仓库现成的写法。
  // 行为和点素材卡一致（changeWorkspace / showVersionInfo），只是多切一次文件夹——
  // 素材可能不在当前文件夹里，不切过去选中了也筛不出来、面板是空的。
  useEffect(() => {
    const handleOpenAsset = (event: Event) => {
      const detail = (event as CustomEvent<{ name?: string; folderId?: string | null }>).detail
      if (!detail?.name) return
      setActiveWorkspace('videos')
      const params = new URLSearchParams(window.location.search)
      params.set('workspace', 'videos')
      if (detail.folderId) params.set('folder', detail.folderId)
      else params.delete('folder')
      router.replace(`/studio/projects/${id}?${params.toString()}`, { scroll: false })
      setActiveFolderId(detail.folderId ?? null)
      setSelectedVideoGroupName(detail.name)
      if (sidebarCollapsed) {
        setSidebarCollapsed(false)
        try { localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '0') } catch {}
      }
      if (infoAreaCollapsed) {
        setInfoAreaCollapsed(false)
        try { localStorage.setItem(INFO_AREA_COLLAPSED_KEY, '0') } catch {}
      }
      setReviewPaneVisible(true)
      try { localStorage.setItem(REVIEW_PANE_KEY, '1') } catch {}
    }
    window.addEventListener('railOpenAsset', handleOpenAsset as EventListener)
    return () => window.removeEventListener('railOpenAsset', handleOpenAsset as EventListener)
  }, [id, router, sidebarCollapsed, infoAreaCollapsed])

  // Auto-refresh when videos are processing to show real-time progress
  // Centralized polling to prevent duplicate network requests
  useEffect(() => {
    if (!project?.videos) return

    // Check if any videos are currently processing. The background 1080 MP4
    // starts after the main video is READY, so the review page must keep
    // polling while local1080Status is PENDING/PROCESSING or the quality menu
    // would never see it flip to READY without a manual reload.
    const hasProcessingVideos = project.videos.some(
      (video: any) =>
        video.status === 'PROCESSING' ||
        video.status === 'UPLOADING' ||
        video.local1080Status === 'PENDING' ||
        video.local1080Status === 'PROCESSING'
    )

    if (hasProcessingVideos) {
      // Poll every 5 seconds while videos are processing (reduced from 3s to reduce load)
      const interval = setInterval(() => {
        fetchProject()
      }, 5000)

      return () => clearInterval(interval)
    }
  }, [project?.videos, fetchProject])

  // The video grid and its effects key off these arrays, so their identities
  // have to survive unrelated re-renders (a poll replaces `project` with a new
  // object on every tick).
  const workspaceVideos = useMemo(() => {
    const videos = (project?.videos as any[] | undefined) || []
    return videos.filter((video: any) =>
      !(video.status === 'PROCESSING' && video.sourceUpload?.id)
      && (activeFolderId
        ? video.folderId === activeFolderId
        : (videoDisplay.flattenFolders ? true : !video.folderId))
    )
  }, [project?.videos, activeFolderId, videoDisplay.flattenFolders])

  const overwriteTargets = useMemo(
    () => getOverwriteTargets(project?.videos ?? [], projectFolders, project?.versionHistory),
    [project?.videos, projectFolders, project?.versionHistory],
  )

  const totalProjectVideoCount = useMemo(() => {
    const videos = (project?.videos as any[] | undefined) || []
    return new Set(
      videos
        .filter((video: any) => !(video.status === 'PROCESSING' && video.sourceUpload?.id))
        .map((video: any) => video.name)
    ).size
  }, [project?.videos])

  const breadcrumbFolders = useMemo(() => {
    const videos = (project?.videos as any[] | undefined) || []
    const namesByFolder = new Map<string, Set<string>>()
    for (const video of videos) {
      if (!video?.folderId || (video.status === 'PROCESSING' && video.sourceUpload?.id)) continue
      let names = namesByFolder.get(video.folderId)
      if (!names) {
        names = new Set<string>()
        namesByFolder.set(video.folderId, names)
      }
      names.add(video.name)
    }
    return projectFolders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      count: namesByFolder.get(folder.id)?.size ?? 0,
    }))
  }, [project?.videos, projectFolders])

  const folderCountsById = useMemo(
    () => new Map(breadcrumbFolders.map((folder) => [folder.id, folder.count])),
    [breadcrumbFolders]
  )

  const activeFolder = useMemo(
    () => activeWorkspace === 'videos' && activeFolderId
      ? breadcrumbFolders.find((folder) => folder.id === activeFolderId) ?? null
      : null,
    [activeFolderId, activeWorkspace, breadcrumbFolders]
  )

  const videoGroupNames = useMemo(
    () => Array.from(new Set(workspaceVideos.map((v: any) => v.name))) as string[],
    [workspaceVideos]
  )

  const latestVideoByGroup = useMemo(() => {
    const latest = new Map<string, any>()
    for (const video of workspaceVideos as any[]) {
      const current = latest.get(video.name)
      if (!current || Number(video.version || 0) > Number(current.version || 0)) latest.set(video.name, video)
    }
    return latest
  }, [workspaceVideos])

  const statusFilterActive = videoStatuses.size > 0 && videoStatuses.size < VIDEO_REVIEW_STATUS_OPTIONS.length
  const videoFiltersActive = videoQuery.trim().length > 0 || statusFilterActive

  const visibleGroupNames = useMemo(() => {
    const query = videoQuery.trim().toLowerCase()
    return videoGroupNames.filter((name) => {
      if (query && !name.toLowerCase().includes(query)) return false
      if (statusFilterActive) {
        const status = getEffectiveVideoReviewStatus(latestVideoByGroup.get(name))
        if (!status || !videoStatuses.has(status)) return false
      }
      return true
    })
  }, [latestVideoByGroup, statusFilterActive, videoGroupNames, videoQuery, videoStatuses])

  const visibleGroupSet = useMemo(() => new Set(visibleGroupNames), [visibleGroupNames])
  const visibleWorkspaceVideos = useMemo(
    () => workspaceVideos.filter((video: any) => visibleGroupSet.has(video.name)),
    [visibleGroupSet, workspaceVideos]
  )

  // 播放器只吃选中素材的 READY 版本：一次点卡签一份，不铺满整项目（令牌有分钟级有效期，也有签发配额）。
  const reviewVersions = useMemo(() => {
    if (!selectedVideoGroupName) return [] as any[]
    return workspaceVideos
      .filter((video: any) => video.name === selectedVideoGroupName && video.status === 'READY')
      .sort((a: any, b: any) => b.version - a.version)
  }, [workspaceVideos, selectedVideoGroupName])

  // 重签发要认得出是哪一条流死了，但回调本身得保持稳定，所以版本表另存一份 ref。
  const reviewVersionsRef = useRef<any[]>([])
  useEffect(() => {
    reviewVersionsRef.current = reviewVersions
  }, [reviewVersions])

  const mintReviewToken = useCallback(async (videoId: string, quality: import('@/lib/hls-lease').StreamKind, force = false): Promise<string> => {
    const cacheKey = `${videoId}:${quality}`
    const cached = reviewTokenCacheRef.current.get(cacheKey)
    if (!force && cached && Date.now() - cached.mintedAt < REVIEW_STREAM_TTL_MS) return cached.token

    const query = new URLSearchParams({ videoId, projectId: String(id), quality })
    if (force) query.set('force', '1')
    const response = await apiFetch(`/api/studio/video-token?${query.toString()}`, { cache: 'no-store' })
    if (!response.ok) throw new Error('Failed to mint playback token')
    const data = await response.json()
    if (!data.token) throw new Error('Missing playback token')
    reviewTokenCacheRef.current.set(cacheKey, { token: data.token, mintedAt: Date.now() })
    return data.token as string
  }, [id])

  const reviewPaneMounted = (reviewPaneVisible && activeWorkspace === 'videos') || (photoViewer && activeWorkspace === 'photos')
  // 批注这条竖栏自己成立，不需要播放器陪着。但评论要挂在带帧号的时间码上，所以仍然要求
  // 当前工作区真的有素材（照片/上传/分享/回收站里没有可批的线程），且项目开着「接受反馈」。
  const reviewCommentsMounted = !project?.hideFeedback && ((reviewCommentsVisible && activeWorkspace === 'videos') || (photoComments && activeWorkspace === 'photos'))

  // 宽屏列模板：四档状态各一套，见文件头 SHELL_GRID_COLS 的注释。
  const shellGridCols = (sidebarCollapsed ? SHELL_GRID_COLS.collapsed : SHELL_GRID_COLS.withSidebar)[
    reviewCommentsMounted ? (reviewPaneMounted ? 'both' : 'comments') : reviewPaneMounted ? 'player' : 'plain'
  ]

  // 面板列宽是定宽：拖过 = 拖出来的 px，没拖过 = room 的固定份额（见文件头「未拖之前的默认」那条）。
  // 拖动第一次动手时先读真实渲染出来的列宽当基准 —— 未拖之前那个值只有浏览器算得出来。
  const measureShellPanes = useCallback(() => {
    const el = shellGridRef.current
    if (!el) return null
    const tracks = getComputedStyle(el).gridTemplateColumns.split(' ').map((value) => parseFloat(value))
    const gridIdx = sidebarCollapsed ? 0 : 1
    // 轨道顺序：[288 侧栏] 网格 2 [播放器 2 [批注]]。读不到那一枚 = 它不在这一行里
    //（1024–1279 期间批注横跨整行压在播放器下面），记 null 让调用方按「不在这一行」处理。
    const at = (index: number) => (Number.isFinite(tracks[index]) ? tracks[index] : null)
    if (!reviewPaneMounted) return { player: null, comments: at(gridIdx + 2) }
    return { player: at(gridIdx + 2), comments: reviewCommentsMounted ? at(gridIdx + 4) : null }
  }, [sidebarCollapsed, reviewPaneMounted, reviewCommentsMounted])

  // 整行里被占死的量：项目侧栏轨道宽（折叠时 0）+ 两枚把手各 2px（＝栏面之间那条缝的宽度）。
  // 轨道宽与 globals.css 的 --studio-sidebar-track-width 同源，见 @/app/studio/shell。
  // 把手固定按两枚算，即便 1024–1279 那一档只有一枚把手真进了这一行：宁可少给 2px，也不让面板宽度跟着「开几块」变。
  const shellFixedPx = (sidebarCollapsed ? 0 : STUDIO_SIDEBAR_TRACK_PX) + 4
  // 两块面板加起来最多能占多少：整行减掉被占死的量和素材网格的下限。
  const shellPanesRoomPx = useCallback(
    () => (shellGridRef.current?.clientWidth ?? 0) - shellFixedPx - SHELL_TRACK_MIN.grid,
    [shellFixedPx],
  )
  // 一块面板的列宽：拖过就是拖出来的 px，没拖过按 room 的固定份额；两者都再顶一条「不许把另外两列
  // 挤穿各自下限」的线（素材网格 248 + 另一块面板的下限）。这条顶线也让拖出来的宽度在窗口变窄后
  // 自动收着，不必监听 resize。
  const shellPaneWidth = (minPx: number, otherMinPx: number, share: number, px: number | null) => (
    `minmax(${minPx}px,min(${px === null ? `calc((100% - ${shellFixedPx}px) * ${share})` : `${px}px`},calc(100% - ${shellFixedPx + SHELL_TRACK_MIN.grid + otherMinPx}px)))`
  )

  // 左边那枚改它右边那块面板的宽度（开着播放器就是播放器，只开批注时是批注栏）：向右拖面板变窄，
  // 让出来的量归素材网格；这条边界碰不到批注栏，所以关掉批注时播放器的宽度一动不动。
  const dragGridEdge = useCallback((deltaPx: number) => {
    const base = measureShellPanes()
    if (!base) return
    if (reviewPaneMounted) {
      // 批注栏在同一行里时（xl），它那一列现有的宽度得先给扣掉，否则素材网格会被顶穿下限。
      const commentsPx = base.comments ?? 0
      setShellCols((prev) => {
        // 基准优先取真实渲染值：顶线生效时存的那个值已经比画面上的宽。
        const start = base.player ?? prev.player
        if (start === null) return prev
        return { ...prev, player: clampPaneWidth(start - deltaPx, SHELL_TRACK_MIN.player, shellPanesRoomPx() - commentsPx) }
      })
      return
    }
    setShellCols((prev) => {
      const start = base.comments ?? prev.comments
      if (start === null) return prev
      return { ...prev, comments: clampPaneWidth(start - deltaPx, SHELL_TRACK_MIN.comments, shellPanesRoomPx()) }
    })
  }, [measureShellPanes, reviewPaneMounted, shellPanesRoomPx])

  // 右边那枚只在播放器和批注栏之间来回搬量，两边各留自己的下限，素材网格完全不参与。
  const dragPlayerEdge = useCallback((deltaPx: number) => {
    const base = measureShellPanes()
    if (!base) return
    const playerStart = base.player
    const commentsStart = base.comments
    if (playerStart === null || commentsStart === null) return
    setShellCols(() => {
      const player = clampPaneWidth(playerStart + deltaPx, SHELL_TRACK_MIN.player, shellPanesRoomPx() - SHELL_TRACK_MIN.comments)
      return { player, comments: clampPaneWidth(commentsStart - (player - playerStart), SHELL_TRACK_MIN.comments, shellPanesRoomPx() - SHELL_TRACK_MIN.player) }
    })
  }, [measureShellPanes, shellPanesRoomPx])

  const resetShellCols = useCallback(() => setShellCols({ player: null, comments: null }), [])

  const shellTrackVars = {
    // 整行唯一那条弹性列：所有余量都归它，所以关掉任一块面板只有素材网格变宽。
    '--shell-grid': `minmax(${SHELL_TRACK_MIN.grid}px,1fr)`,
    '--shell-player': shellPaneWidth(SHELL_TRACK_MIN.player, SHELL_TRACK_MIN.comments, SHELL_PANE_SHARE.player, shellCols.player),
    '--shell-comments': shellPaneWidth(SHELL_TRACK_MIN.comments, SHELL_TRACK_MIN.player, SHELL_PANE_SHARE.comments, shellCols.comments),
  } as React.CSSProperties

  useEffect(() => {
    try {
      if (shellCols.player !== null || shellCols.comments !== null) {
        localStorage.setItem(SHELL_COL_WIDTHS_KEY, JSON.stringify(shellCols))
      } else {
        localStorage.removeItem(SHELL_COL_WIDTHS_KEY)
      }
    } catch {}
  }, [shellCols])

  useEffect(() => {
    // 批注栏可以单独开着：评论要挂在带帧号的时间码上，没有播放器也得有这一份版本令牌才能取到流地址。
    if (!(reviewPaneMounted || reviewCommentsMounted) || reviewVersions.length === 0) {
      reviewStreamSignatureRef.current = ''
      setReviewStreams([])
      setReviewStreamStatus('idle')
      return
    }
    // 轮询每 5 秒换掉整个 project 对象，所以按版本身份判断要不要重签，而不是按数组身份。
    // local1080Status 也进签名：转码状态一变就要重签 1080 流（READY 才有流，其他状态清空）。
    const signature = `${selectedVideoGroupName}|${reviewVersions.map((video: any) => `${video.id}@${video.version}@${video.local1080Status ?? 'NONE'}`).join('')}|${reviewStreamAttempt}`
    if (signature === reviewStreamSignatureRef.current) return
    // A project refresh can cancel this attempt before its tokens arrive.
    // Cache only the signature whose result the player actually receives.
    reviewStreamSignatureRef.current = ''

    let cancelled = false
    setReviewStreamStatus('loading')
    void (async () => {
      const settled = await Promise.allSettled(reviewVersions.map(async (video: any) => {
        // An HLS-only video has no progressive rendition. Minting a 720p token
        // for it hands a non-HLS browser a URL that can only answer 415.
        const progressive = hasProgressivePlayback(video)
          ? await mintReviewToken(video.id, '720p').catch(() => '')
          : ''
        const hls = video.hlsPath ? await mintReviewToken(video.id, 'hls').catch(() => '') : ''
        const source = video.hasSourceQuality ? await mintReviewToken(video.id, 'source').catch(() => '') : ''
        // The background 1080 MP4 only exists after its callback stores both
        // the key and READY. Minting earlier hands the player a URL that can
        // only answer 415/404; every other state keeps the option disabled.
        const local1080 = video.local1080Status === 'READY' && video.preview1080Path
          ? await mintReviewToken(video.id, '1080p').catch(() => '')
          : ''
        return {
          ...video,
          streamUrl720p: progressive ? `/api/content/${progressive}` : '',
          hlsUrl720p: hls ? `/api/content/${hls}` : '',
          sourceUrl: source ? `/api/content/${source}` : '',
          streamUrl1080p: local1080 ? `/api/content/${local1080}` : '',
        }
      }))
      if (cancelled) return
      const minted = settled.filter((result): result is PromiseFulfilledResult<any> => result.status === 'fulfilled').map(result => result.value)
      reviewStreamSignatureRef.current = signature
      setReviewStreams(minted)
      setReviewStreamStatus(minted.length > 0 ? 'ready' : 'failed')
    })()

    return () => { cancelled = true }
  }, [mintReviewToken, reviewPaneMounted, reviewCommentsMounted, reviewStreamAttempt, reviewVersions, selectedVideoGroupName])

  // 空闲过了令牌有效期时，播放器把这一条交回来：删掉本地缓存重签，成功就换上新的 URL 让它自己重载。
  const recoverReviewStream = useCallback(async (videoId: string, kind?: import('@/lib/hls-lease').StreamKind) => {
    const video = reviewVersionsRef.current.find((item: any) => item.id === videoId)
    if (!video) return false
    if (kind) {
      if (kind === 'hls' && !video.hlsPath) return false
      const token = await mintReviewToken(videoId, kind, true).catch(() => '')
      return token ? '/api/content/' + token : false
    }
    reviewTokenCacheRef.current.delete(`${videoId}:720p`)
    reviewTokenCacheRef.current.delete(`${videoId}:hls`)
    reviewTokenCacheRef.current.delete(`${videoId}:source`)
    reviewTokenCacheRef.current.delete(`${videoId}:1080p`)
    try {
      const progressive = hasProgressivePlayback(video)
        ? await mintReviewToken(videoId, '720p', true).catch(() => '')
        : ''
      const hls = video.hlsPath ? await mintReviewToken(videoId, 'hls', true).catch(() => '') : ''
      const source = video.hasSourceQuality ? await mintReviewToken(videoId, 'source', true).catch(() => '') : ''
      const local1080 = video.local1080Status === 'READY' && video.preview1080Path
        ? await mintReviewToken(videoId, '1080p', true).catch(() => '')
        : ''
      setReviewStreams((current) => current.map((item: any) => item.id === videoId ? {
        ...item,
        streamUrl720p: progressive ? `/api/content/${progressive}` : '',
        hlsUrl720p: hls ? `/api/content/${hls}` : '',
        sourceUrl: source ? `/api/content/${source}` : '',
        streamUrl1080p: local1080 ? `/api/content/${local1080}` : '',
      } : item))
      return true
    } catch {
      return false
    }
  }, [mintReviewToken])


  if (showSkeleton) {
    // 四枚工作区入口不依赖项目详情，所以骨架期间就该能点；页头那几枚按钮要 project，
    // 只能先占位。骨架的列模板与真页面同源，内容到达时不跳版式。
    return (
      <InitialPending>
        <ProjectWorkspaceSkeleton
          label={tc('loading')}
          activeWorkspace={activeWorkspace}
          onOpenWorkspace={canAccessProtectedContent ? changeWorkspace : undefined}
        />
      </InitialPending>
    )
  }

  if (!project) {
    return (
      <div className="flex-1 min-h-0 bg-background flex items-center justify-center p-4">
        <Card>
          <CardContent className="py-12 text-center space-y-4">
            <p className="text-muted-foreground">{loadError || t('projectNotFound')}</p>
            {loadError && (
              <div className="flex items-center justify-center gap-2">
                <Button variant="outline" onClick={() => { setLoading(true); void fetchProject() }}>
                  <RotateCcw className="mr-2 h-4 w-4" />
                  {tc('retry')}
                </Button>
                <Link href="/studio/projects">
                  <Button variant="ghost">
                    <ArrowLeft className="mr-2 h-4 w-4" />
                    {t('backToProjects')}
                  </Button>
                </Link>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  const iconBadgeClassName = 'rounded-md p-1.5 flex-shrink-0 bg-foreground/5 dark:bg-foreground/10'
  const iconBadgeIconClassName = 'w-4 h-4 text-primary'
  const countBadgeClassName = 'text-sm font-normal text-muted-foreground'
  const projectToolbarButtonClassName = 'h-9 px-3 sm:min-w-[132px]'
  const versionStatusLabels: Record<string, string> = {
    READY: t('videoStatusReady'),
    PROCESSING: t('videoStatusProcessing'),
    UPLOADING: t('videoStatusUploading'),
    ERROR: t('videoStatusError'),
  }

  const selectedVideoGroup = selectedVideoGroupName
    ? {
        name: selectedVideoGroupName,
        videos: workspaceVideos
          .filter((video: any) => video.name === selectedVideoGroupName)
          .sort((a: any, b: any) => b.version - a.version),
      }
    : null
  const selectedVersionVisibility = (() => {
    if (!selectedVideoGroupName) return null
    const liveVideos = ((project?.videos as any[]) || []).filter((video: any) => video.name === selectedVideoGroupName)
    const visibleIds = new Set((selectedVideoGroup?.videos || []).map((video: any) => video.id))
    const otherFolderCount = liveVideos.filter((video: any) =>
      !visibleIds.has(video.id)
      && (activeFolderId ? video.folderId !== activeFolderId : Boolean(video.folderId))
    ).length
    const history = ((project?.versionHistory as any[]) || []).find((entry: any) => entry.name === selectedVideoGroupName)
    const deletedVersions = history?.deletedVersions || []
    const rolledBackVersions = history?.rolledBackVersions || []
    const knownVersions = new Set<number>()
    for (const video of liveVideos) knownVersions.add(Number(video.version))
    for (const version of deletedVersions) knownVersions.add(Number(version))
    for (const version of rolledBackVersions) knownVersions.add(Number(version))
    const maxVersion = knownVersions.size > 0 ? Math.max(...knownVersions) : 0
    return {
      visibleCount: selectedVideoGroup?.videos.length || 0,
      deletedCount: deletedVersions.length,
      rolledBackCount: rolledBackVersions.length,
      otherFolderCount,
      missingCount: Math.max(0, maxVersion - knownVersions.size),
    }
  })()
  const canRollbackVersion = Boolean(user && (
    user.role === 'ADMIN'
    || user.teamRole === 'OWNER'
    || user.teamRole === 'ADMIN'
    || project.createdById === user.id
  ))
  const capabilities = project?.capabilities ?? {
    canUpload: false,
    canEdit: false,
    canDeleteContent: false,
    canManageSettings: false,
    canManageMembers: false,
    canShare: false,
    canApprove: false,
    canViewStats: false,
  }
  const canUpload = Boolean(capabilities.canUpload)
  const canUploadPhotos = canUpload && project?.status !== 'APPROVED'
  const canEdit = Boolean(capabilities.canEdit)
  const canDeleteContent = Boolean(capabilities.canDeleteContent)
  const canManageSettings = Boolean(capabilities.canManageSettings)
  const folderGroupSize = (project?.videos || []).reduce((sum: number, video: any) => (
    video?.folderId && projectFolders.some((folder) => folder.id === video.folderId)
      ? sum + Number(video.originalFileSize || 0)
      : sum
  ), 0)
  const allFoldersSelected = projectFolders.length > 0 && projectFolders.every((folder) => selectedFolderIds.has(folder.id))
  const someFoldersSelected = projectFolders.some((folder) => selectedFolderIds.has(folder.id))
  const toggleFolderSelected = (folderId: string) => {
    setSelectedFolderIds((current) => {
      const next = new Set(current)
      if (next.has(folderId)) next.delete(folderId)
      else next.add(folderId)
      return next
    })
  }
  const toggleAllFoldersSelected = () => {
    setSelectedFolderIds(allFoldersSelected ? new Set() : new Set(projectFolders.map((folder) => folder.id)))
  }
  const canShare = Boolean(capabilities.canShare)
  const canApprove = Boolean(capabilities.canApprove)
  const canViewStats = Boolean(capabilities.canViewStats)
  const canArchiveProject = user?.teamRole === 'OWNER' || user?.teamRole === 'ADMIN'
  const canDeleteProject = canArchiveProject
  const openRollbackDialog = (video: any) => {
    setRollbackError('')
    setRollbackTarget(video)
  }

  const rollbackLatestVersion = async () => {
    if (!rollbackTarget || rollingBackVideoId) return
    setRollbackError('')
    setRollingBackVideoId(rollbackTarget.id)
    try {
      const response = await apiFetch(
        `/api/videos/${rollbackTarget.id}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'rollback-to-collection' }),
        }
      )
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || t('rollbackVersionFailed'))

      setRollbackTarget(null)
      setSelectedVideoGroupName(null)
      await fetchProject()
      changeWorkspace('uploads')
    } catch (error) {
      setRollbackError(error instanceof Error ? error.message : t('rollbackVersionFailed'))
    } finally {
      setRollingBackVideoId(null)
    }
  }

  const copyFolderShareLink = async (folderId: string, folderName: string) => {
    setFolderMenu(null)
    try {
      const listResponse = await apiFetch(`/api/projects/${id}/share-links`, { cache: 'no-store' })
      if (listResponse.ok) {
        const list = await listResponse.json().catch(() => null)
        const existing = (Array.isArray(list?.shareLinks) ? list.shareLinks : []).find(
          (link: any) => link.type === 'REVIEW' && link.scopeType === 'FOLDER' && link.scopeId === folderId && link.status === 'ACTIVE',
        )
        if (existing?.url) {
          const copied = await copyTextToClipboard(existing.url)
          if (!copied) throw new Error('copy failed')
          setCopiedFolderId(folderId)
          window.setTimeout(() => setCopiedFolderId((current) => current === folderId ? null : current), 1600)
          return
        }
      }

      const createResponse = await apiFetch(`/api/projects/${id}/share-links`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'REVIEW',
          scopeType: 'FOLDER',
          scopeId: folderId,
          name: folderName ? `${folderName} · 审阅分享` : '文件夹审阅分享',
          permissions: ['view', 'comment'],
          authMode: 'NONE',
        }),
      })
      const created = await createResponse.json().catch(() => null)
      const url = created?.shareLink?.url
      if (!createResponse.ok || !url) throw new Error('create failed')
      const copied = await copyTextToClipboard(url)
      if (!copied) throw new Error('copy failed')
      setCopiedFolderId(folderId)
      window.setTimeout(() => setCopiedFolderId((current) => current === folderId ? null : current), 1600)
    } catch (error) {
      logError('Failed to copy folder share link', error)
      appAlert(tc('errorTryAgain'))
    }
  }

  const openFolderInNewTab = (folderId: string) => {
    setFolderMenu(null)
    window.open(`/studio/projects/${id}?workspace=videos&folder=${encodeURIComponent(folderId)}`, '_blank', 'noopener,noreferrer')
  }

  const openObjectShare = (preset: SharePreset, target: ShareTarget, mode: 'create' | 'copy' = 'create') => {
    setFolderMenu(null)
    setFolderShareMenuId(null)
    setShareDialog({ preset, target, mode })
  }

  // 项目信息里那条「分享审阅链接」开的是同一枚弹窗，只是范围整条换成项目本身
  const shareWholeProjectReview = () =>
    openObjectShare('REVIEW', { scopeType: 'PROJECT', scopeId: project.id, name: project.title })

  // 「复制项目链接」在没有可复制的链接时退到创建流，范围与分享记录面板那枚按钮一字不差
  const createCollectLink = () =>
    openObjectShare('COLLECT', { scopeType: 'PROJECT', scopeId: '', name: project.title })
  // 有现成收录链接时开同一枚弹窗，直接落在「复制收录链接」页签
  const copyCollectLink = () =>
    openObjectShare('COLLECT', { scopeType: 'PROJECT', scopeId: '', name: project.title }, 'copy')

  const downloadFolderOriginals = async (folderId: string) => {
    setFolderMenu(null)
    const folderVideos = project.videos.filter((video: any) => video.folderId === folderId)
    const versionsByName = groupBy(folderVideos, (video: any) => video.name) as Record<string, any[]>
    const latestVideos = Object.values(versionsByName).map((versions) => getLatestVideo(versions))
    if (latestVideos.length === 0) {
      appAlert('文件夹中没有可下载的视频')
      return
    }
    for (const video of latestVideos) {
      const response = await apiFetch(`/api/videos/${video.id}/download-token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.url) {
        if (data?.code === PLAN_ENTITLEMENT_ERROR_CODE) {
          setDownloadLimit({ kind: 'folder', name: projectFolders.find(folder => folder.id === folderId)?.name })
          return
        }
        appAlert(data.error || '生成下载链接失败')
        return
      }
      triggerBrowserDownload(data.url)
      await new Promise((resolve) => window.setTimeout(resolve, 180))
    }
  }

  const downloadFolderZip = async (folderId: string) => {
    setFolderMenu(null)
    const response = await apiFetch(`/api/projects/${id}/folders/download-zip-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderId }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data.url) {
      if (data?.code === PLAN_ENTITLEMENT_ERROR_CODE) {
        setDownloadLimit({ kind: 'zip', name: projectFolders.find(folder => folder.id === folderId)?.name })
        return
      }
      appAlert(data.error || '生成打包下载链接失败')
      return
    }
    triggerBrowserDownload(data.url)
  }

  const renameProjectFolder = async (folder: { id: string; name: string }) => {
    setFolderMenu(null)
    const name = (await appPrompt({
      title: '重命名文件夹',
      message: '输入新的文件夹名称。',
      inputLabel: '文件夹名称',
      defaultValue: folder.name,
      required: true,
      maxLength: 120,
      confirmLabel: '保存',
    }))?.trim()
    if (!name || name === folder.name) return
    const response = await apiFetch(`/api/projects/${id}/folders`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderId: folder.id, name }),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) {
      appAlert(data.error || '重命名文件夹失败')
      return
    }
    setProjectFolders((folders) => folders
      .map((item) => item.id === folder.id ? { ...item, name: data.folder.name } : item)
      .sort((a, b) => a.name.localeCompare(b.name)))
  }

  const createProjectFolder = async () => {
    const name = (await appPrompt({
      title: '新建文件夹',
      message: '创建后可以把项目中的视频拖入文件夹。',
      inputLabel: '文件夹名称',
      placeholder: '例如：第一版素材',
      required: true,
      maxLength: 120,
      confirmLabel: '创建',
    }))?.trim()
    if (!name) return
    const response = await apiFetch(`/api/projects/${id}/folders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      appAlert(data.error || '新建文件夹失败')
      return
    }
    const data = await response.json()
    setProjectFolders((folders) => [...folders, data.folder].sort((a, b) => a.name.localeCompare(b.name)))
  }

  const moveVideoToFolder = async (event: React.DragEvent, folderId: string | null) => {
    event.preventDefault()
    event.stopPropagation()
    setFolderDropTargetId(undefined)
    // 拖入文件会打开上传窗、拖入视频会 PATCH /api/videos，两条都只对 OWNER/ADMIN 开放。
    if (!canEdit) return
    const droppedFiles = Array.from(event.dataTransfer.files || []).filter(isVideoCandidate)
    if (droppedFiles.length > 0) {
      if (project.status === 'APPROVED') return
      setUploadRequestFolderId(folderId)
      setUploadRequestFiles(droppedFiles)
      setUploadRequestKey((key) => key + 1)
      return
    }
    const videoId = event.dataTransfer.getData('application/x-vitransfer-video-id') || event.dataTransfer.getData('text/plain')
    if (!videoId) return
    const response = await apiFetch(`/api/videos/${videoId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folderId, moveGroup: true }) })
    if (!response.ok) {
      appAlert('移动视频失败')
      return
    }
    await fetchProject()
  }

  const moveVideoGroups = async (groupNames: string[], folderId: string | null) => {
    const videos = (project?.videos || []) as any[]
    for (const groupName of groupNames) {
      const latest = videos
        .filter((video) => video.name === groupName)
        .sort((a, b) => Number(b.version || 0) - Number(a.version || 0))[0]
      if (!latest) continue
      const response = await apiFetch(`/api/videos/${latest.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId, moveGroup: true }),
      })
      if (!response.ok) {
        appAlert('移动视频失败')
        return
      }
    }
    await fetchProject()
  }

  const openFolderUpload = () => folderUploadInputRef.current?.click()

  const handleFolderUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []).filter(isVideoCandidate)
    event.target.value = ''
    if (!files.length) return
    setUploadRequestFolderId(null)
    setUploadRequestFiles(files)
    setUploadRequestKey((key) => key + 1)
  }

  const deleteProjectFolder = async (folderId: string) => {
    const folder = projectFolders.find((item) => item.id === folderId)
    setFolderMenu(null)
    if (!await appConfirm({
      title: '放入回收站',
      message: `确定将“${folder?.name || '该文件夹'}”及其中的视频放入回收站吗？内容将在 7 天后永久删除。`,
      confirmLabel: '放入回收站',
      tone: 'destructive',
    })) return
    const response = await apiFetch(`/api/projects/${id}/folders?folderId=${encodeURIComponent(folderId)}`, { method: 'DELETE' })
    if (!response.ok) {
      const data = await response.json().catch(() => ({}))
      appAlert(data.error || '放入回收站失败')
      return
    }
    if (activeFolderId === folderId) selectFolder(null)
    await fetchProject()
  }

  const deleteSelectedFolders = async (folderIds: string[], skipConfirm = false): Promise<boolean> => {
    if (folderIds.length === 0) return false
    if (!skipConfirm && !await appConfirm({
      title: '放入回收站',
      message: `确定将选中的 ${folderIds.length} 个文件夹及其中的视频放入回收站吗？内容将在 7 天后永久删除。`,
      confirmLabel: '放入回收站',
      tone: 'destructive',
    })) return false

    let failed = false
    let failureMessage = ''
    for (const folderId of folderIds) {
      const response = await apiFetch(`/api/projects/${id}/folders?folderId=${encodeURIComponent(folderId)}`, { method: 'DELETE' })
      if (!response.ok) {
        failed = true
        if (!failureMessage) {
          const data = await response.json().catch(() => ({}))
          failureMessage = data.error || '放入回收站失败'
        }
      }
    }
    setSelectedFolderIds(new Set())
    await fetchProject()
    if (failed) appAlert(failureMessage || '放入回收站失败')
    return !failed
  }

  const deleteVideoVersion = async (video: any) => {
    if (deletingVersionId) return
    if (!await appConfirm(tv('deleteVersionConfirm', { version: video.versionLabel || `v${video.version}` }))) return
    setDeletingVersionId(video.id)
    try {
      const response = await apiFetch(`/api/videos/${video.id}`, { method: 'DELETE' })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || tv('deleteVersionFailed'))
      }
      if (rollbackTarget?.id === video.id) setRollbackTarget(null)
      await fetchProject()
    } catch (error) {
      appAlert(error instanceof Error ? error.message : tv('deleteVersionFailed'))
    } finally {
      setDeletingVersionId(null)
    }
  }

  // 版本信息面板：宽屏坐在左侧项目侧栏的下半区并顶替项目信息（bare，不带白底卡片壳），
  // 窄屏仍走右列的卡片。两处共用同一份结构，只换外壳与内边距。
  const renderVersionInspector = (bare: boolean) => {
    if (!selectedVideoGroup) return null
    const hiddenParts: string[] = []
    if (selectedVersionVisibility?.deletedCount) {
      hiddenParts.push(t('versionHiddenDeleted', { count: selectedVersionVisibility.deletedCount }))
    }
    if (selectedVersionVisibility?.rolledBackCount) {
      hiddenParts.push(t('versionHiddenRolledBack', { count: selectedVersionVisibility.rolledBackCount }))
    }
    if (selectedVersionVisibility?.otherFolderCount) {
      hiddenParts.push(t('versionHiddenOtherFolder', { count: selectedVersionVisibility.otherFolderCount }))
    }
    if (selectedVersionVisibility?.missingCount) {
      hiddenParts.push(t('versionMissingHistory', { count: selectedVersionVisibility.missingCount }))
    }
    const hiddenSummary = hiddenParts.join(' · ')
    const Shell: ElementType = bare ? 'div' : Card
    const ShellBody: ElementType = bare ? 'div' : CardContent
    return (
      <Shell className={bare ? undefined : 'overflow-hidden'}>
        <div className={bare ? 'border-b border-border pb-2.5' : 'border-b border-border px-4 py-4'}>
          <div className="flex min-w-0 items-center gap-2">
            <span className="rounded-md bg-primary/10 p-1.5 text-primary">
              <Layers3 className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="truncate font-semibold">{selectedVideoGroup.name}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t('versionVisibleCount', { count: selectedVersionVisibility?.visibleCount ?? selectedVideoGroup.videos.length })}
              </p>
              {hiddenSummary && (
                <p className="mt-0.5 break-words text-[11px] leading-4 text-muted-foreground/80">
                  {hiddenSummary}
                </p>
              )}
            </div>
            <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={() => setSelectedVideoGroupName(null)} title={tc('close')} aria-label={tc('close')}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <ShellBody className={bare ? 'space-y-2 pt-2.5' : 'space-y-2 p-3'}>
          {selectedVideoGroup.videos.map((video: any, videoIndex: number) => {
            const statusLabel = video.approved
              ? t('videoStatusApproved')
              : versionStatusLabels[video.status] || video.status
            const uploadedAt = video.createdAt
              ? new Intl.DateTimeFormat('zh-CN', {
                  timeZone: 'Asia/Shanghai',
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                  hour12: false,
                }).format(new Date(video.createdAt))
              : '-'
            const isImage = isImageFile(video.fileType, video.originalFileName)
            const details = [
              formatFileSize(video.originalFileSize),
              isImage ? t('imageMediaType') : t('videoMediaType'),
              video.fps ? `${Number(video.fps).toFixed(2)} fps` : null,
              formatAspectRatio(video.width, video.height),
            ].filter((value) => value && value !== '-').join(' · ')
            const uploader = video.uploadedByName
              || (video.uploadedBy === 'client' ? t('unknownUploader') : t('legacyAdminUploader'))
            const isLatestVersion = videoIndex === 0

            return (
              <div key={video.id} className="rounded-md border border-border bg-muted/20 px-3 py-3">
                <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-border/70 pb-2">
                  <span className="font-mono text-sm font-semibold text-primary">{video.versionLabel || `v${video.version}`}</span>
                  <span className="rounded bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground">{statusLabel}</span>
                </div>
                <dl className="grid grid-cols-[52px_minmax(0,1fr)] gap-x-2 gap-y-2 text-xs leading-5">
                  <dt className="text-muted-foreground">{t('versionInfoVersion')}</dt>
                  <dd className="font-mono font-medium">{video.versionLabel || `v${video.version}`}</dd>
                  <dt className="text-muted-foreground">{t('versionInfoName')}</dt>
                  <dd className="break-all font-medium" title={video.originalFileName}>{video.originalFileName || '-'}</dd>
                  <dt className="text-muted-foreground">{t('versionInfoType')}</dt>
                  <dd className="font-medium">{getFileExtension(video.originalFileName)}</dd>
                  <dt className="text-muted-foreground">{t('versionInfoDetails')}</dt>
                  <dd className="break-words text-foreground">{details || '-'}</dd>
                  <dt className="text-muted-foreground">{t('versionInfoUploader')}</dt>
                  <dd className="break-all font-medium">{uploader}</dd>
                  <dt className="flex items-center gap-1 text-muted-foreground"><Clock3 className="h-3 w-3 shrink-0" />{t('versionInfoUploadedAt')}</dt>
                  <dd className="tabular-nums text-foreground">{uploadedAt}</dd>
                </dl>
                {isLatestVersion && selectedVideoGroup.videos.length > 1 && canRollbackVersion && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3 h-8 w-full border-destructive/35 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => openRollbackDialog(video)}
                  >
                    <RotateCcw className="mr-2 h-3.5 w-3.5" />
                    {t('rollbackVersion')}
                  </Button>
                )}
                {canDeleteContent && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="mt-2 h-8 w-full text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={deletingVersionId === video.id}
                    onClick={() => void deleteVideoVersion(video)}
                  >
                    {deletingVersionId === video.id ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Trash2 className="mr-2 h-3.5 w-3.5" />}
                    {tv('deleteVideoVersion')}
                  </Button>
                )}
              </div>
            )
          })}
        </ShellBody>
      </Shell>
    )
  }

  // 页内播放器：素材卡点一下就在本页播，不跳走。审批仍走版本信息区和卡片菜单（这里 hideApprovalAction，
  // 和审片页传的一样——ProjectInfo 那枚审批按钮是 fixed 定位，浮在面板外会盖住工作区）。
  const renderReviewPane = () => {
    const hasVersions = reviewVersions.length > 0
    const isPlayingStream = hasVersions && reviewStreamStatus !== 'failed' && reviewStreams.length > 0
    const placeholder = (icon: React.ReactNode, message: string) => (
      <div className="flex aspect-video flex-col items-center justify-center gap-2 rounded-md border border-dashed border-border px-4 text-center">
        {icon}
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
    )
    return (
      <div className="flex min-w-0 flex-col overflow-hidden rounded-[8px] border-t border-border bg-popover lg:h-full lg:min-h-0 lg:border-t-0">
        {/* 对标「资产查看器」：栏内不放标题条，播放器贴左沿（它自己是 16:9 撑满宽度），右侧留 8px 给滚动条。
            fillContainer 让画面框吃掉整栏（下方仍留播控条那 68px，见下面 playerFrameClassName 的注释），
            于是播控条落在栏底，而不是像以前那样垂在视频下面、底下一截死高。 */}
        <div className="scrollbar-hidden flex min-h-0 flex-1 flex-col overflow-y-auto pr-2">
          {isPlayingStream ? (
            <div className="flex min-h-0 w-full flex-1 flex-col">
              {reviewStreamStatus === 'loading' && (
                <div className="mb-2 flex items-center gap-2 pl-3 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('reviewPaneLoading')}
                </div>
              )}
              <VideoPlayer
                videos={reviewStreams}
                canPlay1080p={project.teamEntitlements?.canPlay1080p ?? false}
                canPlaySourceQuality={project.teamEntitlements?.canPlaySourceQuality ?? false}
                onRestrictedQuality={feature => openEnterpriseSupport({ teamId: project.teamId, teamName: project.team?.name, feature })}
                fillContainer={true}
                projectId={project.id}
                projectStatus={project.status}
                projectTitle={project.title}
                projectDescription={project.description}
                watermarkEnabled={project.watermarkEnabled}
                activeVideoName={selectedVideoGroup?.name}
                isAdmin={canRollbackVersion}
                allowComparison={canRollbackVersion}
                allowAssetDownload={project.allowAssetDownload}
                hideDownloadButton={true}
                hideApprovalAction={true}
                onStreamAuthExpired={recoverReviewStream}
                comments={project.hideFeedback ? [] : projectComments}
                playerSurfaceClassName="bg-popover"
                playerSurfaceColor="hsl(var(--popover))"
                controlsSurfaceClassName="bg-popover"
                // 这两个 ! 是整套里唯一能贴标的口子，都来自 VideoPlayer 为「整屏布局」写死的值：
                // · 56vh 上限在整屏页让画面比屏幕还高，在这里正相反 —— 440px 宽的竖栏里 16:9 只有 248px 高，
                //   上限根本用不到，留着只会让人以为画面被裁了。
                // · mb-[76px] 不是死高，是接播控条的：那条 bar 是 `absolute left-0 right-0 top-full`，永远长在画面框
                //   底沿的**外面**，画面框吃掉整栏时它会掉到栏底以下被 overflow 裁掉（=他看到的「播控条没了」）。
                //   真组件实测（2560 窗口，把画面框宽从 360px 扫到 2176px）bar 恒为 68px、不随宽度换行：
                //   留 76 → 底下空 8px；留 68 → bar 底沿与栏底严丝合缝（gap 0）；留 60 → 又被裁掉 8px。
                playerFrameClassName="!max-h-none !mb-[68px]"
              />
            </div>
          ) : (
            <div className="my-auto flex w-full flex-col px-3 pb-3">
              {!selectedVideoGroup ? placeholder(<Video className="h-7 w-7 text-muted-foreground" />, t('reviewPanePickAsset'))
                : !hasVersions ? placeholder(<Clock3 className="h-7 w-7 text-muted-foreground" />, t('reviewPaneNoPlayable'))
                : reviewStreamStatus === 'failed' ? (
                  <div className="flex aspect-video flex-col items-center justify-center gap-2 rounded-md border border-dashed border-destructive/30 bg-destructive/5 px-4 text-center">
                    <TriangleAlert className="h-7 w-7 text-destructive" />
                    <p className="text-sm text-muted-foreground">{t('reviewPaneFailed')}</p>
                    <Button variant="outline" size="sm" onClick={() => setReviewStreamAttempt(current => current + 1)}>
                      <RotateCcw className="mr-2 h-3.5 w-3.5" />
                      {t('reviewPaneRetry')}
                    </Button>
                  </div>
                ) : (
                  <div className="aspect-video animate-pulse rounded-md bg-muted/60" />
                )}
            </div>
          )}
        </div>
      </div>
    )
  }

  // 对标 Frame.io 的「资产详细信息」栏。评论线程不用新写一套：CommentSection 和播放器
  // 之间靠 window 上的 videoChanged / seekToTime 等事件对话，和审片页是同一条链路。
  const renderReviewCommentsPane = (isOnlyPane: boolean) => (
    <div className={cn(
      'flex h-[420px] min-w-0 flex-col overflow-hidden rounded-[8px] border-t border-border bg-popover xl:col-span-1 xl:h-full xl:min-h-0 xl:border-t-0',
      // 1024–1279 只放得下「网格 | 播放器」两条竖栏，批注这条横跨整行压在播放器下面；到 xl 才收回第四列。
      // 宽屏这一列的左边不画边框：那条 2px 轨道是分离器占的，静止时透出画布当缝（再画一条会和缝叠成重线）。
      // 播放器整个关着时行里只有「网格 | 批注」两条，批注就坐在把手右边那一格：从 lg 起就是等高竖栏，
      // 不再通栏压下去（那套 h-[420px] / col-span 换形只服务「播放器开着但窗口不够宽」的情况）。
      isOnlyPane ? 'lg:col-span-1 lg:h-full lg:min-h-0 lg:border-t-0' : sidebarCollapsed ? 'lg:col-span-3' : 'lg:col-span-4'
    )}>
      <div className="min-h-0 flex flex-1 flex-col">
        {comments === null && !project.hideFeedback && (
          <p role="status" className="px-3 pt-2 text-sm text-muted-foreground">{tc('loading')}</p>
        )}
        <CommentSection
          projectId={project.id}
          comments={projectComments}
          clientName={project.title}
          isApproved={project.status === 'APPROVED'}
          restrictToLatestVersion={project.restrictCommentsToLatestVersion}
          videos={reviewStreams}
          isAdminView={true}
          adminUser={user}
          allowClientAssetUpload
          showShortcutsButton={false}
          showInfoButton={false}
          sendInsideComposer={true}
        />
      </div>
      {/* CommentSection 把编辑器 portal 到这个锚点：没有锚点就没有输入框。 */}
      <div id="review-comment-composer" className="shrink-0 border-t border-border px-3 py-2" />
    </div>
  )

  const workspace = (
    <div className="flex-1 min-h-0 bg-background lg:h-[calc(100dvh-var(--admin-header-height))] lg:overflow-hidden">
      <DownloadPlanDialog
        selection={downloadLimit}
        audience={downloadAudience(user?.teams?.find(item => item.team.id === project.teamId)?.role)}
        teamId={project.teamId}
        teamName={project.team?.name}
        onClose={() => setDownloadLimit(null)}
      />
      <div className="w-full px-3 py-3 sm:px-4 lg:flex lg:h-full lg:min-h-0 lg:flex-col lg:pl-0 lg:pr-[2px] lg:pt-0 lg:pb-[2px]">
        {/* 对标 next.frame.io 的三层：画布 #ECEDF4 / 栏面 #FFFFFF / 卡面 #F2F3F6。
            实测它这三层的明度差是 19 阶和 13 阶，而我们的 --card 压在 --background 上只有 6 阶，
            所以只画一条 2px 描边时四个区域根本分不开 —— 缺的是中间那层白色栏面（--popover），
            不是描边。下面每个区域都坐到 --popover 上，区域之间让画布透出来当缝。
            四周边距也照它：顶 0（他那条白色顶栏上方只剩 1px 画布）、右 2px、底 2px（实测他窗口右沿
            css x 2545-2546、底沿 y 1245-1246 都是画布），圆角统一 8px（他栏面四角实测 R≈8：
            左栏顶角从 x69/y59 收到 x63/y65，右列底角从 x2544/y1239 收到 x2539/y1244）。 */}
        <div className={`mb-[2px] flex flex-wrap items-center justify-between gap-3 rounded-[8px] bg-popover px-3 py-1 ${STUDIO_HEADER_SHELL_CLASS}`}>
          <SharedHover className="flex min-w-0 items-center gap-1.5 text-sm" radius={4} graceMs={90}>
            <Link
              href="/studio/projects"
              data-hover-item=""
              className="max-w-[12rem] shrink-0 truncate rounded px-1 py-0.5 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {activeTeamName || tu('allProjects')}
            </Link>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <ProjectSwitcher
              currentProjectId={project.id}
              currentTitle={project.title}
              onNavigateRoot={activeWorkspace === 'photos' && photoAlbumId ? () => changePhotoAlbum(null) : activeFolder ? () => selectFolder(null) : undefined}
              rootDropActive={Boolean(activeFolder && folderDropTargetId === null)}
              onRootDragEnter={activeFolder ? (event) => { event.preventDefault(); setFolderDropTargetId(null) } : undefined}
              onRootDragOver={activeFolder ? (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setFolderDropTargetId(null) } : undefined}
              onRootDragLeave={activeFolder ? () => setFolderDropTargetId(undefined) : undefined}
              onRootDrop={activeFolder ? (event) => void moveVideoToFolder(event, null) : undefined}
            />
            {activeWorkspace === 'photos' && photoAlbumId && photoAlbumName && (
              <><ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /><ProjectFolderBreadcrumb
                activeFolder={{ id: photoAlbumId, name: photoAlbumName, count: 0 }}
                folders={photoAlbums.map(album => ({ id: album.id, name: album.name, count: album.photoCount }))}
                onSelectFolder={albumId => changePhotoAlbum(albumId, photoAlbums.find(album => album.id === albumId)?.name)}
              /></>
            )}
            {activeWorkspace === 'videos' && activeFolder && (
              <>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <ProjectFolderBreadcrumb
                  activeFolder={activeFolder}
                  folders={breadcrumbFolders}
                  onSelectFolder={selectFolder}
                />
              </>
            )}
          </SharedHover>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            <TeamExpiryText />
            <ProjectMembersButton
              memberCount={typeof project.memberCount === 'number' ? project.memberCount : 0}
              onOpen={openMembers}
            />
            {canUpload && (
            <Button
              size="default"
              className={projectToolbarButtonClassName}
              disabled={project.status === 'APPROVED'}
              onClick={() => {
                if (activeWorkspace === 'photos') { photoActionsRef.current?.uploadPhotos(); return }
                changeWorkspace('videos')
                setUploadRequestKey(current => current + 1)
              }}
            >
              <Upload className="mr-2 h-4 w-4" />
              {activeWorkspace === 'photos' ? photoText('uploadPhotos') : t('uploadVideos')}
            </Button>
            )}
            {!project.allowReverseShare && (
              <Link href={`/studio/projects/${id}/settings`}>
                <Button variant="outline" size="default" className={projectToolbarButtonClassName}>
                  <FolderUp className="mr-2 h-4 w-4" />
                  {t('enableCollection')}
                </Button>
              </Link>
            )}
            {/* 面板开关：页内播放器、页内批注。亮着 = 这块还显示。 */}
            <div className="flex items-center gap-1">
              <PanelToggleButton icon={MonitorPlay} label={t('panelReviewPlayer')} active={activeWorkspace === 'photos' ? photoViewer : reviewPaneVisible} onToggle={activeWorkspace === 'photos' ? () => setPhotoViewer(current => !current) : toggleReviewPane} />
              {!project.hideFeedback && (
                <PanelToggleButton icon={PanelRight} label={t('panelReviewComments')} active={activeWorkspace === 'photos' ? photoComments : reviewCommentsVisible} onToggle={activeWorkspace === 'photos' ? () => setPhotoComments(current => !current) : toggleReviewCommentsPane} />
              )}
            </div>
          </div>
        </div>

        <div ref={shellGridRef} className={cn(
          'min-h-[calc(100dvh-var(--admin-header-height)-5rem)] lg:min-h-0 lg:flex-1 lg:grid',
          // 侧栏取 288px 是为了让项目信息/版本信息的内容宽度和它原来占右列时一模一样，不因搬家而重排。
          shellGridCols
        )} style={shellTrackVars} >
          {/* 宽屏上下分栏：上半工作区入口、下半信息区（项目信息，选中素材时被版本信息顶替），各自独立滚动。
              下半占 6 成：它的内容量远大于上半，等高会让下半一直滚、上半空掉大半。 */}
          <aside className={cn(
            'flex min-w-0 flex-col lg:mr-[var(--studio-shell-gap)] lg:grid lg:min-h-0',
            infoAreaCollapsed ? 'lg:grid-rows-1' : 'lg:grid-rows-[2fr_3fr]',
            // lg:hidden 不能省：lg:grid 的 display 在 lg 起会盖掉 hidden，收起时侧栏会摊成整行。
            sidebarCollapsed && 'hidden lg:hidden'
          )}>
            <SharedHover as="nav" radius={6} graceMs={90} className="scrollbar-hidden flex gap-1 overflow-x-auto rounded-[8px] bg-popover p-2 lg:flex-col lg:overflow-y-auto lg:py-4">
              {([
                { id: 'videos' as const, label: t('videos'), count: totalProjectVideoCount, icon: Video },
                { id: 'documents' as const, label: '文档', count: 0, icon: FileText },
                { id: 'photos' as const, label: t('photoAlbums'), count: photoCounts?.photos || 0, icon: Images },
                ...(canShare ? [
                  { id: 'uploads' as const, label: t('collection'), count: uploadsCount || 0, icon: FolderUp },
                ] : []),
                ...(canEdit ? [
                  { id: 'trash' as const, label: t('recycleBin'), count: recycleBinCount || 0, icon: Trash2 },
                ] : []),
              ]).map((item) => {
                const Icon = item.icon
                const active = activeWorkspace === item.id
                const rootDropEnabled = item.id === 'videos' && Boolean(activeFolderId)
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-hover-item=""
                    data-hover-active={active ? 'true' : undefined}
                    onClick={() => {
                      if (item.id === 'photos') changePhotoAlbum(null)
                      if (item.id === 'videos' && activeWorkspace === 'videos' && activeFolderId) {
                        selectFolder(null)
                      } else {
                        changeWorkspace(item.id)
                      }
                    }}
                    onDragEnter={rootDropEnabled ? (event) => { event.preventDefault(); setFolderDropTargetId(null) } : undefined}
                    onDragOver={rootDropEnabled ? (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setFolderDropTargetId(null) } : undefined}
                    onDragLeave={rootDropEnabled ? () => setFolderDropTargetId(undefined) : undefined}
                    onDrop={rootDropEnabled ? (event) => void moveVideoToFolder(event, null) : undefined}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'flex min-w-max items-center gap-2 rounded-md px-3 py-2 text-[14px] transition-colors lg:w-full',
                      rootDropEnabled && folderDropTargetId === null && 'bg-primary/5 ring-2 ring-primary/35',
                      active
                        // 选中行只靠底色区分，字色走中性前景：全仓那套 `bg-accent text-accent-foreground`
                        // 会把主题强调色画进导航文字里，换主题时这一栏跟着变色。
                        ? 'bg-accent text-foreground font-semibold'
                        : 'font-medium text-muted-foreground hover:bg-transparent hover:text-foreground'
                    )}
                  >
                    <Icon className="h-4 w-4" strokeWidth={2.5} />
                    <span>{item.label}</span>
                    {item.count > 0 && <span className="ml-auto tabular-nums text-xs text-muted-foreground">{item.count}</span>}
                  </button>
                )
              })}
            </SharedHover>

            {/* 侧栏下半区（信息区）：自己一枚白色栏面，和上半区之间隔 2px 画布当缝；
                内容左边缘与上半区的工作区入口对齐（px-2 + px-3）。选中素材时版本信息顶替项目信息。
                窄屏这块不显示，项目信息与版本信息仍走主内容下方那列。 */}
            {!infoAreaCollapsed && (
              <section className="scrollbar-hidden hidden rounded-[8px] bg-popover px-2 lg:mt-[2px] lg:block lg:min-h-0 lg:overflow-y-auto" aria-label={selectedVideoGroup ? tv('versionInfo') : t('projectInfoSection')}>
                <div id="photo-version-inspector" hidden={activeWorkspace !== 'photos' || !photoInspector} />
                {activeWorkspace === 'photos' && photoInspector ? null : selectedVideoGroup ? renderVersionInspector(true) : (
                  <div id="project-info-panel" className="px-3 pb-3 pt-3">
                    <ProjectActions project={project} videos={workspaceVideos} onRefresh={fetchProject} bare onShareReview={shareWholeProjectReview} onCreateCollectLink={createCollectLink} onCopyCollectLink={copyCollectLink} onOpenSettings={openSettings} onOpenMembers={openMembers} shares={{ count: sharesCount || 0, active: activeWorkspace === 'shares', onOpen: () => changeWorkspace('shares') }} capabilities={capabilities} canArchiveProject={canArchiveProject} canDeleteProject={canDeleteProject} />
                  </div>
                )}
              </section>
            )}
          </aside>

          <main ref={workspaceRef as React.RefObject<HTMLElement>} id="review-workspace" tabIndex={-1} className="scrollbar-hidden relative min-w-0 overscroll-contain bg-popover p-3 focus:outline-none sm:p-4 lg:min-h-0 lg:overflow-y-auto lg:rounded-[8px]" onContextMenu={event => {
            if (event.defaultPrevented || !(event.target instanceof Element)) return
            if (event.target.closest('button,a,input,textarea,select,img,video,[contenteditable="true"],[role="menu"],[data-video-card],[data-card-context],[data-project-folder]')) return
            event.preventDefault()
            setContextMenu({ x: event.clientX, y: event.clientY })
            setContextMenuOpen(true)
          }}>
            <OverlayMenu
              open={contextMenuOpen}
              onOpenChange={(open) => { if (!open) setContextMenuOpen(false) }}
              label={t('projectActions')}
              anchorPoint={contextMenu}
              placement={{ align: 'start', side: 'bottom', gap: 0 }}
              menuRef={contextMenuRef}
              onKeyDown={handleContextMenuKeyDown}
              returnFocusRef={workspaceRef}
            >
                <SharedHover radius={4} graceMs={80}>
                  {activeWorkspace === 'photos' ? <>
                    {canUploadPhotos && <button type="button" role="menuitem" data-hover-item="" className={CONTEXT_MENU_ITEM_CLASS_NAME} onClick={() => { setContextMenuOpen(false); photoActionsRef.current?.uploadPhotos() }}><Upload className="h-4 w-4" />{photoText('uploadPhotos')}</button>}
                    {canUploadPhotos && (photoAlbumId || canEdit) && <button type="button" role="menuitem" data-hover-item="" className={CONTEXT_MENU_ITEM_CLASS_NAME} onClick={() => { setContextMenuOpen(false); photoActionsRef.current?.uploadFolder() }}><FolderUp className="h-4 w-4" />{photoText('uploadFolder')}</button>}
                    {canEdit && <button type="button" role="menuitem" data-hover-item="" className={CONTEXT_MENU_ITEM_CLASS_NAME} onClick={() => { setContextMenuOpen(false); photoActionsRef.current?.addAlbum() }}><Plus className="h-4 w-4" />{photoText('newAlbum')}</button>}
                    {(canUploadPhotos || canEdit) && <div className={MENU_SEPARATOR_CLASS_NAME} />}
                  </> : <>
                    {canUpload && <>
                      <button type="button" role="menuitem" data-hover-item="" className={CONTEXT_MENU_ITEM_CLASS_NAME} onClick={() => { setContextMenuOpen(false); setUploadRequestFiles(undefined); setUploadRequestFolderId(null); changeWorkspace('videos'); setUploadRequestKey((key) => key + 1) }}><Upload className="h-4 w-4" />上传文件</button>
                      <button type="button" role="menuitem" data-hover-item="" className={CONTEXT_MENU_ITEM_CLASS_NAME} onClick={() => { setContextMenuOpen(false); changeWorkspace('videos'); openFolderUpload() }}><FolderUp className="h-4 w-4" />上传文件夹</button>
                    </>}
                    <div className={MENU_SEPARATOR_CLASS_NAME} />
                    {canEdit && <button type="button" role="menuitem" data-hover-item="" className={CONTEXT_MENU_ITEM_CLASS_NAME} onClick={() => { setContextMenuOpen(false); void createProjectFolder() }}><Plus className="h-4 w-4" />新建文件夹</button>}
                  </>}
                  <button type="button" role="menuitem" data-hover-item="" disabled={workspaceRefreshing} aria-busy={workspaceRefreshing} className={cn(CONTEXT_MENU_ITEM_CLASS_NAME, 'disabled:opacity-60')} onClick={() => { setContextMenuOpen(false); void refreshWorkspace() }}>{workspaceRefreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}{tc('refresh')}</button>
                  {activeWorkspace !== 'photos' && <>
                    <div className={MENU_SEPARATOR_CLASS_NAME} />
                    {canManageSettings && <button type="button" role="menuitem" data-hover-item="" className={CONTEXT_MENU_ITEM_CLASS_NAME} onClick={() => { setContextMenuOpen(false); openSettings('project-details') }}><Settings className="h-4 w-4" />项目设置</button>}
                    <Link href="/studio/team" role="menuitem" data-hover-item="" className={CONTEXT_MENU_ITEM_CLASS_NAME} onClick={() => setContextMenuOpen(false)}><Users className="h-4 w-4" />邀请成员</Link>
                  </>}
                </SharedHover>
            </OverlayMenu>
            <section className={activeWorkspace === 'videos' ? undefined : 'hidden'}>
              {/* 页内播放器与批注栏不在这块里：它们是和素材网格并排的独立竖栏，见 </main> 之后。 */}
              <div>
              {/* 工具栏吸顶：main 才是滚动容器，负边距让它铺满滚动区、内边距补回原来的留白。
                  底色必须是实色，半透明会让下方滚过的卡片透出字影；z 要压过卡片左上角的勾选圈（z-20），
                  又低于卡片菜单那批 fixed z-[50]/z-[70]。
                  窄于 lg 时 main 不滚，吸顶条贴在内容盒顶、上面留出 main 的 padding-top 那条 15px：
                  滚过的卡片会从那条带子里露出来（实测他截图：卡片顶边 css y70 = main 顶边，吸顶条顶边
                  y85 = main 内容区顶边），所以垫一条等高伪元素往上盖。-top-4/h-4 用 rem 而不是字面量 px：
                  它必须永远等于 main 的 sm:p-4，紧凑档把 root 降到 15px 时两者一起变 15px。
                  lg 起改成把吸顶条自己往上顶满那 15px（-mt-4 吃掉 main 的上内边距，-top-4 让吸住的位置
                  和静止位置是同一处，滚动时不会跳 15px），覆盖带随之不再需要。他 10-22 的口径是这一行
                  「高度低一点，内容要高度居中」：那 15px 白在行上面，读起来就是行高 64px、字沉在下面。
                  条子铺满整幅后被 main 的 lg:rounded-[8px] 裁掉两角，所以它看着就是这块栏面的圆角抬头。
                  下沿那 2px 是画布缝（after）：工具栏和它下面的网格都坐在同一块白色栏面上，之间原本
                  只有 16px 同色留白，读起来是一整片；补一条和顶栏/栏面之间同款的画布带，才分成两块。
                  跟着吸顶条一起走，滚过的卡片被这条线切齐。 */}
              <div className="sticky top-0 z-30 -mx-3 mb-4 flex flex-wrap items-center gap-2 bg-popover px-3 py-2 before:pointer-events-none before:absolute before:inset-x-0 before:-top-4 before:h-4 before:bg-popover before:content-[''] lg:-mt-4 lg:-top-4 lg:before:hidden after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-[2px] after:h-[2px] after:bg-background after:content-[''] sm:-mx-4 sm:px-4">
                <SharedHover className="flex flex-wrap items-center gap-2" radius={4} graceMs={90}>
                <VideoDisplayMenu
                  value={videoDisplay}
                  onChange={setVideoDisplay}
                  viewMode={videoViewMode}
                  onViewModeChange={changeVideoViewMode}
                />
                <VideoFieldsMenu
                  showStatusField={videoDisplay.showStatusField}
                  onChange={(showStatusField) => setVideoDisplay((current) => ({ ...current, showStatusField }))}
                />
                <VideoSortMenu value={videoSort} onChange={setVideoSort} />
                <span className={toolbarStyles.separator} aria-hidden="true" />
                {videoSearchOpen || videoQuery ? (
                  <div className="relative w-44">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                    <input
                      autoFocus
                      value={videoQuery}
                      onChange={(event) => setVideoQuery(event.target.value)}
                      onBlur={() => { if (!videoQuery) setVideoSearchOpen(false) }}
                      onKeyDown={(event) => { if (event.key === 'Escape') { setVideoQuery(''); setVideoSearchOpen(false) } }}
                      placeholder={tu('searchAssets')}
                      aria-label={tu('searchAssets')}
                      className="h-8 w-full rounded-md border border-input bg-background pl-8 pr-7 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    {videoQuery && (
                      <button
                        type="button"
                        onClick={() => { setVideoQuery(''); setVideoSearchOpen(false) }}
                        aria-label={tu('clearSearch')}
                        className="absolute right-1.5 top-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    data-hover-item=""
                    className={toolbarStyles.iconButton}
                    onClick={() => setVideoSearchOpen(true)}
                    aria-label={tu('searchAssets')}
                    title={tu('searchAssets')}
                  >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" focusable="false" aria-hidden="true">
                      <path
                        fillRule="evenodd"
                        clipRule="evenodd"
                        d="M15.596 14.535a6.5 6.5 0 1 0-1.06 1.06l4.184 4.185a.75.75 0 1 0 1.06-1.06l-4.184-4.185ZM15.5 10.5a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z"
                        fill="currentColor"
                      />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  data-hover-item=""
                  className={toolbarStyles.iconButton}
                  onClick={openVideoUpload}
                  aria-label={tu('upload')}
                  title={tu('upload')}
                >
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" focusable="false" aria-hidden="true">
                    <path
                      d="M12.75 6.75a.75.75 0 0 0-1.5 0v4.5h-4.5a.75.75 0 0 0 0 1.5h4.5v4.5a.75.75 0 0 0 1.5 0v-4.5h4.5a.75.75 0 0 0 0-1.5h-4.5v-4.5Z"
                      fill="currentColor"
                    />
                  </svg>
                </button>
                </SharedHover>
              </div>
              {!activeFolderId && !videoDisplay.flattenFolders && projectFolders.length > 0 && (
                <section className="mb-4">
                  <ProjectGroupHeader
                    countLabel={`${projectFolders.length} 个文件夹`}
                    sizeLabel={formatFileSize(folderGroupSize).replace(' KB', ' kB')}
                    collapsed={folderSectionCollapsed}
                    onToggleCollapsed={() => setFolderSectionCollapsed((current) => !current)}
                    checked={allFoldersSelected}
                    indeterminate={!allFoldersSelected && someFoldersSelected}
                    onToggleChecked={toggleAllFoldersSelected}
                    selectAllLabel="选择全部文件夹"
                    collapseLabel={folderSectionCollapsed ? `展开 ${projectFolders.length} 个文件夹` : `折叠 ${projectFolders.length} 个文件夹`}
                  />
                  {!folderSectionCollapsed && (
                  <div className="grid content-start gap-[16px]" style={{ gridTemplateColumns: VIDEO_GRID_TEMPLATE[videoDisplay.size] }} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }} onDrop={(event) => void moveVideoToFolder(event, null)}>
                  {projectFolders.map((folder) => {
                    const count = folderCountsById.get(folder.id) ?? 0
                    return (
                      <ProjectFolderCard
                        key={folder.id}
                        folder={folder}
                        coverUrls={folderCoverUrls[folder.id] || []}
                        count={count}
                        showInfo={videoDisplay.showInfo}
                        titleLines={videoDisplay.titleLines}
                        maxWidth={VIDEO_CARD_MAX_WIDTH[videoDisplay.size]}
                        menuOpen={folderMenu?.id === folder.id}
                        menuButtonRef={folderMenuTriggerRef}
                        dropTarget={folderDropTargetId === folder.id}
                        selected={selectedFolderIds.has(folder.id)}
                        onToggleSelected={() => toggleFolderSelected(folder.id)}
                        onOpen={() => selectFolder(folder.id)}
                        onMenuClick={(event) => {
                          event.stopPropagation()
                          folderMenuTriggerRef.current = event.currentTarget
                          setFolderShareMenuId(null)
                          setFolderMenu((current) => current?.id === folder.id ? current : { id: folder.id })
                          setFolderMenuOpen((current) => !(current && folderMenu?.id === folder.id))
                        }}
                        onDragEnter={(event) => { event.preventDefault(); setFolderDropTargetId(folder.id) }}
                        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setFolderDropTargetId(folder.id) }}
                        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFolderDropTargetId(undefined) }}
                        onDrop={(event) => void moveVideoToFolder(event, folder.id)}
                      />
                    )
                  })}
                  </div>
                  )}
                </section>
              )}
              {folderMenu && (() => {
                const folder = projectFolders.find((item) => item.id === folderMenu.id)
                if (!folder) return null
                const menuItemClass = 'flex w-full items-center gap-3 rounded-sm px-3 py-2 text-left text-sm transition-colors hover:bg-transparent focus-visible:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
                return (
                  <OverlayMenu
                    open={folderMenuOpen}
                    onOpenChange={(open) => { if (!open) closeFolderMenu(false) }}
                    label={`${folder.name} 文件夹操作`}
                    placement={{ align: 'end', side: 'bottom', gap: 6 }}
                    triggerRef={folderMenuTriggerRef}
                    menuRef={folderMenuRef}
                    onKeyDown={handleFolderMenuKeyDown}
                    onEscape={() => {
                      if (!folderShareMenuId) return false
                      setFolderShareMenuId(null)
                      folderMenuRef.current?.querySelector<HTMLElement>('[data-submenu-trigger="folder-share"]')?.focus()
                      return true
                    }}
                  >
                    <SharedHover radius={4} graceMs={80}>
                      <div className="relative" onMouseEnter={() => setFolderShareMenuId(folder.id)} onMouseLeave={() => setFolderShareMenuId(null)}>
                        <button type="button" role="menuitem" data-hover-item="" className={menuItemClass} data-submenu-trigger="folder-share" onClick={(event) => { event.stopPropagation(); setFolderShareMenuId(folder.id); focusFolderShareMenu(true) }} aria-haspopup="menu" aria-expanded={folderShareMenuId === folder.id}>
                          <Share2 className="h-4 w-4" /><span className="flex-1">分享</span><ChevronRight className="h-4 w-4 text-muted-foreground" />
                        </button>
                        {retainedFolderShareId.value === folder.id && (
                          <div
                            ref={folderShareSubmenuRef}
                            role="menu"
                            aria-label={`${folder.name} 分享类型`}
                            aria-hidden={folderShareMenuId !== folder.id || undefined}
                            inert={folderShareMenuId !== folder.id || undefined}
                            data-submenu-panel="folder-share"
                            data-submenu-state={folderShareMenuId === folder.id ? 'open' : 'closed'}
                            className={cn(motion.submenu, 'absolute left-full top-0 z-[100] -ml-px w-40 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-xl')}
                          >
                            <SharedHover radius={4} graceMs={80}>
                              <button type="button" role="menuitem" data-hover-item="" className={menuItemClass} onClick={() => openObjectShare('REVIEW', { scopeType: 'FOLDER', scopeId: folder.id, name: folder.name })}><MessageSquare className="h-4 w-4" />审阅分享</button>
                              <button type="button" role="menuitem" data-hover-item="" className={menuItemClass} onClick={() => openObjectShare('DELIVERY', { scopeType: 'FOLDER', scopeId: folder.id, name: folder.name })}><PackageCheck className="h-4 w-4" />交付分享</button>
                            </SharedHover>
                          </div>
                        )}
                      </div>
                      <button type="button" role="menuitem" data-hover-item="" className={menuItemClass} onClick={() => openFolderInNewTab(folder.id)}>
                        <ExternalLink className="h-4 w-4" />新标签页打开
                      </button>
                      <button type="button" role="menuitem" data-hover-item="" className={menuItemClass} onClick={() => void copyFolderShareLink(folder.id, folder.name)}>
                        {copiedFolderId === folder.id ? <Check className="h-4 w-4 text-success" /> : <Link2 className="h-4 w-4" />}
                        {copiedFolderId === folder.id ? tc('copied') : '复制文件链接'}
                      </button>
                      <div className={MENU_SEPARATOR_CLASS_NAME} />
                      <button type="button" role="menuitem" data-hover-item="" className={menuItemClass} onClick={() => void downloadFolderZip(folder.id)}>
                        <Package className="h-4 w-4" />打包下载
                      </button>
                      <button type="button" role="menuitem" data-hover-item="" className={menuItemClass} onClick={() => void downloadFolderOriginals(folder.id)}>
                        <Download className="h-4 w-4" />下载原文件
                      </button>
                      {canEdit && (
                        <>
                          <button type="button" role="menuitem" data-hover-item="" className={menuItemClass} onClick={() => void renameProjectFolder(folder)}>
                            <Pencil className="h-4 w-4" />重命名
                          </button>
                          <div className={MENU_SEPARATOR_CLASS_NAME} />
                          <button type="button" role="menuitem" className={cn(menuItemClass, 'text-destructive hover:bg-destructive/10')} onClick={() => void deleteProjectFolder(folder.id)}>
                            <Trash2 className="h-4 w-4" />放入回收站
                          </button>
                        </>
                      )}
                    </SharedHover>
                  </OverlayMenu>
                )
              })()}
              <input ref={folderUploadInputRef} type="file" multiple accept={VIDEO_INPUT_ACCEPT} className="hidden" onChange={handleFolderUpload} {...({ webkitdirectory: '', directory: '' } as any)} />
              <AdminVideoManager
                projectId={project.id}
                projectTitle={project.title}
                collectionTargets={canEdit && canShare ? overwriteTargets : undefined}
                onCollectionPromoted={() => setCollectionRefreshKey(key => key + 1)}
                canUpload={canUpload}
                canDelete={canDeleteContent}
                videos={visibleWorkspaceVideos}
                projectStatus={project.status}
                restrictToLatestVersion={project.restrictCommentsToLatestVersion}
                onRefresh={fetchProject}
                sortMode={videoSort.field === 'name' ? 'alphabetical' : 'status'}
                sortField={videoSort.field}
                sortDir={videoSort.dir}
                cardSize={videoDisplay.size}
                thumbAspect={videoDisplay.aspect}
                thumbFit={videoDisplay.fit}
                showCardInfo={videoDisplay.showInfo}
                showStatusField={videoDisplay.showStatusField}
                titleLines={videoDisplay.titleLines}
                viewMode={videoViewMode}
                maxRevisions={project.maxRevisions}
                enableRevisions={project.enableRevisions}
                comments={projectComments}
                uploadRequestKey={uploadRequestKey}
                uploadRequestFiles={uploadRequestFiles}
                uploadRequestFolderId={uploadRequestFolderId}
                selectionToolbarTargetId="video-selection-toolbar"
                folders={projectFolders.map((folder) => ({ id: folder.id, name: folder.name }))}
                folderSelection={!activeFolderId && !videoDisplay.flattenFolders && projectFolders.length > 0 ? {
                  selectedIds: selectedFolderIds,
                  totalCount: projectFolders.length,
                  selectedVideos: (project.videos || []).filter((video: any) => (
                    video.folderId && selectedFolderIds.has(video.folderId) && !(video.status === 'PROCESSING' && video.sourceUpload?.id)
                  )),
                  canDelete: canEdit,
                  onClear: () => setSelectedFolderIds(new Set()),
                  onSelectAll: () => setSelectedFolderIds(new Set(projectFolders.map((folder) => folder.id))),
                  onDeleteSelected: deleteSelectedFolders,
                  onDownloadSingleFolderZip: downloadFolderZip,
                } : undefined}
                onMoveSelection={moveVideoGroups}
                emptyMessage={videoFiltersActive ? tu('noMatchingAssets') : undefined}
                onShowVideoInfo={showVersionInfo}
                onOpenInPlayerPane={reviewPaneMounted ? showVersionInfo : undefined}
                onCreateShare={(preset, target) => openObjectShare(preset, target)}
              />
                </div>
            </section>

            {activeWorkspace === 'documents' && (
              <section>
                <ProjectDocsWorkspace projectId={project.id} resetKey={docsResetKey} />
              </section>
            )}

            <section className={activeWorkspace === 'photos' ? undefined : 'hidden'}>
              <AdminPhotoManager actionsRef={photoActionsRef} projectId={project.id} albumId={photoAlbumId} onAlbumChange={changePhotoAlbum}
                onCountsChange={handlePhotoCounts} onAlbumsChange={setPhotoAlbums} active={activeWorkspace === 'photos'} canEdit={canEdit}
                canUpload={canUpload} canDelete={canDeleteContent} canShare={canShare} enableRevisions={Boolean(project.enableRevisions)}
                projectApproved={project.status === 'APPROVED'} refreshKey={workspaceRefreshKey}
                viewerVisible={photoViewer} commentsVisible={photoComments && !project.hideFeedback} onOpenViewer={openPhotoViewer}
                onInspectorChange={setPhotoInspector} onChange={() => { void fetchProject(); setRecycleBinRefreshKey(key => key + 1) }} />
            </section>

            {canShare && (<>
            <section id="collection-inbox" className={activeWorkspace === 'uploads' ? 'scroll-mt-4' : 'hidden'}>
              <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
                <span className={iconBadgeClassName}><FolderUp className={iconBadgeIconClassName} /></span>
                {t('collection')}
                {uploadsCount !== null && <span className={countBadgeClassName}>{uploadsCount}</span>}
              </h2>
              {project.allowReverseShare ? (
                <ProjectUploadsBlock key={`uploads-${workspaceRefreshKey}`} projectId={project.id} projectTitle={project.title} canPromote={canEdit} refreshKey={collectionRefreshKey} onCountChange={handleUploadsCount} videoTargets={overwriteTargets} folders={projectFolders} onRefreshProject={fetchProject} />
              ) : (
                <div className="rounded-md border border-dashed border-border px-4 py-8 text-center">
                  <FolderUp className="mx-auto h-7 w-7 text-muted-foreground" />
                  <p className="mt-3 text-sm font-medium">{t('collectionDisabledTitle')}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{t('collectionDisabledDescription')}</p>
                  <Link href={`/studio/projects/${id}/settings`}><Button variant="outline" size="sm" className="mt-4">{t('enableCollection')}</Button></Link>
                </div>
              )}
            </section>

            <section className={activeWorkspace === 'trash' ? undefined : 'hidden'}>
              <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
                <span className={iconBadgeClassName}><Trash2 className={iconBadgeIconClassName} /></span>
                {t('recycleBin')}
                {recycleBinCount !== null && <span className={countBadgeClassName}>{recycleBinCount}</span>}
              </h2>
              <RecycleBinBlock key={`${recycleBinRefreshKey}-${workspaceRefreshKey}`} projectId={project.id} onCountChange={setRecycleBinCount} onRestored={fetchProject} />
            </section>

            <section className={activeWorkspace === 'shares' ? undefined : 'hidden'}>
              <div className="mb-4">
                <h2 className="flex items-center gap-2 text-lg font-semibold">
                  <span className={iconBadgeClassName}><Share2 className={iconBadgeIconClassName} /></span>
                  {t('shareWorkspace')}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">管理项目、文件夹、视频和收录链接</p>
              </div>
              <ShareLinksPanel key={`shares-${workspaceRefreshKey}`} project={project} onCountChange={setSharesCount} />
            </section>
            </>)}
          </main>

          {/* 页内审阅的两块面板：和素材网格同级的网格子项，宽屏时是并排的等高竖栏
              （对标的「资产查看器 | 资产详细信息」就是这个形状）；窄屏没有并排余量，退化成网格下方通栏，
              所以面板的划开边框从 border-l 换成 border-t。列模板见 SHELL_GRID_COLS，
              每条边界一枚可拖分离器（对标「分离器」）：宽屏时边界那条 2px 轨道空着不画，
              让画布透出来当两块白色栏面之间的缝，hover／聚焦才亮一条 2px 主色提示可拖。播放器关着时只剩左边那一枚。 */}
          {(reviewPaneMounted || reviewCommentsMounted) && (
            <ShellColumnSeparator
              label={t('shellResizeGrid')}
              value={reviewPaneMounted ? shellCols.player : shellCols.comments}
              onDrag={dragGridEdge}
              onReset={resetShellCols}
              className="lg:flex"
            />
          )}
          {reviewPaneMounted && (activeWorkspace === 'photos'
            ? <section id="photo-inline-viewer" aria-label={photoText('openViewer')} className="relative min-h-[300px] min-w-0 overflow-hidden rounded-lg bg-popover empty:after:grid empty:after:h-full empty:after:place-content-center empty:after:text-sm empty:after:text-muted-foreground empty:after:content-[attr(data-placeholder)] lg:min-h-0" data-placeholder={photoText('selectToReview')} />
            : renderReviewPane())}
          {reviewCommentsMounted && reviewPaneMounted && (
            <ShellColumnSeparator
              label={t('shellResizePlayer')}
              value={shellCols.player}
              onDrag={dragPlayerEdge}
              onReset={resetShellCols}
              className="lg:hidden xl:flex"
            />
          )}
          {reviewCommentsMounted && (activeWorkspace === 'photos'
            ? <section id="photo-inline-comments" aria-label={photoText('comments')} className="relative min-h-[260px] min-w-0 overflow-hidden rounded-lg bg-popover empty:after:grid empty:after:h-full empty:after:place-content-center empty:after:text-sm empty:after:text-muted-foreground empty:after:content-[attr(data-placeholder)] lg:min-h-0" data-placeholder={photoText('selectToReview')} />
            : renderReviewCommentsPane(!reviewPaneMounted))}

          {/* 宽屏不再占右列：版本信息已搬进左侧项目侧栏的下半区，这块只服务窄屏。 */}
          <aside className="scrollbar-hidden border-t border-border p-3 lg:hidden">
            {selectedVideoGroup ? renderVersionInspector(false) : (
              <ProjectActions project={project} videos={workspaceVideos} onRefresh={fetchProject} onShareReview={shareWholeProjectReview} onCreateCollectLink={createCollectLink} onCopyCollectLink={copyCollectLink} onOpenSettings={openSettings} onOpenMembers={openMembers} shares={{ count: sharesCount || 0, active: activeWorkspace === 'shares', onOpen: () => changeWorkspace('shares') }} capabilities={capabilities} canArchiveProject={canArchiveProject} canDeleteProject={canDeleteProject} />
            )}
          </aside>
        </div>
      </div>

      <Dialog
        open={retainedRollbackTarget.open}
        onOpenChange={(open) => {
          if (!open && !rollingBackVideoId) {
            setRollbackTarget(null)
            setRollbackError('')
          }
        }}
      >
        <DialogContent className="sm:max-w-md" hideClose={Boolean(rollingBackVideoId)}>
          <DialogHeader>
            <DialogTitle>{t('rollbackVersionTitle', { version: retainedRollbackTarget.value?.versionLabel || '' })}</DialogTitle>
            <DialogDescription className="leading-6">
              {t('rollbackVersionDescription', {
                version: retainedRollbackTarget.value?.versionLabel || '',
                previousVersion: selectedVideoGroup?.videos[1]?.versionLabel || '',
              })}
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-md border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-sm leading-6 text-foreground">
            {t('rollbackVersionCommentWarning', {
              count: retainedRollbackTarget.value ? countVideoComments(projectComments, retainedRollbackTarget.value.id) : 0,
            })}
          </div>

          {rollbackError && (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {rollbackError}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={Boolean(rollingBackVideoId)}
              onClick={() => {
                setRollbackTarget(null)
                setRollbackError('')
              }}
            >
              {tc('cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={Boolean(rollingBackVideoId)}
              onClick={rollbackLatestVersion}
            >
              {rollingBackVideoId
                ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                : <RotateCcw className="mr-2 h-4 w-4" />}
              {rollingBackVideoId ? t('rollingBackVersion') : t('confirmRollbackVersion')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CreateShareDialog projectId={project.id} open={retainedShareDialog.open} preset={retainedShareDialog.value?.preset || 'REVIEW'} target={retainedShareDialog.value?.target || null} initialMode={retainedShareDialog.value?.mode} hideFeedback={Boolean(project.hideFeedback)} onOpenChange={(open) => { if (!open) setShareDialog(null) }} onCreated={() => window.dispatchEvent(new Event('shareLinksChanged'))} />
      {retainedOverlay.value?.kind === 'settings' && (
        <ProjectSettingsPanel
          projectId={project.id}
          variant="overlay"
          initialSection={retainedOverlay.value.section}
          open={retainedOverlay.open}
          onClose={closeOverlay}
          onSaved={fetchProject}
        />
      )}
      {retainedOverlay.value?.kind === 'members' && (
        <ProjectMembersPanel
          projectId={project.id}
          projectTitle={project.title}
          open={retainedOverlay.open}
          onClose={closeOverlay}
          onMembersChange={fetchProject}
        />
      )}
      <div ref={selectionBarHostRef} id="video-selection-toolbar" className="pointer-events-none fixed bottom-0 left-0 right-0 z-50 empty:hidden" />
    </div>
  )
  return <DownloadRestrictionProvider value={setDownloadLimit}>{workspace}</DownloadRestrictionProvider>
}
