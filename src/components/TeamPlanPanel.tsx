'use client'

import { type TeamGiftInfo } from '@/lib/beta-gift'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import BetaGiftNotice from '@/components/BetaGiftNotice'
import { useEffect, useState } from 'react'
import { Building2, Check, HardDrive, Headphones, Minus, ShieldCheck, Sparkles, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { apiFetch } from '@/lib/api-client'
import { openEnterpriseSupport } from '@/lib/enterprise-support'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

export type TeamPlanPanelProps = {
  teamId: string
  teamName: string
  teamStatus: string
  entitlements?: TeamGiftInfo & {
    displayPlan: 'FREE' | 'ENTERPRISE'
    entitlementTier: 'ENTERPRISE' | 'LEGACY_PRESERVED' | 'FREE'
    isEnterprise: boolean
    hasLegacyEntitlement: boolean
    canPlay1080p?: boolean
  }
}

type OverviewStats = {
  team: { id: string; status: string }
  quota: { maxMembers: number; maxProjects: number; maxVideos: number; maxStorageGB: number }
  usage: {
    members: number
    projects: number
    videos: number
    usedBytes: string
    recycleBinBytes: string
  }
  entitlements?: TeamPlanPanelProps['entitlements']
}

type ComparisonRow = {
  feature: string
  free: boolean | string
  enterprise: boolean | string
  highlight?: boolean
}

const COMPARISON_ROWS: ComparisonRow[] = [
  { feature: '720P 视频审阅', free: true, enterprise: true },
  { feature: '1080P 高清审阅', free: false, enterprise: true, highlight: true },
  { feature: '原画质视频审阅', free: false, enterprise: true, highlight: true },
  { feature: '视频 / 原文件下载', free: false, enterprise: true, highlight: true },
  { feature: '批量 / 文件夹打包下载', free: false, enterprise: true, highlight: true },
  { feature: '审阅素材下载', free: false, enterprise: true, highlight: true },
  { feature: '普通公开评论', free: true, enterprise: true },
  { feature: '内部评论', free: false, enterprise: true, highlight: true },
  { feature: '逐帧审阅', free: true, enterprise: true },
  { feature: '时间点评论', free: true, enterprise: true },
  { feature: '画面批注', free: true, enterprise: true },
  { feature: '分享审阅', free: true, enterprise: true },
]

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  const amount = value / 1024 ** index
  return `${amount >= 10 || index === 0 ? amount.toFixed(0) : amount.toFixed(2)} ${units[index]}`
}

