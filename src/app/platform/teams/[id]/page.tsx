'use client'

import { PLAN_STORAGE_GB } from '@/lib/plan-storage'
import { planPeriod, type TeamGiftInfo } from '@/lib/beta-gift'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import CreatorGiftNotice from '@/components/CreatorGiftNotice'
import BetaGiftNotice from '@/components/BetaGiftNotice'
import { useEffect, useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { Activity, FolderKanban, LayoutDashboard, ShieldCheck, Users } from 'lucide-react'
import { getPlatformAccessToken } from '@/lib/platform-token-store'
import PlatformTeamIdentity from '@/components/PlatformTeamIdentity'
import { formatBeijingDateTime } from '@/lib/utils'
import TeamOverviewPanel from './TeamOverviewPanel'
import TeamProjectsPanel from './TeamProjectsPanel'
import TeamMembersPanel from './TeamMembersPanel'
import TeamActivityPanel from './TeamActivityPanel'

type Feature = {
  key: string
  name: string
  category: string
  description: string | null
  defaultEnabled: boolean
}

type Grant = {
  featureKey: string
  enabled: boolean
  explicit: boolean
  feature: Feature
}

type Quota = {
  maxMembers: number
  maxProjects: number
  maxVideos: number
  maxStorageGB: number
  source: string
  sourceOrderId: string | null
  recorded: boolean
}

type PlanInfo = {
  team: {
    id: string
    name: string
    status: string
    subscriptionPlan: string
    subscriptionStartedAt: string
    subscriptionExpiresAt: string | null
  }
  entitlements: TeamGiftInfo & {
    displayPlan: 'FREE' | 'ENTERPRISE' | 'CREATOR'
    entitlementTier: 'ENTERPRISE' | 'LEGACY_PRESERVED' | 'FREE' | 'CREATOR'
    isEnterprise: boolean
    hasLegacyEntitlement: boolean
    canPlay1080p: boolean
    canPlaySourceQuality: boolean
    canDownloadAssets: boolean
    canUseInternalComments: boolean
    manualGrants: Array<{ featureKey: string; enabled: boolean; expiresAt: string | null }>
  }
  history: Array<{
    id: string
    action: string
    actorUserId: string | null
    actorName: string
    metadata: Record<string, unknown> | null
    createdAt: string
  }>
}

type TabKey = 'overview' | 'projects' | 'members' | 'activity' | 'access'

const TABS: Array<{ key: TabKey; label: string; icon: typeof Users }> = [
  { key: 'overview', label: '概览', icon: LayoutDashboard },
  { key: 'projects', label: '项目与链接', icon: FolderKanban },
  { key: 'members', label: '成员', icon: Users },
  { key: 'activity', label: '活跃', icon: Activity },
  { key: 'access', label: '授权与配额', icon: ShieldCheck },
]

function authHeaders(json = false) {
  const token = getPlatformAccessToken()
  return {
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

export default function PlatformTeamDetailPage() {
  const params = useParams<{ id: string }>()
  const router = useRouter()
  const [tab, setTab] = useState<TabKey>('overview')
  const [teamName, setTeamName] = useState('')
  const [identity, setIdentity] = useState<{ id: string; slug: string; shareKey: string } | null>(null)
  const [grants, setGrants] = useState<Grant[]>([])
  const [quota, setQuota] = useState<Quota | null>(null)
  const [planInfo, setPlanInfo] = useState<PlanInfo | null>(null)
  const giftRevision = useBetaGiftBoundary(planInfo?.entitlements)
  const [planReason, setPlanReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [readErrors, setReadErrors] = useState<{ team: boolean; grants: boolean; quota: boolean; plan: boolean }>({
    team: false,
    grants: false,
    quota: false,
    plan: false,
  })

  useEffect(() => {
    if (!params?.id) return
    ;(async () => {
      const [summaryRes, grantsRes, quotaRes, planRes] = await Promise.all([
        fetch(`/api/platform/teams/${params.id}/summary`, { headers: authHeaders(), cache: 'no-store' }),
        fetch(`/api/platform/teams/${params.id}/grants`, { headers: authHeaders(), cache: 'no-store' }),
        fetch(`/api/platform/teams/${params.id}/quota`, { headers: authHeaders(), cache: 'no-store' }),
        fetch(`/api/platform/teams/${params.id}/plan`, { headers: authHeaders(), cache: 'no-store' }),
      ])
      if (summaryRes.ok) {
        const summaryData = await summaryRes.json()
        const team = summaryData.team
        if (team) {
          setTeamName(team.name)
          setIdentity({ id: team.id, slug: team.slug, shareKey: team.shareKey })
        }
      }
      if (grantsRes.ok) setGrants((await grantsRes.json()).grants || [])
      if (quotaRes.ok) {
        const quotaData = await quotaRes.json()
        setQuota(quotaData.quota.base ?? quotaData.quota)
      }
      if (planRes.ok) {
        setPlanInfo(await planRes.json())
      }
      setReadErrors({ team: !summaryRes.ok, grants: !grantsRes.ok, quota: !quotaRes.ok, plan: !planRes.ok })
      setLoading(false)
    })()
  }, [params?.id])

  // Re-read only plan information at a scheduled boundary. An administrator
  // may have unsaved quota or feature edits in the other controls.
  useEffect(() => {
    if (!params?.id || !giftRevision) return
    const request = new AbortController()
    const id = params.id
    void (async () => {
      try {
        const res = await fetch(`/api/platform/teams/${id}/plan`, {
          headers: authHeaders(), cache: 'no-store', signal: request.signal,
        })
        const next: PlanInfo | null = res.ok ? await res.json() : null
        if (request.signal.aborted) return
        if (next?.team.id !== id) throw new Error('未能读取当前团队套餐')
        setPlanInfo(current => {
          if (current?.team.id !== id) return current
          const previous = current.entitlements.evaluatedAt
          const latest = next.entitlements.evaluatedAt
          return previous && latest && previous > latest ? current : next
        })
        setReadErrors(current => ({ ...current, plan: false }))
      } catch {
        if (!request.signal.aborted) setReadErrors(current => ({ ...current, plan: true }))
      }
    })()
    return () => request.abort()
  }, [params?.id, giftRevision])

  const grouped = useMemo(() => {
    const map = new Map<string, Grant[]>()
    for (const grant of grants) {
      const list = map.get(grant.feature.category) || []
      list.push(grant)
      map.set(grant.feature.category, list)
    }
    return Array.from(map.entries())
  }, [grants])

  const setGrant = (featureKey: string, enabled: boolean) => {
    setGrants((current) =>
      current.map((grant) => (grant.featureKey === featureKey ? { ...grant, enabled } : grant)),
    )
  }

  const saveGrants = async () => {
    if (!params?.id) return
    const changed = grants
      .filter((grant) => grant.explicit || grant.enabled !== grant.feature.defaultEnabled)
      .map((grant) => ({ featureKey: grant.featureKey, enabled: grant.enabled }))
    if (changed.length === 0) {
      setMessage('这几项都还跟着平台默认值，没有要保存的改动')
      return
    }
    setSaving(true)
    setMessage('')
    const response = await fetch(`/api/platform/teams/${params.id}/grants`, {
      method: 'PATCH',
      headers: authHeaders(true),
      body: JSON.stringify({ grants: changed }),
    })
    if (response.ok) {
      const keys = new Set(changed.map((grant) => grant.featureKey))
      setGrants((current) => current.map((grant) => (keys.has(grant.featureKey) ? { ...grant, explicit: true } : grant)))
      const planRes = await fetch(`/api/platform/teams/${params.id}/plan`, { headers: authHeaders(), cache: 'no-store' })
      if (planRes.ok) setPlanInfo(await planRes.json())
    }
    setMessage(response.ok ? '功能授权已保存' : '保存失败')
    setSaving(false)
  }

  const updateEnterprisePlan = async (action: 'ENABLE_ENTERPRISE' | 'CANCEL_ENTERPRISE' | 'REVOKE_BETA_GIFT') => {
    if (!params?.id) return
    const reason = planReason.trim()
    if (!reason) {
      setMessage('请先填写操作原因，再变更套餐状态')
      return
    }
    setSaving(true)
    setMessage('')
    const response = await fetch(`/api/platform/teams/${params.id}/plan`, {
      method: 'PATCH',
      headers: authHeaders(true),
      body: JSON.stringify({ action, reason }),
    })
    const data = await response.json().catch(() => null)
    if (response.ok && data) {
      setPlanInfo((prev) => prev ? { ...prev, entitlements: data.entitlements, history: data.history } : prev)
      setPlanReason('')
      setMessage(action === 'REVOKE_BETA_GIFT'
        ? '已撤销本次赠送，正式订阅和独立授权不变'
        : action === 'ENABLE_ENTERPRISE' ? '已开通企业版'
        : data.entitlements?.betaGift?.status === 'ACTIVE' ? '已取消正式企业版，剩余赠期继续生效' : '已取消企业版并恢复原有基础权益')
      const [planRes, grantsRes] = await Promise.all([
        fetch(`/api/platform/teams/${params.id}/plan`, { headers: authHeaders(), cache: 'no-store' }),
        fetch(`/api/platform/teams/${params.id}/grants`, { headers: authHeaders(), cache: 'no-store' }),
      ])
      if (planRes.ok) setPlanInfo(await planRes.json())
      if (grantsRes.ok) setGrants((await grantsRes.json()).grants || [])
    } else {
      setMessage(data?.error || '套餐操作失败')
    }
    setSaving(false)
  }

  const saveQuota = async () => {
    if (!params?.id || !quota) return
    setSaving(true)
    setMessage('')
    const response = await fetch(`/api/platform/teams/${params.id}/quota`, {
      method: 'PATCH',
      headers: authHeaders(true),
      body: JSON.stringify({
        maxMembers: quota.maxMembers,
        maxProjects: quota.maxProjects,
        maxVideos: quota.maxVideos,
      }),
    })
    const data = await response.json().catch(() => null)
    if (response.ok) {
      if (data?.quota) setQuota(data.quota.base ?? data.quota)
      setMessage('配额已保存')
    } else {
      setMessage('保存失败')
    }
    setSaving(false)
  }

  return (
    <div className="space-y-4">
      <button type="button" onClick={() => router.push('/platform/teams')} className="text-sm text-muted-foreground hover:text-foreground">
        返回团队管理
      </button>
      <h1 className="text-2xl font-semibold">{teamName || (readErrors.team ? '团队信息读取失败' : '团队 360')}</h1>
      {identity ? (
        <div className="space-y-1">
          <PlatformTeamIdentity team={identity} />
          <p className="text-xs text-muted-foreground">
            团队 ID 用来在接口和日志里定位这一队；加入链接拼的是团队标识，客户手上那条地址开头是分享键。所有时间按北京时区显示。
          </p>
        </div>
      ) : readErrors.team ? (
        <p className="text-sm text-destructive">这枚团队的身份串读取失败，请刷新本页重试；在读到之前，下面几块内容对不上是哪一队。</p>
      ) : null}

      <div className="scrollbar-hidden -mx-1 overflow-x-auto border-b border-border">
        <div className="grid grid-cols-6 gap-1 px-1 sm:flex sm:min-w-max" role="tablist" aria-label="团队 360">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`inline-flex items-center justify-center gap-1.5 border-b-2 px-3 py-2 text-sm transition-colors max-sm:col-span-2 max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px] max-sm:px-1 max-sm:[&:nth-last-child(-n+2)]:col-span-3 ${tab === key
                ? key === 'access'
                  ? 'border-primary font-medium text-[color:color-mix(in_srgb,hsl(var(--primary))_55%,hsl(var(--foreground)))]'
                  : 'border-primary font-medium text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'}`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {params?.id && tab === 'overview' && <TeamOverviewPanel teamId={params.id} onOpenMembers={() => setTab('members')} />}
      {params?.id && tab === 'projects' && <TeamProjectsPanel teamId={params.id} />}
      {params?.id && tab === 'members' && <TeamMembersPanel teamId={params.id} />}
      {params?.id && tab === 'activity' && <TeamActivityPanel teamId={params.id} />}

      {tab === 'access' && (
        <div className="space-y-4">
          {message && <p className="rounded-md border border-border bg-muted/50 px-3 py-2 text-sm text-foreground">{message}</p>}

          {!loading && !readErrors.plan && planInfo && (
            <div lang="zh-CN" className="space-y-4 rounded-lg border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold">套餐与企业版管理</h2>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${planInfo.entitlements.isEnterprise ? 'bg-primary text-primary-foreground' : 'bg-secondary text-secondary-foreground'}`}>
                      {planInfo.entitlements.isEnterprise ? '企业版' : planInfo.entitlements.displayPlan === 'CREATOR' ? '创作者版' : '免费版'}
                      {' · '}{planPeriod(planInfo.entitlements)}
                    </span>
                    {planInfo.entitlements.hasLegacyEntitlement ? (
                      <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                        {planInfo.entitlements.betaGift ? '当前有独立或历史权益' : '存量老团队（原内测权益已保留）'}
                      </span>
                    ) : (
                      <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
                        {planInfo.team.subscriptionPlan === 'CREATOR' ? '原有创作者版订阅' : planInfo.team.subscriptionPlan === 'ENTERPRISE' ? '原有企业版订阅' : '基础版本为免费版'}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    原始套餐字段：{planInfo.team.subscriptionPlan} · 1080P：{planInfo.entitlements.canPlay1080p ? '支持' : '不支持'} · 原画质：{planInfo.entitlements.canPlaySourceQuality ? '支持' : '不支持'} · 下载：{planInfo.entitlements.canDownloadAssets ? '支持' : '不支持'} · 内部评论：{planInfo.entitlements.canUseInternalComments ? '支持' : '不支持'}
                  </p>
                </div>
              </div>

              <CreatorGiftNotice info={planInfo.entitlements} />
              <BetaGiftNotice info={planInfo.entitlements} />
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                <input
                  aria-label="套餐操作原因"
                  value={planReason}
                  onChange={(event) => setPlanReason(event.target.value)}
                  maxLength={500}
                  placeholder="请输入套餐变更原因（必填）"
                  className="h-10 min-w-0 rounded-md border border-border bg-background px-3 text-sm max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px] sm:flex-1 outline-none focus:ring-2 focus:ring-primary"
                />
                {planInfo.entitlements.hasDirectEnterprise ? (
                  <button
                    type="button"
                    disabled={saving || !planReason.trim()}
                    onClick={() => void updateEnterprisePlan('CANCEL_ENTERPRISE')}
                    className="h-10 shrink-0 rounded-md max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px] border border-destructive/40 bg-destructive/10 px-4 text-sm font-medium text-destructive hover:bg-destructive/15 disabled:opacity-50"
                  >
                    {planInfo.entitlements.betaGift?.status === 'ACTIVE' ? '取消正式企业版' : '取消企业版'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={saving || !planReason.trim()}
                    onClick={() => void updateEnterprisePlan('ENABLE_ENTERPRISE')}
                    className="h-10 shrink-0 rounded-md max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px] bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-95 disabled:opacity-50"
                  >
                    {planInfo.entitlements.betaGift?.status === 'ACTIVE' ? '开通正式企业版' : '开通企业版'}
                  </button>
                )}
                {planInfo.entitlements.betaGift && ['SCHEDULED', 'ACTIVE', 'SUSPENDED'].includes(planInfo.entitlements.betaGift.status) && (
                  <button type="button" disabled={saving || !planReason.trim()}
                    onClick={() => void updateEnterprisePlan('REVOKE_BETA_GIFT')}
                    className="h-10 shrink-0 rounded-md border border-destructive/40 px-4 text-sm font-medium text-foreground hover:bg-destructive/10 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px]">
                    撤销本次赠送
                  </button>
                )}
              </div>

              <div className="border-t border-border pt-3">
                <h3 className="text-xs font-semibold text-muted-foreground">套餐变更记录（最近 50 条）</h3>
                {planInfo.history.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">暂无套餐变更记录。</p>
                ) : (
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full min-w-[540px] text-xs">
                      <thead>
                        <tr className="border-b border-border text-left text-muted-foreground">
                          <th className="py-2 pr-3 font-medium">操作时间（北京）</th>
                          <th className="py-2 pr-3 font-medium">操作类型</th>
                          <th className="py-2 pr-3 font-medium">变更详情</th>
                          <th className="py-2 pr-3 font-medium">操作人</th>
                          <th className="py-2 font-medium">操作原因</th>
                        </tr>
                      </thead>
                      <tbody>
                        {planInfo.history.map((item) => {
                          const meta = item.metadata ?? {}
                          const op = item.action === 'BETA_GIFT_GRANTED' ? '赠送两个月企业版'
                            : item.action === 'BETA_GIFT_ROLLBACK' ? '回滚赠送'
                            : item.action === 'BETA_GIFT_REVOKED' ? '撤销赠送'
                            : meta.operation === 'ENABLE_ENTERPRISE'
                            ? '开通企业版'
                            : meta.operation === 'CANCEL_ENTERPRISE'
                              ? '取消企业版'
                              : item.action === 'LEGACY_ENTITLEMENT_MIGRATED'
                                ? '存量权益迁移'
                                : item.action
                          const detail = item.action.startsWith('BETA_GIFT_') && typeof meta.expiresAt === 'string'
                            ? '原定到期 ' + formatBeijingDateTime(meta.expiresAt)
                            : meta.fromPlan && meta.toPlan
                            ? `${String(meta.fromPlan)} → ${String(meta.toPlan)}${meta.keepsLegacyEntitlement ? '（保留老团队权益）' : ''}`
                            : meta.originalPlan
                              ? `原套餐 ${String(meta.originalPlan)}`
                              : '—'
                          const reason = typeof meta.reason === 'string' ? meta.reason : (typeof meta.batchId === 'string' ? `批次 ${meta.batchId}` : '—')
                          return (
                            <tr key={item.id} className="border-b border-border/60 last:border-0">
                              <td className="py-2 pr-3 tabular-nums whitespace-nowrap">{formatBeijingDateTime(item.createdAt)}</td>
                              <td className="py-2 pr-3 font-medium whitespace-nowrap">{op}</td>
                              <td className="py-2 pr-3">{detail}</td>
                              <td className="py-2 pr-3 whitespace-nowrap">{typeof meta.actor === 'string' && item.action.startsWith('BETA_GIFT_') ? meta.actor : item.actorName}</td>
                              <td className="py-2 break-words">{reason}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {loading ? (
            <p className="text-sm text-muted-foreground">正在读取该团队的功能授权…</p>
          ) : readErrors.grants ? (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive-visible p-4">
              <p className="text-sm font-medium text-destructive">功能授权读取失败</p>
              <p className="mt-1 text-sm text-muted-foreground">这里不猜这个团队有哪些授权，请刷新本页重试。</p>
            </div>
          ) : grouped.length === 0 ? (
            <div className="rounded-lg border border-border bg-card p-4">
              <h2 className="text-sm font-semibold">功能授权</h2>
              <p className="mt-1 text-sm text-muted-foreground">平台上还没有定义任何可授权的功能，所以这里没有开关可给。</p>
            </div>
          ) : (
            <div className="space-y-3">
              {grouped.map(([category, list]) => (
                <div key={category} className="rounded-lg border border-border bg-card p-4">
                  <h2 className="mb-3 text-sm font-semibold">{category}</h2>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {list.map((grant) => (
                      <label key={grant.featureKey} className="flex items-start gap-3 rounded-md border border-border p-3">
                        <input
                          type="checkbox"
                          checked={grant.enabled}
                          disabled={grant.featureKey === 'video_2160p'}
                          onChange={(event) => setGrant(grant.featureKey, event.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-border text-primary focus:ring-primary disabled:opacity-50"
                        />
                        <span>
                          <span className="block text-sm font-medium">
                            {grant.feature.name}
                            {grant.featureKey === 'video_2160p' && <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">已退役</span>}
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {grant.explicit ? '这一队单独设过' : `平台默认${grant.enabled ? '开着' : '关着'}`}
                          </span>
                          {grant.featureKey === 'video_1080p' && planInfo && (
                            <span className="mt-1 block text-xs text-muted-foreground">
                              {planInfo.entitlements.canPlay1080p ? '当前可用' : '当前不可用'}。单独授权不能突破免费版上限。
                            </span>
                          )}
                          {grant.feature.description && <span className="mt-1 block text-xs text-muted-foreground">{grant.feature.description}</span>}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              ))}
              <button type="button" onClick={saveGrants} disabled={saving} className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-60 max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px]">
                保存功能授权
              </button>
            </div>
          )}

          {readErrors.quota ? (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive-visible p-4">
              <p className="text-sm font-medium text-destructive">团队配额读取失败</p>
              <p className="mt-1 text-sm text-muted-foreground">请先刷新本页读到当前额度，再决定要不要改。</p>
            </div>
          ) : quota && (
            <div className="rounded-lg border border-border bg-card p-4">
              <h2 className="mb-3 text-sm font-semibold">团队配额</h2>
              <div className="mb-4 space-y-1 text-sm tabular-nums">
                <p>当前套餐存储上限 {planInfo && !readErrors.plan ? PLAN_STORAGE_GB[planInfo.entitlements.displayPlan] + ' GB' : '暂无法读取'}</p>
                {quota.recorded && <p className="text-xs text-muted-foreground">
                  历史{quota.source === 'MANUAL' ? '人工' : '套餐'}存储记录 {quota.maxStorageGB > 0 ? quota.maxStorageGB + ' GB' : '不限'}，仅供核对。
                </p>}
              </div>
              <div className="grid max-w-3xl gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {([
                  ['maxMembers', '最大成员数'],
                  ['maxProjects', '最大项目数（0=不限）'],
                  ['maxVideos', '最大视频数（0=不限）'],
                ] as const).map(([key, label]) => (
                  <label key={key} className="space-y-1">
                    <span className="text-xs text-muted-foreground">{label}</span>
                    <input
                      type="number"
                      min={key === 'maxMembers' ? 1 : 0}
                      value={quota[key]}
                      onChange={(event) => {
                        const value = Number(event.target.value)
                        setQuota({ ...quota, [key]: Number.isFinite(value) ? value : 0 })
                      }}
                      className="h-10 w-full rounded-md border border-border max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px] bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary"
                    />
                  </label>
                ))}
              </div>
              <p lang="zh-CN" className="mt-3 text-xs text-muted-foreground">
                {!quota.recorded
                  ? '该团队暂无单独的配额记录，保存后将创建人工配额。'
                  : quota.source === 'MANUAL'
                    ? '成员、项目和视频配额由平台管理员手动设置。'
                    : '成员、项目和视频使用已保存的常规配额。'}
                存储上限随有效套餐调整。
              </p>
              <button type="button" onClick={saveQuota} disabled={saving} className="mt-4 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-60 max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px]">
                保存配额
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
