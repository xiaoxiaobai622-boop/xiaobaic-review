'use client'

import { PLAN_STORAGE_GB } from '@/lib/plan-storage'
import { planPeriod, type TeamGiftInfo } from '@/lib/beta-gift'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import CreatorGiftNotice from './CreatorGiftNotice'
import BetaGiftNotice from '@/components/BetaGiftNotice'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, ChevronRight, Headphones, LayoutGrid, Table2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import TeamPlanLandscape from './TeamPlanLandscape'
import styles from './TeamPlanPanel.module.css'
import { cn } from '@/lib/utils'
import { apiFetch } from '@/lib/api-client'
import { openEnterpriseSupport } from '@/lib/enterprise-support'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

export type TeamPlanPanelProps = {
  teamId: string
  teamName: string
  entitlements?: TeamGiftInfo & {
    displayPlan: 'FREE' | 'ENTERPRISE' | 'CREATOR'
    entitlementTier: 'ENTERPRISE' | 'LEGACY_PRESERVED' | 'FREE' | 'CREATOR'
    isEnterprise: boolean
    hasLegacyEntitlement: boolean
    canPlay1080p?: boolean
    canPlaySourceQuality?: boolean
    canUseInternalComments?: boolean
    canCollectExternalFiles?: boolean
    canDownloadAssets?: boolean
  }
}

type OverviewStats = {
  team: { id: string }
  retentionDays: number
  quota: { maxMembers: number; maxProjects: number; maxVideos: number; maxStorageGB: number; baseStorageGB: number; maxUploadSizeGB: number }
  usage: {
    members: number
    projects: number
    videos: number
    usedBytes: string
    recycleBinBytes: string
    reservedBytes: string
    availableBytes: string | null
  }
  entitlements?: TeamPlanPanelProps['entitlements']
}

// Presentation only. Preview choices never enter the server's entitlement model.
const plans = [
  { id: 'free', name: '免费版', monthly: 0, billedMonths: 0 },
  { id: 'creator', name: '创作者版', monthly: 39, billedMonths: 11 },
  { id: 'team', name: '团队版', monthly: 59, billedMonths: 11 },
  { id: 'enterprise', name: '企业版', monthly: 399, billedMonths: 10 },
] as const

type PreviewPlan = typeof plans[number]
type PlanId = PreviewPlan['id']
const recommended = plans[2]

