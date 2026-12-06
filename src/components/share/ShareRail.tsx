'use client'

import { useTranslations } from 'next-intl'
import { InitialsAvatar } from '@/components/InitialsAvatar'
import RailSupport from '@/components/RailSupport'
import RailWhatsNew from '@/components/RailWhatsNew'
import RailAccountMenu from '@/components/RailAccountMenu'
import { AuthProvider } from '@/components/AuthProvider'

export type ShareCategory = 'video' | 'images' | 'docs'

export interface ShareCategoryCounts {
  videos: number | null
  images: number | null
  docs: number | null
}

export function parseShareCategory(value: string | null | undefined): ShareCategory {
  return value === 'images' || value === 'docs' ? value : 'video'
}

const RAIL_ICON_BUTTON = 'flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-lg outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card'

function formatBadge(count: number | null): string {
  if (count == null) return '—'
  return count > 99 ? '99+' : String(count)
}

function categoryLabel(t: ReturnType<typeof useTranslations>, category: ShareCategory): string {
  if (category === 'images') return t('tabImages')
  if (category === 'docs') return t('tabDocs')
  return t('tabVideo')
}

function CategoryIcon({ category, size }: { category: ShareCategory; size: number }) {
  if (category === 'images') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path
          d="M7 4.2A2.2 2.2 0 0 1 9.2 2H18a3 3 0 0 1 3 3v8.8a2.2 2.2 0 0 1-2.2 2.2h-.3V7.5A3.5 3.5 0 0 0 15 4H7.3v.2H7Z"
          opacity="0.55"
        />
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M5.5 5.5h9.5A2.5 2.5 0 0 1 17.5 8v10.5A2.5 2.5 0 0 1 15 21H5.5A2.5 2.5 0 0 1 3 18.5V8a2.5 2.5 0 0 1 2.5-2.5Zm2.2 3.2a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8Zm7.7 9.4-3-4a.85.85 0 0 0-1.35-.02l-1.8 2.24-1.15-1.28a.85.85 0 0 0-1.28.02L4.9 18.1h10.5Z"
        />
      </svg>
    )
  }
  if (category === 'docs') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M6.8 2.5h6.7c.5 0 .98.2 1.33.55l3.62 3.62c.35.35.55.83.55 1.33v10.7a2.8 2.8 0 0 1-2.8 2.8H6.8A2.8 2.8 0 0 1 4 18.7V5.3a2.8 2.8 0 0 1 2.8-2.8Zm6.4 1.8v2.6a1.1 1.1 0 0 0 1.1 1.1h2.6l-3.7-3.7ZM7.8 10.6a.85.85 0 0 0 0 1.7h4.2a.85.85 0 1 0 0-1.7H7.8Zm0 3.3a.85.85 0 0 0 0 1.7h8.4a.85.85 0 1 0 0-1.7H7.8Zm0 3.3a.85.85 0 0 0 0 1.7h6.1a.85.85 0 1 0 0-1.7H7.8Z"
        />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M5.5 4h2.1l-1.5 3.4h2.5L10.1 4h2.8l-1.5 3.4h2.5L15.4 4h3.1A2.5 2.5 0 0 1 21 6.5V8H3V6.5A2.5 2.5 0 0 1 5.5 4ZM3 9.6h18v7.9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5V9.6Zm7.3 2.5a.7.7 0 0 0-1.05.61v3.78a.7.7 0 0 0 1.05.61l3.3-1.89a.7.7 0 0 0 0-1.22l-3.3-1.89Z"
      />
    </svg>
  )
}

function categoryTitle(t: ReturnType<typeof useTranslations>, category: ShareCategory, count: number | null): string {
  const label = categoryLabel(t, category)
  if (category === 'docs' && count == null) return `${label} · ${t('notAvailableYet')}`
  return count == null ? label : `${label} · ${count}`
}