export default function TeamPlanPanel({ teamId, teamName, teamStatus, entitlements: initialEntitlements }: TeamPlanPanelProps) {
  const [overview, setOverview] = useState<OverviewStats | null>(null)
  const [loading, setLoading] = useState(true)
  const giftRevision = useBetaGiftBoundary(overview?.entitlements ?? initialEntitlements)
  const showSkeleton = useSmoothLoading(loading)

  useEffect(() => {
    let version = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = async () => {
      const current = ++version
      try {
        const res = await apiFetch(`/api/teams/${teamId}/overview`, { cache: 'no-store' })
        const data = res.ok ? await res.json() as OverviewStats : null
        if (version === current) setOverview(data?.team?.id === teamId ? data : null)
      } catch {
        if (version === current) setOverview(null)
      } finally {
        if (version === current) setLoading(false)
      }
    }
    const resume = () => {
      if (document.visibilityState !== 'visible') return
      clearTimeout(timer)
      timer = setTimeout(refresh, 60)
    }
    setOverview(null)
    setLoading(true)
    void refresh()
    window.addEventListener('focus', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      version++
      clearTimeout(timer)
      window.removeEventListener('focus', resume)
      window.removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [teamId, giftRevision, initialEntitlements?.entitlementTier, initialEntitlements?.canPlay1080p])

  const resolvedEntitlements = overview?.entitlements ?? initialEntitlements
  const isEnterprise = resolvedEntitlements?.isEnterprise ?? false
  const hasLegacy = resolvedEntitlements?.hasLegacyEntitlement ?? false
  const currentVersionLabel = isEnterprise ? '企业版' : '免费版'
  const currentStatus = overview?.team.status ?? teamStatus
  const statusLabel = currentStatus !== 'ACTIVE' ? '已停用' : '正常有效'

  const liveBytes = overview ? Number(overview.usage.usedBytes) : 0
  const recycleBytes = overview ? Number(overview.usage.recycleBinBytes) : 0
  const usedBytes = liveBytes + recycleBytes
  const maxStorageGB = overview?.quota.maxStorageGB ?? 10
  const capacityBytes = maxStorageGB > 0 ? maxStorageGB * 1024 ** 3 : 0
  const storagePct = capacityBytes > 0 ? Math.min(100, (usedBytes / capacityBytes) * 100) : 0

  const membersUsed = overview?.usage.members ?? 0
  const maxMembers = overview?.quota.maxMembers ?? 5
  const memberPct = maxMembers > 0 ? Math.min(100, (membersUsed / maxMembers) * 100) : 0

  return (
    <div lang="zh-CN" className="space-y-6">
      {/* Top MD3 Summary Card */}
      <Card className="overflow-hidden rounded-2xl border-border/80 bg-card shadow-sm">
        <CardContent className="p-6">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs font-medium text-muted-foreground">
                  <Building2 className="h-3.5 w-3.5" />
                  {teamName}
                </span>
                <span
                  data-testid="team-plan-badge"
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
                    isEnterprise
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-secondary text-secondary-foreground'
                  }`}
                >
                  {isEnterprise && <Sparkles className="h-3.5 w-3.5" />}
                  当前套餐：{currentVersionLabel}
                </span>
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium ${
                    currentStatus === 'ACTIVE'
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                      : 'bg-destructive/12 text-destructive'
                  }`}
                >
                  状态：{statusLabel}
                </span>
                {hasLegacy && (
                  <span
                    data-testid="legacy-entitlement-badge"
                    className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/12 px-3 py-1 text-xs font-medium text-amber-700 dark:text-amber-300"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {resolvedEntitlements?.betaGift ? '当前有独立或历史权益' : '原内测权益已保留'}
                  </span>
                )}
              </div>

              <div>
                <h2 className="text-xl font-semibold tracking-normal">
                  {resolvedEntitlements?.betaGift?.status === 'ACTIVE' && !resolvedEntitlements.hasDirectEnterprise ? '正在使用赠送的企业版' : isEnterprise ? '当前团队已开通企业版' : '当前团队使用免费版'}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {(isEnterprise || hasLegacy) && resolvedEntitlements?.canPlay1080p === false
                    ? '当前团队的 1080P 审阅已由平台单独关闭。其他权益按原有授权和项目权限生效。'
                    : isEnterprise
                    ? '团队已具备 1080P 与原画质审阅、全场景下载及内部评论等完整企业版能力。'
                    : hasLegacy
                      ? '当前团队按已有授权可使用高清审阅、原画质、下载及内部评论。'
                      : '免费版支持 720P 逐帧审阅、时间点评论、画面批注与分享审阅。如需高清/原画审阅、下载或内部评论，可联系客服开通企业版。'}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              <Button
                type="button"
                className="h-10 gap-2 rounded-xl px-5 font-medium max-sm:min-h-[54px] [@media(any-pointer:coarse)]:min-h-[54px]"
                onClick={() => openEnterpriseSupport({ teamId, teamName, feature: 'enterprise_upgrade' })}
              >
                <Headphones className="h-4 w-4" />
                {isEnterprise ? '联系客服咨询' : '联系客服开通'}
              </Button>
            </div>
          </div>

          <BetaGiftNotice info={resolvedEntitlements} />

          {hasLegacy && !resolvedEntitlements?.betaGift && (
            <div className="mt-5 flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/8 p-4">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
              <div className="text-xs leading-5 text-foreground/90">
                <p className="font-medium">老团队存量权益保留说明</p>
                <p className="mt-0.5 text-muted-foreground">
                  该团队原有的审阅、下载、内部评论、容量、成员席位及单独授权配置均保持不变。新建其他团队时默认使用免费版。
                </p>
              </div>
            </div>
          )}

          {/* Storage & Seat Usage */}
          {!overview && !loading ? (
            <p role="status" className="mt-6 text-sm text-muted-foreground">暂时无法获取容量和席位，请刷新后重试。</p>
          ) : !overview ? (
            <div aria-busy="true" className={showSkeleton ? '' : 'invisible'}>
              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <div className="skeleton h-24 rounded-xl" />
                <div className="skeleton h-24 rounded-xl" />
              </div>
            </div>
          ) : (
            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-border/70 bg-muted/30 p-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                    <HardDrive className="h-3.5 w-3.5 text-[color:color-mix(in_srgb,hsl(var(--primary))_55%,hsl(var(--foreground)))]" />
                    存储容量使用情况
                  </span>
                  <span className="tabular-nums">
                    {formatBytes(usedBytes)} / {maxStorageGB > 0 ? `${maxStorageGB} GB` : '不限'}
                  </span>
                </div>
                {maxStorageGB > 0 && (
                  <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full transition-all ${
                        storagePct >= 95 ? 'bg-destructive' : storagePct >= 80 ? 'bg-amber-500' : 'bg-primary'
                      }`}
                      style={{ width: `${Math.max(2, storagePct)}%` }}
                    />
                  </div>
                )}
                <p className="mt-2 text-xs text-muted-foreground">
                  使用中 {formatBytes(liveBytes)} · 回收站 {formatBytes(recycleBytes)}
                </p>
              </div>

              <div className="rounded-xl border border-border/70 bg-muted/30 p-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                    <Users className="h-3.5 w-3.5 text-[color:color-mix(in_srgb,hsl(var(--primary))_55%,hsl(var(--foreground)))]" />
                    团队成员及席位
                  </span>
                  <span className="tabular-nums">
                    {membersUsed} / {maxMembers > 0 ? `${maxMembers} 席` : '不限'}
                  </span>
                </div>
                {maxMembers > 0 && (
                  <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted">
                    <div
                      className={`h-full rounded-full transition-all ${
                        memberPct >= 100 ? 'bg-destructive' : 'bg-primary'
                      }`}
                      style={{ width: `${Math.max(2, memberPct)}%` }}
                    />
                  </div>
                )}
                <p className="mt-2 text-xs text-muted-foreground">
                  项目 {overview?.usage.projects ?? 0} 个 · 视频 {overview?.usage.videos ?? 0} 条
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dual-Edition Comparison Table */}
      <Card className="overflow-hidden rounded-2xl border-border/80 bg-card shadow-sm">
        <CardHeader className="border-b border-border/70 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-base font-semibold">版本与权益对比</CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">
                套餐权益以团队为单位独立生效；企业版能力需同时遵守项目角色、分享链接权限与资源状态。
              </p>
            </div>
            <Button
              type="button"
              variant={isEnterprise ? 'outline' : 'default'}
              size="sm"
              className="gap-1.5 rounded-xl max-sm:min-h-[54px] [@media(any-pointer:coarse)]:min-h-[54px]"
              onClick={() => openEnterpriseSupport({ teamId, teamName, feature: 'enterprise_upgrade' })}
            >
              <Headphones className="h-3.5 w-3.5" />
              {isEnterprise ? '联系客服咨询' : '联系客服开通'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-border/70 bg-muted/30">
                  <th className="px-6 py-4 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    功能权益
                  </th>
                  <th className="w-40 px-4 py-4 text-center">
                    <div className="inline-flex flex-col items-center gap-1">
                      <span className="text-sm font-semibold text-foreground">免费版</span>
                      {!isEnterprise && (
                        <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium text-secondary-foreground">
                          当前版本
                        </span>
                      )}
                    </div>
                  </th>
                  <th className="w-44 bg-primary/[0.04] px-4 py-4 text-center">
                    <div className="inline-flex flex-col items-center gap-1">
                      <span className="inline-flex items-center gap-1 text-sm font-semibold text-[color:color-mix(in_srgb,hsl(var(--primary))_55%,hsl(var(--foreground)))]">
                        <Sparkles className="h-3.5 w-3.5" />
                        企业版
                      </span>
                      {isEnterprise && (
                        <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] font-medium text-primary-foreground">
                          当前版本
                        </span>
                      )}
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {COMPARISON_ROWS.map((row) => (
                  <tr
                    key={row.feature}
                    className={row.highlight ? 'bg-muted/15' : undefined}
                  >
                    <td className="px-6 py-3.5 font-medium text-foreground">
                      <span className="inline-flex items-center gap-2">
                        {row.feature}
                        {row.highlight && (
                          <span className="rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                            企业版差异
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-center">
                      {row.free === true ? (
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300" aria-label="支持">
                          <Check className="h-3.5 w-3.5" />
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" aria-label="不支持">
                          <Minus className="h-3.5 w-3.5" />
                          <span>不支持</span>
                        </span>
                      )}
                    </td>
                    <td className="bg-primary/[0.04] px-4 py-3.5 text-center">
                      {row.enterprise === true ? (
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary/15 text-[color:color-mix(in_srgb,hsl(var(--primary))_55%,hsl(var(--foreground)))]" aria-label="支持">
                          <Check className="h-3.5 w-3.5" />
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">{String(row.enterprise)}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-col gap-3 border-t border-border/70 bg-muted/20 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-muted-foreground">
              企业版采用联系客服人工开通方式，暂不提供在线自助下单或自动扣费。
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5 self-start rounded-xl sm:self-auto max-sm:min-h-[54px] [@media(any-pointer:coarse)]:min-h-[54px]"
              onClick={() => openEnterpriseSupport({ teamId, teamName, feature: 'enterprise_upgrade' })}
            >
              <Headphones className="h-3.5 w-3.5" />
              {isEnterprise ? '联系客服咨询' : '联系客服开通'}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
