'use client'

import type { CSSProperties, ReactNode } from 'react'
import ShareRail, { ShareMobileTabs, type ShareCategory, type ShareCategoryCounts } from './ShareRail'

/**
 * 公开分享页的统一外壳：桌面左侧 56px 分类栏，手机顶部分类条。
 * loading、密码门、错误态、视频/图片/文档列表、审片页共用它，列宽从首帧就固定。
 */
export default function ShareShell({
  active,
  counts,
  onSelect,
  whatsNewEnabled = false,
  accountMenuEnabled = false,
  videoListSurface = false,
  reviewSurface = false,
  onRequireLogin,
  externalViewerName = null,
  externalViewerAvatarUrl = null,
  children,
}: {
  active: ShareCategory
  counts: ShareCategoryCounts
  onSelect: (category: ShareCategory) => void
  whatsNewEnabled?: boolean
  accountMenuEnabled?: boolean
  /** 公开分享的视频列表页画布单独走白色，不波及审片/密码/错误状态。 */
  videoListSurface?: boolean
  /** 审片页的窄栏单独调色，不波及视频列表/密码/错误状态。 */
  reviewSurface?: boolean
  onRequireLogin?: () => void
  externalViewerName?: string | null
  externalViewerAvatarUrl?: string | null
  children: ReactNode
}) {
  return (
    <div
      data-share-shell
      data-share-review-surface={reviewSurface ? '' : undefined}
      className="fixed inset-0 flex overflow-hidden bg-background"
      style={{ '--share-tabs-height': '52px' } as CSSProperties}
    >
      <ShareRail
        active={active}
        counts={counts}
        onSelect={onSelect}
        whatsNewEnabled={whatsNewEnabled}
        accountMenuEnabled={accountMenuEnabled}
        belowTopBar={reviewSurface}
        onRequireLogin={onRequireLogin}
        externalViewerName={externalViewerName}
        externalViewerAvatarUrl={externalViewerAvatarUrl}
      />
      <div
        data-share-video-list={videoListSurface ? '' : undefined}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <ShareMobileTabs active={active} counts={counts} onSelect={onSelect} />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>
      </div>
    </div>
  )
}