function CategoryButton({
  category, active, count, countPlaceholder, unavailable, onSelect,
}: {
  category: ShareCategory
  active: boolean
  count: number | null
  countPlaceholder?: boolean
  unavailable?: boolean
  onSelect: (category: ShareCategory) => void
}) {
  const t = useTranslations('share')
  const label = categoryLabel(t, category)
  return (
    <button
      type="button"
      data-share-category={category}
      data-share-unavailable={unavailable ? 'true' : undefined}
      aria-label={categoryTitle(t, category, count)}
      aria-pressed={active}
      onClick={() => onSelect(category)}
      className={`${RAIL_ICON_BUTTON} group relative ${active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
    >
      <span className="relative flex h-[22px] w-[22px] items-center justify-center">
        <CategoryIcon category={category} size={20} />
        <span
          data-share-count={category}
          className={`pointer-events-none absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-semibold leading-none tabular-nums ${
            countPlaceholder || count == null
              ? 'bg-muted text-muted-foreground'
              : active
                ? 'bg-primary text-primary-foreground'
                : 'bg-muted text-muted-foreground'
          }`}
        >
          {formatBadge(count)}
        </span>
      </span>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-xs font-medium text-foreground opacity-0 shadow-elevation-md transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none"
      >
        {label}{unavailable ? ` · ${t('notAvailableYet')}` : ''}
      </span>
    </button>
  )
}

/** 公开分享页的媒体分类栏：与登录态、团队身份无关，三个分类始终在位。 */
export default function ShareRail({
  active,
  counts,
  onSelect,
  whatsNewEnabled = false,
  accountMenuEnabled = false,
  belowTopBar = false,
  onRequireLogin,
  externalViewerName = null,
  externalViewerAvatarUrl = null,
}: {
  active: ShareCategory
  counts: ShareCategoryCounts
  onSelect: (category: ShareCategory) => void
  /** 新增功能是登录态数据；匿名保留入口、显示登录提示，不发注定 401 的请求。 */
  whatsNewEnabled?: boolean
  /** 头像/团队菜单只在团队成员身份下出现；匿名用 44px 空位保持底部布局稳定。 */
  accountMenuEnabled?: boolean
  /** 审片页顶栏通栏高 50px，桌面窄栏从顶栏下方开始铺到底部；列表/密码门/错误态保持全高。 */
  belowTopBar?: boolean
  /** 未登录访客点击底部头像时弹出登录框。 */
  onRequireLogin?: () => void
  /** 已登录外部访客（非团队成员）的显示名，展示首字母头像但不挂载后台团队菜单。 */
  externalViewerName?: string | null
  /** 已登录外部访客的头像地址。 */
  externalViewerAvatarUrl?: string | null
}) {
  const t = useTranslations('share')
  return (
    <aside
      data-share-rail
      aria-label={t('mediaNav')}
      className={`z-40 hidden w-[56px] shrink-0 flex-col items-center gap-2 bg-background py-3 lg:flex lg:rounded-br-[8px] ${
        belowTopBar
          ? 'lg:fixed lg:bottom-0 lg:left-0 lg:top-[52px] lg:rounded-tr-[4px]'
          : 'relative h-full'
      }`}
      style={{ backgroundImage: 'var(--share-rail-gradient)' }}
    >
      <nav aria-label={t('mediaNav')} className="flex flex-col items-center gap-2">
        <CategoryButton category="video" active={active === 'video'} count={counts.videos} onSelect={onSelect} />
        <CategoryButton category="images" active={active === 'images'} count={counts.images} onSelect={onSelect} />
        <CategoryButton category="docs" active={active === 'docs'} count={counts.docs} countPlaceholder unavailable onSelect={onSelect} />
      </nav>

      <div className="flex-1" aria-hidden />

      <RailSupport className={RAIL_ICON_BUTTON} />
      <RailWhatsNew className={RAIL_ICON_BUTTON} enabled={whatsNewEnabled} disabledMessage={t('whatsNewLoginRequired')} />
      <div className="flex h-[44px] w-[44px] shrink-0 items-center justify-center">
        {accountMenuEnabled ? (
          <AuthProvider requireAuth={false}>
            <RailAccountMenu showTheme={false} />
          </AuthProvider>
        ) : externalViewerName ? (
          <InitialsAvatar
            name={externalViewerName}
            src={externalViewerAvatarUrl}
            size="sm"
            className="h-[32px] w-[32px] rounded-lg text-[13px]"
            title={externalViewerName}
          />
        ) : (
          <button
            type="button"
            onClick={onRequireLogin}
            aria-label={t('login')}
            title={t('login')}
            disabled={!onRequireLogin}
            className={`${RAIL_ICON_BUTTON} text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50`}
          >
            <svg
              width={22}
              height={22}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9.5" />
              <circle cx="12" cy="9.4" r="2.7" />
              <path d="M6.8 18.8c1.1-2.2 3-3.4 5.2-3.4s4.1 1.2 5.2 3.4" />
            </svg>
          </button>
        )}
      </div>
    </aside>
  )
}

/** 手机/平板宽度没有竖栏，同一套分类放在内容顶部。 */
export function ShareMobileTabs({
  active,
  counts,
  onSelect,
}: {
  active: ShareCategory
  counts: ShareCategoryCounts
  onSelect: (category: ShareCategory) => void
}) {
  const t = useTranslations('share')
  return (
    <div
      data-share-tabs
      role="tablist"
      aria-label={t('mediaNav')}
      className="flex h-[52px] shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-background px-2 lg:hidden"
    >
      {(['video', 'images', 'docs'] as ShareCategory[]).map((category) => {
        const isActive = active === category
        const count = category === 'video' ? counts.videos : category === 'images' ? counts.images : counts.docs
        const placeholder = category === 'docs' && count == null
        return (
          <button
            key={category}
            type="button"
            role="tab"
            aria-selected={isActive}
            data-share-category={category}
            onClick={() => onSelect(category)}
            className={`flex h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
              isActive ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
            }`}
          >
            <CategoryIcon category={category} size={16} />
            <span>{categoryLabel(t, category)}</span>
            <span
              className={`min-w-4 rounded-full px-1 text-center text-[10px] font-medium leading-4 tabular-nums ${
                isActive ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'
              }`}
            >
              {formatBadge(count)}
            </span>
            {placeholder && <span className="sr-only">{t('notAvailableYet')}</span>}
          </button>
        )
      })}
    </div>
  )
}
