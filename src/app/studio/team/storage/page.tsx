'use client'

import { useEffect, useState } from 'react'
import ui from '@/components/TeamSection.module.css'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { StudioPageSkeleton } from '@/components/StudioPageSkeleton'
import { apiFetch } from '@/lib/api-client'
import { useSearchParams } from 'next/navigation'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

type Data = {
  quota: { maxStorageGB: number }
  usage: {
    usedBytes: string
    recycleBinBytes: string
    bySource: { videos: string; assets: string; uploads: string; photos: string }
    projects: number
    members: number
  }
  projects: Array<{ id: string; title: string; sizeBytes: string; updatedAt: string }>
}
const formatBytes = (value: string | number) => {
  const bytes = Number(value)
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const amount = bytes / 1024 ** i
  return `${amount >= 10 || i === 0 ? amount.toFixed(0) : amount.toFixed(2)} ${units[i]}`
}

export default function TeamStoragePage() {
  const searchParams = useSearchParams()
  const tab = searchParams?.get('tab') || 'report'
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const showSkeleton = useSmoothLoading(loading)
  const [error, setError] = useState('')
  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const center = await apiFetch('/api/team-center', { cache: 'no-store' })
      if (!center.ok) throw new Error('无法加载团队信息')
      const centerData = await center.json()
      const id = centerData.activeTeamId || centerData.teams?.[0]?.team.id
      if (!id) return
      const response = await apiFetch(`/api/teams/${id}/overview`, { cache: 'no-store' })
      if (!response.ok) throw new Error('无法加载团队容量数据')
      setData(await response.json())
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '团队容量数据加载失败')
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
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
  const bin = Number(usage.recycleBinBytes)
  const used = Number(usage.usedBytes) + bin
  const total = quota.maxStorageGB * 1024 ** 3
  const sources = [
    ['视频原片', Number(usage.bySource.videos)],
    ['收录文件', Number(usage.bySource.uploads)],
    ['批注素材与照片', Number(usage.bySource.assets) + Number(usage.bySource.photos)],
    ['回收站', bin],
  ] as const
  const percent = total > 0 ? (used / total) * 100 : null
  return (
    <div className={ui.page}>
      <header className={ui.header}>
        <h1>容量管理</h1>
        <Link href="/studio/team?tab=plan" className={ui.link}>
          套餐与权益
          <ArrowUpRight size={15} />
        </Link>
      </header>
      <section className={ui.space} aria-label="团队容量">
        <div className={ui.line}>
          <p className={ui.amount}>
            {formatBytes(used)} <span>/ {total > 0 ? quota.maxStorageGB + ' GB' : '不限容量'}</span>
          </p>
          {percent !== null && (
            <span>
              {used > total ? '超出额度' : '剩余可用'} {formatBytes(Math.abs(total - used))}
            </span>
          )}
        </div>
        <div className={ui.capacityBar} aria-hidden="true">
          {sources.map(([label, bytes], i) => (
            <span key={label} data-source={i} style={{ width: (100 * bytes) / Math.max(used, total, 1) + '%' }} />
          ))}
        </div>
        <div className={ui.line}>
          <span>{percent === null ? '按实际用量统计' : '已使用 ' + percent.toFixed(1) + '%'}</span>
          <span>{usage.projects} 个项目</span>
        </div>
      </section>
      {tab === 'projects' ? (
        <section>
          <div className={ui.line}>
            <h2>项目占用</h2>
            <span>最近更新的 {projects.length} 个未归档项目</span>
          </div>
          {projects.length ? (
            <table className={ui.storageList}>
              <thead>
                <tr>
                  <th>项目名称</th>
                  <th>已用容量</th>
                  <th>最后变更</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((project) => (
                  <tr key={project.id}>
                    <td>
                      <strong>{project.title}</strong>
                    </td>
                    <td>{formatBytes(project.sizeBytes)}</td>
                    <td>
                      <span className={ui.mobile}>更新于 </span>
                      {new Date(project.updatedAt).toLocaleDateString('zh-CN')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className={ui.empty}>暂无未归档项目</p>
          )}
        </section>
      ) : tab === 'team' ? (
        <section>
          <h2>团队资源库</h2>
          <div className={ui.sourceRow}>
            <span data-source="1" />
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
            <p className={ui.note}>只计算上传的素材文件。转码切片和封面不占用额度。</p>
            <p className={ui.note}>回收站内的文件仍占用空间，7 天内可以恢复。</p>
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
