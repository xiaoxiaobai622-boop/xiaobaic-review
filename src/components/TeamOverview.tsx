'use client'

import { type TeamGiftInfo, giftedPlanLabel } from '@/lib/beta-gift'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight, ChevronRight, FolderKanban } from 'lucide-react'
import styles from './TeamAdmin.module.css'
import { apiFetch } from '@/lib/api-client'
import { InitialsAvatar } from '@/components/InitialsAvatar'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

type OverviewData = {
  team: { name: string; avatarUrl: string | null; status: string; createdAt: string; subscriptionPlan: string; subscriptionExpiresAt: string | null }
  entitlements?: TeamGiftInfo & {
    displayPlan: 'FREE' | 'ENTERPRISE' | 'CREATOR'
    entitlementTier: 'ENTERPRISE' | 'LEGACY_PRESERVED' | 'FREE' | 'CREATOR'
    isEnterprise: boolean
    hasLegacyEntitlement: boolean
  }
  quota: { maxMembers: number; maxProjects: number; maxVideos: number; maxStorageGB: number }
  usage: {
    members: number
    projects: number
    videos: number
    usedBytes: string
    recycleBinBytes: string
    reservedBytes: string
    availableBytes: string | null
    bySource: { videos: string; assets: string; uploads: string; photos: string }
  }
  projects: Array<{
    id: string
    title: string
    status: string
    createdAt: string
    updatedAt: string
    _count: { videos: number; members: number }
  }>
}

function formatBytes(value: string | number) {
  const bytes = typeof value === 'string' ? Number(value) : value
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const amount = bytes / 1024 ** index
  return `${amount >= 10 || index === 0 ? amount.toFixed(0) : amount.toFixed(2)} ${units[index]}`
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date(value),
  )
}

function formatSubscription(data: Pick<OverviewData, 'team' | 'entitlements'>) {
  if (data.team.status !== 'ACTIVE') return '已停用'
  const gift = giftedPlanLabel(data.entitlements)
  if (gift) return gift
  if (data.entitlements?.isEnterprise) return '企业版'
  if (data.entitlements?.betaGift?.status === 'SCHEDULED') return '免费版（内测赠送待生效）'
  if (data.entitlements?.hasLegacyEntitlement) return data.entitlements.betaGift ? '免费版（有独立授权）' : '免费版（原内测权益已保留）'
  return '免费版'
}

const statusLabels: Record<string, string> = {
  IN_REVIEW: '审阅中',
  APPROVED: '已通过',
  SHARE_ONLY: '仅分享',
  ARCHIVED: '已归档',
}

