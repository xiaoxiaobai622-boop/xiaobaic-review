'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { formatStorage as formatBytes, planName } from '@/lib/storage-display'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import type { TeamGiftInfo } from '@/lib/beta-gift'
import ui from '@/components/TeamSection.module.css'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StudioPageSkeleton } from '@/components/StudioPageSkeleton'
import { apiFetch } from '@/lib/api-client'
import { useSearchParams } from 'next/navigation'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

type Data = {
  entitlements: TeamGiftInfo
  retentionDays: number
  quota: { maxStorageGB: number }
  usage: {
    usedBytes: string
    recycleBinBytes: string
    reservedBytes: string
    availableBytes: string | null
    unresolvedObjects: number
    bySource: { history: string; videos: string; assets: string; uploads: string; photos: string }
    projects: number
    members: number
  }
  projects: Array<{ id: string; title: string; sizeBytes: string; historyBytes: string; historyCount: number; updatedAt: string }>
}
export default function TeamStoragePage() {
  const searchParams = useSearchParams()
  const tab = searchParams?.get('tab') || 'report'
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const showSkeleton = useSmoothLoading(loading)
  const [error, setError] = useState('')
  const revision = useBetaGiftBoundary(data?.entitlements)
  const request = useRef(0)
  const load = useCallback(async () => {
    const current = ++request.current
    setLoading(true)
    setError('')
    try {
      const center = await apiFetch('/api/team-center', { cache: 'no-store' })
      if (!center.ok) throw new Error('无法加载团队信息')
      const centerData = await center.json()
      const id = centerData.activeTeamId || centerData.teams?.[0]?.team.id
      if (!id) return
      const response = await apiFetch(`/api/teams/${id}/overview?storage=1`, { cache: 'no-store' })
      if (!response.ok) throw new Error('无法加载团队容量数据')
      const result = await response.json()
      if (current === request.current) setData(result)
    } catch (reason) {
      if (current === request.current) setError(reason instanceof Error ? reason.message : '团队容量数据加载失败')
    } finally {
      if (current === request.current) setLoading(false)
    }
  }, [])
  useEffect(() => {
    const sequence = request
    void load()
    const update = () => { if (document.visibilityState === 'visible') void load() }
    window.addEventListener('team-storage-changed', update)
    window.addEventListener('focus', update)
    const timer = setInterval(update, 60000)
    return () => {
      sequence.current++
      clearInterval(timer)
      window.removeEventListener('team-storage-changed', update)
      window.removeEventListener('focus', update)
    }
  }, [load, revision])
  if (showSkeleton && !data) return <StudioPageSkeleton label="正在加载容量管理..." variant="storage" />
  if (error && !data)
    return (
      <div className={ui.empty} role="alert">
        <p className="text-destructive">{error}</p>
        <Button variant="outline" onClick={() => void load()}>
          重试
        </Button>
      </div>
    )
  if (!data) return loading ? null : <p className={ui.empty}>暂无团队容量数据。</p>

  const { usage, quota, projects } = data
  const bin = BigInt(usage.recycleBinBytes)
  const used = BigInt(usage.usedBytes) + bin
  const total = BigInt(quota.maxStorageGB) * BigInt(1024 ** 3)
  const sources = [
    ['视频素材', Number(usage.bySource.videos)],
    ['历史版本', Number(usage.bySource.history)],
    ['收录文件', Number(usage.bySource.uploads)],
    ['照片', Number(usage.bySource.photos)],
    ['附属文件', Number(usage.bySource.assets)],
    ['回收站', Number(bin)],
  ] as const
  const percent = total > 0 ? (Number(used) / Number(total)) * 100 : null
  const displayPercent = percent === null ? '' : used < total && percent >= 99.95 ? '接近 100' : percent.toFixed(1)
  return (
    <div className={ui.page}>
      <header className={ui.header}>
        <h1>容量管理</h1>
        <Link href="/studio/team/storage/guide" className={ui.link}>如何释放团队存储空间 <ArrowUpRight size={15} /></Link>
        <Link href="/studio/team?tab=plan" className={ui.link}>
          套餐与权益
          <ArrowUpRight size={15} />
        </Link>
      </header>
      {usage.unresolvedObjects > 0 && <p role="status" className="text-sm text-muted-foreground">
        有 {usage.unresolvedObjects} 个文件暂时无法核对大小。请联系团队管理员核查。
      </p>}
      <section className={ui.space} aria-label="团队容量">
        <div className={ui.line}>
          <p className={ui.amount}>
            <span>{planName(data.entitlements.displayPlan)} · </span>
            {formatBytes(used)} <span>/ {total > 0 ? quota.maxStorageGB + ' GB' : '不限容量'}</span>
          </p>
          {percent !== null && (
            <span>
              {used > total ? '超出额度' : '剩余可用'} {formatBytes(used > total ? used - total : BigInt(usage.availableBytes ?? 0))}
            </span>
          )}
        </div>
        <div className={ui.capacityBar} aria-hidden="true">
          {sources.map(([label, bytes], i) => (
            <span key={label} data-source={i} style={{ width: (100 * bytes) / Math.max(Number(used), Number(total), 1) + '%' }} />
          ))}
        </div>
        <div className={ui.line}>
          <span>{percent === null ? '按实际用量统计' : '已使用 ' + displayPercent + '%'}</span>
          <span>{usage.projects} 个项目</span>
        </div>
        {BigInt(usage.reservedBytes) > 0 && <p className={ui.note}>
          已用空间含上传预留 {formatBytes(usage.reservedBytes)}，回收站中的预留在永久清理后释放。
        </p>}
        {usage.availableBytes !== null && <div className={ui.line}>
          <span>可新增 {BigInt(usage.availableBytes).toLocaleString('zh-CN')} 字节</span>
        </div>}
      </section>
      {tab === 'projects' ? (
        <section>
          <div className={ui.line}>
            <h2>项目占用</h2>
            <span>按占用从高到低 · {projects.length} 个可见项目</span>
          </div>
          {projects.length ? (
            <table className={ui.storageList}>
              <thead>
                <tr>
                  <th>项目名称</th>
                  <th>已用容量</th>
                  <th>历史版本</th>
                  <th>最后变更</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((project) => (
                  <tr key={project.id}>
                    <td>
                      <Link href={`/studio/projects/${project.id}`} className={ui.link}>{project.title} <ArrowUpRight size={15} /></Link>
                    </td>
                    <td>{formatBytes(project.sizeBytes)}</td>
                    <td><span className={ui.mobile}>历史版本 </span>{project.historyCount} 个 · {formatBytes(project.historyBytes)}</td>
                    <td>
                      <span className={ui.mobile}>更新于 </span>
                      {new Date(project.updatedAt).toLocaleDateString('zh-CN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className={ui.empty}>暂无可见项目</p>
          )}
        </section>
      ) : tab === 'team' ? (
        <section>
          <h2>团队资源库</h2>
          <div className={ui.sourceRow}>
            <span data-source="2" />
            收录文件<strong>{formatBytes(usage.bySource.uploads)}</strong>
          </div>
          <p className={ui.note}>收录文件已计入团队容量。</p>
        </section>
      ) : tab === 'personal' ? (
        <section>
          <h2>个人资源库</h2>
          <p className={ui.note}>个人资源库暂未开放，不占用团队容量。</p>
        </section>
      ) : (
        <div className={ui.split}>
          <section>
            <h2>空间分布</h2>
            <ul>
              {sources.map(([label, bytes], i) => (
                <li className={ui.sourceRow} key={label}>
                  <span data-source={i} />
                  {label}
                  <strong>{formatBytes(bytes)}</strong>
                </li>
              ))}
            </ul>
          </section>
          <aside>
            <h2>容量计算规则</h2>
            <p className={ui.note}>同一存储对象只计一次。照片预览及缩略图计入照片占用。</p>
            <p className={ui.note}>回收站内的文件仍占用空间，保留 {data.retentionDays} 天。</p>
            <Link href="/studio/team/storage?tab=projects" className={ui.link}>
              查看项目占用
              <ArrowUpRight size={15} />
            </Link>
          </aside>
        </div>
      )}
    </div>
  )
}