function planPrice(plan: PreviewPlan, cycle: 'month' | 'year' | 'annualMonthly') {
  const annual = plan.monthly * plan.billedMonths
  const cost = cycle === 'month' ? plan.monthly : cycle === 'year' ? annual : annual / 12
  const digits = cycle === 'annualMonthly' && cost > 0 ? 2 : 0
  return '¥' + cost.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function PreviewPrice({ plan }: { plan: PreviewPlan }) {
  const suffix = plan.id === 'enterprise' ? '起' : ''
  return (
    <div className={styles.pricing}>
      <div className={styles.rate}>
        <span>
          {plan.monthly > 0 && <span className="sr-only">年付折合</span>}
          <strong>{planPrice(plan, 'annualMonthly')}</strong>
          <span> / 月{suffix}</span>
        </span>
        {plan.monthly > 0 && <em>省 {12 - plan.billedMonths} 个月</em>}
      </div>
      {plan.monthly === 0 ? (
        <span>无需付费</span>
      ) : (
        <span>
          <span>年付 {planPrice(plan, 'year')}{suffix}</span>
          <span>月付 {planPrice(plan, 'month')}{suffix}</span>
        </span>
      )}
    </div>
  )
}

const touch = 'max-sm:min-h-[54px] [@media(any-pointer:coarse)]:min-h-[54px]'
type PreviewBenefit = {
  label: string
  values: Record<PlanId, string | boolean>
}

// Draft comparison only. The current usage and limits above come from the team API.
const previewBenefits: PreviewBenefit[] = [
  { label: '团队席位', values: { free: '2 人', creator: '3 人', team: '10 人', enterprise: '20 人起' } },
  { label: '存储空间', values: { free: PLAN_STORAGE_GB.FREE + ' GB', creator: PLAN_STORAGE_GB.CREATOR + ' GB', team: '100 GB', enterprise: '1 TB 起' } },
  {
    label: '单文件上传上限',
    values: { free: '500 MB', creator: '1 GB', team: '1 GB', enterprise: '5 GB' },
  },
  { label: '项目数量', values: { free: '3 个', creator: '不限', team: '不限', enterprise: '不限' } },
  {
    label: '审阅画质',
    values: { free: '720P', creator: '720P', team: '原画 / 4K', enterprise: '原画 / 4K' },
  },
  { label: '原文件下载与交付', values: { free: false, creator: false, team: false, enterprise: true } },
  { label: '团队内部评论', values: { free: false, creator: false, team: true, enterprise: true } },
  { label: '外部文件收录', values: { free: false, creator: true, team: true, enterprise: true } },
  { label: '项目排期与甘特图', values: { free: false, creator: false, team: true, enterprise: true } },
  { label: '自定义品牌展示', values: { free: false, creator: false, team: false, enterprise: true } },
  { label: '回收站保留期', values: { free: '7 天', creator: '7 天', team: '3 天', enterprise: '7 天' } },
]

function BenefitValue({ value, compare }: { value: string | boolean; compare: boolean }) {
  if (typeof value === 'string') return value
  const label = value ? '支持' : '不支持'
  if (!compare) return <span className={value ? 'font-medium' : 'text-muted-foreground'}>{label}</span>
  return (
    <>
      {value ? (
        <Check aria-hidden="true" strokeWidth={2.4} className="mx-auto size-[17px]" />
      ) : (
        <span aria-hidden="true" className="text-muted-foreground">
          —
        </span>
      )}
      <span className="sr-only">{label}</span>
    </>
  )
}

const story = {
  free: {
    line: '偶尔发片，收集客户反馈',
    highlights: ['客户可直接在画面上批注', '逐帧查看修改意见', '最多 3 个项目'],
  },
  creator: {
    line: '个人接单，集中收集素材',
    highlights: ['通过链接收集素材', '项目数量不限', '单文件上传 1 GB'],
  },
  team: {
    line: '多人协作，跟进项目进度',
    highlights: ['原画 / 4K 审阅', '团队内部评论', '项目排期与甘特图'],
  },
  enterprise: {
    line: '展示品牌，交付原始文件',
    highlights: ['原文件下载与交付', '自定义品牌展示', '包含团队版全部功能'],
  },
} satisfies Record<PlanId, { line: string; highlights: string[] }>

function PlanPreview({
  teamId,
  teamName,
  overview,
}: Pick<TeamPlanPanelProps, 'teamId' | 'teamName'> & { overview: OverviewStats | null }) {
  const currentPlan = overview?.entitlements?.displayPlan
  const quota = overview?.quota
  const rights = overview?.entitlements
  const currentValues = quota && rights && [
    quota.maxMembers > 0 ? quota.maxMembers + ' 人' : '不限',
    quota.maxStorageGB > 0 ? quota.maxStorageGB + ' GB' : '不限',
    quota.maxUploadSizeGB + ' GB',
    quota.maxProjects > 0 ? quota.maxProjects + ' 个' : '不限',
    rights.canPlaySourceQuality ? '原画' : rights.canPlay1080p ? '1080P' : '720P',
    !!rights.canDownloadAssets, !!rights.canUseInternalComments, !!rights.canCollectExternalFiles,
    previewBenefits[8].values[rights.displayPlan.toLowerCase() as PlanId],
    previewBenefits[9].values[rights.displayPlan.toLowerCase() as PlanId], overview.retentionDays + ' 天',
  ]
  const value = (plan: PlanId, index: number) => plan.toUpperCase() === currentPlan && currentValues
    ? currentValues[index] : previewBenefits[index].values[plan]
  const [display, setDisplay] = useState<'summary' | 'compare'>('summary')
  const [single, setSingle] = useState<PreviewPlan | null>(null)
  const actionPlan = single ?? recommended
  const compare = !single
  const columns = single ? [single] : plans
  const showTable = (plan: PreviewPlan | null) => {
    setSingle(plan)
    setDisplay('compare')
    requestAnimationFrame(() => {
      const anchor = document.getElementById('plan-preview-title')
      if (anchor && anchor.getBoundingClientRect().top < 0) anchor.scrollIntoView({ block: 'start' })
      anchor?.focus({ preventScroll: true })
    })
  }
  function consult(plan: PreviewPlan) {
    openEnterpriseSupport({
      teamId,
      teamName,
      prefill:
        plan.id === 'free'
          ? '你好，我想了解「' + teamName + '」的免费版权益。'
          : '你好，我想为「' + teamName + '」咨询' + plan.name + '的价格和权益。',
    })
  }
  return (
    <section aria-labelledby="plan-preview-title" className={styles.planPreview}>
      <div className={styles.switchRow}>
        <div>
          <h2 id="plan-preview-title" tabIndex={-1}>
            {single ? single.name + '权益' : '套餐预览'}
          </h2>
          <p>{display === 'summary' && '按年付费，价格折算至每月。'}当前套餐按团队实际权益展示，其他套餐为预览。</p>
        </div>
        <div role="group" aria-label="查看方式" className={styles.segment}>
          <button
            type="button"
            aria-pressed={display === 'summary'}
            onClick={() => {
              setDisplay('summary')
              setSingle(null)
            }}
          >
            <LayoutGrid />
            套餐概览
          </button>
          <button
            type="button"
            aria-pressed={display === 'compare'}
            onClick={() => {
              setSingle(null)
              setDisplay('compare')
            }}
          >
            <Table2 />
            权益对比
          </button>
        </div>
      </div>
      {display === 'summary' ? (
        <div className={styles.stills}>
          {plans.map((plan, i) => {
            const current = plan.id.toUpperCase() === currentPlan
            const featured = plan.id === recommended.id
            const data = story[plan.id]
            return (
              <article key={plan.id} aria-current={current ? 'true' : undefined} className={featured ? styles.featured : undefined}>
                <div className={styles.banner}>
                  <TeamPlanLandscape scene={i} />
                </div>
                <div className={styles.caption}>
                  <h3>
                    {plan.name}
                    {featured && <small>主推</small>}
                  </h3>
                  <p>{data.line}</p>
                  <PreviewPrice plan={plan} />
                  <dl>
                    <div>
                      <dt>团队席位</dt>
                      <dd>{value(plan.id, 0)}</dd>
                    </div>
                    <div>
                      <dt>存储空间</dt>
                      <dd>{value(plan.id, 1)}</dd>
                    </div>
                  </dl>
                  <ul>
                    {(current && currentValues ? [
                      '项目数量' + currentValues[3], '单文件上传 ' + currentValues[2], currentValues[4] + ' 审阅',
                    ] : data.highlights).map((item) => (
                      <li key={item}>
                        <Check aria-hidden="true" />
                        {item}
                      </li>
                    ))}
                  </ul>
                  {current ? (
                    <button type="button" className={styles.currentPlan} disabled>
                      <Check className="size-4" aria-hidden="true" />
                      当前套餐
                    </button>
                  ) : (
                    <button type="button" className={styles.inquire} onClick={() => consult(plan)}>
                      {'咨询' + plan.name}
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.detailsLink}
                    onClick={() => showTable(plan)}
                    aria-label={'查看' + plan.name + '全部权益'}
                  >
                    查看全部权益
                    <ChevronRight aria-hidden="true" />
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        <div className={styles.compareView}>
          <table
            className="w-full table-fixed tabular-nums"
            id="plan-table"
            aria-labelledby="plan-preview-title"
          >
            <thead>
              <tr>
                <th scope="col" style={{ width: compare ? '26%' : '60%' }}>
                  {compare ? '核心权益' : '权益项目'}
                </th>
                {columns.map((p) => (
                  <th scope="col" key={p.id} className={p.id === 'team' ? styles.reco : undefined}>
                    {p.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(['annualMonthly', 'year', 'month'] as const).map((cycle) => (
                <tr key={cycle} className={styles.priceRow}>
                  <th scope="row">{cycle === 'annualMonthly' ? '年付折合月价' : cycle === 'month' ? '月付' : '年付总价'}</th>
                  {columns.map((plan) => (
                    <td key={plan.id} className={plan.id === 'team' ? styles.reco : undefined}>
                      {planPrice(plan, cycle)}{plan.id === 'enterprise' && '起'}
                    </td>
                  ))}
                </tr>
              ))}
              {previewBenefits.map((benefit, index) => (
                <tr key={benefit.label}>
                  <th scope="row">{benefit.label}</th>
                  {columns.map((plan) => (
                    <td key={plan.id} className={plan.id === 'team' ? styles.reco : undefined}>
                      <BenefitValue value={value(plan.id, index)} compare={compare} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className={styles.comparisonFooter}>
            {single ? (
              <button type="button" onClick={() => showTable(null)}>
                对比全部套餐
              </button>
            ) : (
              <span>横线表示不支持</span>
            )}
            {actionPlan.id.toUpperCase() === currentPlan ? (
              <Button type="button" disabled variant="secondary" className="min-h-[48px]">
                <Check aria-hidden="true" />当前套餐
              </Button>
            ) : (
              <Button type="button" onClick={() => consult(actionPlan)} className="min-h-[48px]">
                <Headphones aria-hidden="true" />
                咨询{actionPlan.name}
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

function formatBytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  return Number((value / 1024 ** index).toFixed(2)) + ' ' + units[index]
}

function Usage({ overview }: { overview: OverviewStats }) {
  const { usage, quota: { maxStorageGB, maxMembers } } = overview
  const live = Number(usage.usedBytes)
  const recycle = Number(usage.recycleBinBytes)
  const total = live + recycle
  const limit = maxStorageGB * 1024 ** 3
  const storageWarning = limit > 0 && total >= limit * 0.8
  const liveColor = limit > 0 && total >= limit ? 'bg-destructive' : storageWarning ? 'bg-amber-600' : 'bg-primary'
  const used = usage.members
  const seats = Math.min(used, maxMembers)
  const linkClass = 'group block min-h-[54px] min-w-0 rounded-md outline-offset-4 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline'
  const track = 'my-3 flex h-2 overflow-hidden rounded-sm bg-foreground/10'
  const arrow = 'size-4 text-muted-foreground motion-safe:transition-transform group-hover:translate-x-0.5 group-hover:text-foreground'
  return (
    <div className="grid gap-6 text-[13px] tabular-nums sm:grid-cols-2 sm:gap-12">
      <Link className={linkClass} href="/studio/team/storage" prefetch={false}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h2 className="inline-flex items-center gap-1 text-sm font-medium">存储空间<ChevronRight className={arrow} aria-hidden="true" /></h2>
          <span className="text-muted-foreground">
            <strong className="font-semibold text-foreground">{formatBytes(total)}</strong> / {limit > 0 ? maxStorageGB + ' GB' : '不限'}
          </span>
        </div>
        {limit > 0 && (
          <div className={track} aria-hidden="true">
            <div className={liveColor} style={{ width: Math.min(100, live / limit * 100) + '%' }} />
            <div className="bg-foreground/40" style={{ width: Math.max(0, Math.min(recycle, limit - live) / limit * 100) + '%' }} />
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className={cn('size-2 rounded-sm', liveColor)} />使用中 {formatBytes(live)}</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-foreground/50" />回收站 {formatBytes(recycle)}</span>
          {Number(usage.reservedBytes) > 0 && <span>含上传预留 {formatBytes(Number(usage.reservedBytes))}</span>}
          {storageWarning && <span className="font-medium text-foreground">{total >= limit ? '空间已满' : '剩余 ' + formatBytes(Number(usage.availableBytes))}</span>}
        </div>
      </Link>
      <Link className={linkClass} href="/studio/team/members" prefetch={false}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h2 className="inline-flex items-center gap-1 text-sm font-medium">成员席位<ChevronRight className={arrow} aria-hidden="true" /></h2>
          <span className="text-muted-foreground"><strong className="font-semibold text-foreground">{used}</strong> / {maxMembers > 0 ? maxMembers + ' 席' : '不限'}</span>
        </div>
        {maxMembers > 0 && (
          <div aria-hidden="true" className={cn(track, maxMembers <= 24 && 'gap-1 bg-transparent')}>
            {maxMembers <= 24
              ? Array.from({ length: maxMembers }, (_, i) => (
                <span key={i} className={cn('flex-1 rounded-sm', i < seats ? 'bg-primary' : 'bg-foreground/10')} />
              ))
              : <span className="bg-primary" style={{ width: seats / maxMembers * 100 + '%' }} />}
          </div>
        )}
        <p className="mt-2 flex flex-wrap gap-x-4 text-muted-foreground">
          {maxMembers > 0 && <span>{used >= maxMembers ? '席位已满' : '剩余 ' + (maxMembers - used) + ' 席'}</span>}
          <span>{usage.projects} 个项目</span><span>{usage.videos} 条视频</span>
        </p>
      </Link>
    </div>
  )
}

export default function TeamPlanPanel({ teamId, teamName, entitlements: initialEntitlements }: TeamPlanPanelProps) {
  const [retry, setRetry] = useState(0)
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
  }, [teamId, retry, giftRevision, initialEntitlements?.entitlementTier, initialEntitlements?.canPlay1080p])

  const info = overview?.entitlements ?? initialEntitlements
  const base = overview?.quota.baseStorageGB ?? 0
  const overLimit = !!overview && base > 0 &&
    BigInt(overview.usage.usedBytes) + BigInt(overview.usage.recycleBinBytes) >= BigInt(base) * BigInt(1024 ** 3)

  return (
    <div lang="zh-CN" className="min-w-0">
      <h1 className="sr-only">套餐与权益</h1>
      <section aria-label="团队用量" className="space-y-7 border-b border-border pb-7 pt-1">
        {overview ? <Usage overview={overview} /> : showSkeleton ? (
          <div aria-busy="true" className="grid gap-6 sm:grid-cols-2">
            <div className="skeleton h-20 rounded-lg" />
            <div className="skeleton h-20 rounded-lg" />
          </div>
        ) : (
          <div role="status" className="flex flex-wrap items-center gap-3 text-sm">
            无法获取最新用量。
            <Button type="button" variant="outline" className={touch} onClick={() => setRetry(value => value + 1)}>重试</Button>
          </div>
        )}
        {info?.hasDirectCreator && info.displayPlan === 'CREATOR' && !['EXPIRED', 'ACTIVE', 'SCHEDULED'].includes(info.creatorGift?.status ?? '') &&
          <p className="text-sm text-muted-foreground">创作者版{planPeriod(info)}</p>}
        <CreatorGiftNotice info={info} overLimit={overLimit} />
        <BetaGiftNotice info={info} compact />
      </section>
      <div className="pt-5">
        <PlanPreview teamId={teamId} teamName={teamName} overview={overview} />
      </div>
    </div>
  )
}