export default function TeamOverview({
  teamId,
  createAction,
}: {
  teamId: string
  createAction: React.ReactNode
}) {
  const [data, setData] = useState<OverviewData | null>(null)
  const giftRevision = useBetaGiftBoundary(data?.entitlements)
  const [loading, setLoading] = useState(true)
  const showSkeleton = useSmoothLoading(loading)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    apiFetch(`/api/teams/${teamId}/overview`)
      .then(async (response) => {
        if (!response.ok) throw new Error('团队概览加载失败')
        return response.json() as Promise<OverviewData>
      })
      .then((next) => {
        if (!cancelled) setData(next)
      })
      .catch((reason) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '团队概览加载失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [teamId, giftRevision])

  const liveBytes = data ? Number(data.usage.usedBytes) : 0
  const recycleBinBytes = data ? Number(data.usage.recycleBinBytes) : 0
  // The upload gate charges for recycle-bin contents too — those files are still in
  // the bucket for 7 days — so the usage bar has to include them or it contradicts a 413.
  const usedBytes = liveBytes + recycleBinBytes
  const capacityBytes = data ? data.quota.maxStorageGB * 1024 ** 3 : 0
  const usedPercent = capacityBytes > 0 ? Math.min(100, (usedBytes / capacityBytes) * 100) : 0
  if (!data) {
    if (error) return (
      <div className={styles.row}>
        <p role="alert" className="text-sm text-destructive">{error}</p>
        {createAction}
      </div>
    )
    return showSkeleton ? (
      <div className="skeleton-group space-y-6" aria-label="正在加载团队概览">
        <div className="skeleton h-16 rounded-lg" />
        <div className="skeleton h-64 rounded-lg" />
      </div>
    ) : null
  }

  const { team, usage, quota, projects } = data
  const seats = quota.maxMembers
  const seatPercent = seats > 0 ? Math.min(100, (usage.members / seats) * 100) : 0
  const livePercent = usedBytes > 0 ? (liveBytes / usedBytes) * usedPercent : 0

  return (
    <section aria-labelledby="team-overview-heading" className={styles.overview}>
      <header className={styles.identity}>
        <InitialsAvatar
          name={team.name}
          src={team.avatarUrl}
          size="lg"
          isInternal
          className="size-14 shrink-0 rounded-xl text-xl"
        />
        <div className="min-w-0 flex-1">
          <h1 id="team-overview-heading" className="truncate text-2xl font-semibold" title={team.name}>
            {team.name}
          </h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
            <Link href="/studio/team?tab=plan" className={styles.subLink}>
              {formatSubscription(data)}
              <ChevronRight size={14} />
            </Link>
            <span>创建于 {formatDate(team.createdAt)}</span>
          </div>
        </div>
        {createAction}
      </header>
      <div className={styles.overviewGrid}>
        <section className="min-w-0">
          <div className={styles.row}>
            <h2>最近更新</h2>
            <Link className={styles.subLink} href="/studio/team/projects">
              全部项目
              <ChevronRight size={15} />
            </Link>
          </div>
          <p className={styles.caption}>
            团队共有 {usage.projects} 个项目，{usage.videos} 个视频
          </p>
          {!projects.length ? (
            <div className="flex min-h-44 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
              <FolderKanban size={25} strokeWidth={1.5} />
              暂无活跃项目
            </div>
          ) : (
            <ul className={styles.projectRows}>
              {projects.map((project) => (
                <li key={project.id}>
                  <div className="min-w-0">
                    <p className="truncate font-medium" title={project.title}>
                      {project.title}
                    </p>
                    <p className={styles.meta}>
                      {project._count.videos} 个视频 · {project._count.members} 位成员
                    </p>
                  </div>
                  <span className={styles.status} data-project-status={project.status}>
                    {statusLabels[project.status] ?? project.status}
                  </span>
                  <time dateTime={project.updatedAt}>{formatDate(project.updatedAt)}</time>
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside className={styles.resources} aria-label="团队用量">
          <div className={styles.row}>
            <h2>团队席位</h2>
            <Link href="/studio/team/members" className={styles.subLink}>
              查看成员
              <ArrowUpRight size={15} />
            </Link>
          </div>
          <p className={styles.amount}>
            {usage.members} 人 <span>/ {seats > 0 ? seats + ' 席' : '不限席位'}</span>
          </p>
          {seats > 0 && (
            <>
              <div aria-hidden="true" className={styles.meter}>
                <span style={{ width: seatPercent + '%' }} />
              </div>
              <p className={styles.caption}>
                {usage.members > seats
                  ? '已超出 ' + (usage.members - seats) + ' 席'
                  : '剩余 ' + (seats - usage.members) + ' 席'}
              </p>
            </>
          )}
          <div className={styles.row}>
            <h2>存储空间</h2>
            <Link href="/studio/team/storage" className={styles.subLink}>
              容量明细
              <ArrowUpRight size={15} />
            </Link>
          </div>
          <p className={styles.amount}>
            {formatBytes(usedBytes)} <span>/ {capacityBytes > 0 ? quota.maxStorageGB + ' GB' : '不限容量'}</span>
          </p>
          {capacityBytes > 0 && (
            <div className={styles.meter} aria-label={'已使用 ' + usedPercent.toFixed(1) + '%'} role="img">
              <span style={{ width: livePercent + '%' }} />
              <span style={{ width: usedPercent - livePercent + '%' }} />
            </div>
          )}
          <dl className={styles.legend}>
            <div>
              <dt>使用中</dt>
              <dd>{formatBytes(liveBytes)}</dd>
            </div>
            <div>
              <dt>回收站</dt>
              <dd>{formatBytes(recycleBinBytes)}</dd>
            </div>
            {capacityBytes > 0 && (
              <div>
                <dt>{usedBytes > capacityBytes ? '超出额度' : '剩余可用'}</dt>
                <dd>{formatBytes(usedBytes > capacityBytes ? usedBytes - capacityBytes : Number(data.usage.availableBytes))}</dd>
              </div>
            )}
          </dl>
          <p className={styles.caption}>回收站中的文件仍占空间，转码切片和封面不计入用量。
            {Number(data.usage.reservedBytes) > 0 && <>已用空间含上传预留 {formatBytes(data.usage.reservedBytes)}。</>}</p>
        </aside>
      </div>
    </section>
  )
}
