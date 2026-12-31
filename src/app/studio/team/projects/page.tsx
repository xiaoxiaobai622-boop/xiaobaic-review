'use client'

import TeamSelect from '@/components/TeamSelect'
import { SelectItem } from '@/components/ui/select'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight, Plus, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useSearchParams } from 'next/navigation'
import ui from '@/components/TeamSection.module.css'
import { Input } from '@/components/ui/input'
import { apiFetch } from '@/lib/api-client'

type Project = {
  id: string
  title: string
  projectCode: string
  clientCompany?: { name: string } | null
  companyName?: string | null
  slug: string
  status: string
  createdAt: string
  updatedAt: string
  _count?: { videos: number; comments: number }
}
const statusLabels: Record<string, string> = {
  IN_REVIEW: '审阅中',
  APPROVED: '已通过',
  SHARE_ONLY: '仅分享',
  ARCHIVED: '已归档',
}
export default function TeamProjectsPage() {
  const searchParams = useSearchParams()
  const tab = searchParams?.get('tab') || 'list'
  const [projects, setProjects] = useState<Project[]>([])
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('ALL')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const load = async () => {
    setLoading(true)
    setError('')
    try {
      const response = await apiFetch('/api/projects')
      if (!response.ok) {
        setProjects([])
        setError(
          response.status === 403
            ? '没有权限读取项目列表，请确认你已加入当前团队'
            : `项目列表加载失败（HTTP ${response.status}）`,
        )
        return
      }
      const data = await response.json()
      setProjects(data.projects || [])
    } catch {
      setProjects([])
      setError('项目列表加载失败，请检查网络后重试')
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load()
  }, [])
  const filtered = useMemo(
    () =>
      projects.filter(
        (project) =>
          (status === 'ALL' || project.status === status) &&
          project.title.toLowerCase().includes(query.toLowerCase()),
      ),
    [projects, query, status],
  )

  const byClient = useMemo(() => {
    const groups = new Map<string, Project[]>()
    if (tab === 'groups')
      for (const project of projects) {
        const client = project.clientCompany?.name || project.companyName || '未关联客户'
        const group = groups.get(client)
        if (group) group.push(project)
        else groups.set(client, [project])
      }
    return Array.from(groups)
  }, [projects, tab])

  const listing = (items: Project[]) => (
    <table className={ui.projects}>
      <thead>
        <tr>
          <th>项目名称</th>
          <th>状态</th>
          <th>视频</th>
          <th>批注</th>
          <th>创建时间</th>
          <th className="text-right">操作</th>
        </tr>
      </thead>
      <tbody>
        {items.map((project) => (
          <tr key={project.id}>
            <td>
              <strong>{project.title}</strong>
              <span className={ui.note}>{project.projectCode}</span>
            </td>
            <td>
              <span className={ui.status} data-kind={project.status}>
                {statusLabels[project.status] || project.status}
              </span>
            </td>
            <td>
              {project._count?.videos ?? 0}
              <span className={ui.mobile}> 个视频</span>
            </td>
            <td>
              {project._count?.comments ?? 0}
              <span className={ui.mobile}> 条批注</span>
            </td>
            <td>
              <span className={ui.mobile}>创建于 </span>
              {new Date(project.createdAt).toLocaleDateString('zh-CN')}
            </td>
            <td>
              <Link
                href={`/studio/projects/${project.id}`}
                aria-label={'打开项目 ' + project.title}
                className={ui.link}
              >
                打开
                <ArrowUpRight size={15} aria-hidden="true" />
              </Link>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
  return (
    <div className={ui.page}>
      <header className={ui.header}>
        <h1>项目管理</h1>
        <Button asChild>
          <Link href="/studio/projects/new">
            <Plus size={16} />
            新建项目
          </Link>
        </Button>
      </header>
      {loading ? (
        <div className={ui.loading} aria-busy="true">
          <span className="sr-only" role="status">
            正在加载项目...
          </span>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton h-10 rounded-md" />
          ))}
        </div>
      ) : error ? (
        <div className={ui.empty} role="alert">
          <p className="text-destructive">{error}</p>
          <Button variant="outline" onClick={() => void load()}>
            重试
          </Button>
        </div>
      ) : tab === 'groups' ? (
        <>
          <div className={ui.line}>
            <h2>按客户分组</h2>
            <span>{projects.length} 个项目</span>
          </div>
          {byClient.length === 0 && <div className={ui.empty}>暂无可分组的项目</div>}
          {byClient.map(([client, items]) => (
            <section className={ui.group} key={client}>
              <h3>
                {client}
                <span>{items.length} 个项目</span>
              </h3>
              {listing(items)}
            </section>
          ))}
        </>
      ) : tab === 'status' ? (
        <>
          <div className={ui.line}>
            <h2>项目状态分布</h2>
            <span>共 {projects.length} 个项目</span>
          </div>
          <ul className={ui.distribution}>
            {Object.entries(statusLabels).map(([key, label]) => {
              const count = projects.filter((p) => p.status === key).length
              const percent = projects.length ? (count / projects.length) * 100 : 0
              return (
                <li key={key} data-kind={key}>
                  <span className={ui.status}>{label}</span>
                  <div className={ui.bar}>
                    <span style={{ width: percent + '%' }} />
                  </div>
                  <strong>{count} 个</strong>
                  <span>{percent.toFixed(0)}%</span>
                </li>
              )
            })}
          </ul>
        </>
      ) : (
        <>
          <div className={ui.tools}>
            <div className={ui.search}>
              <Search size={16} />
              <Input
                aria-label="搜索项目名称"
                placeholder="搜索项目名称"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <TeamSelect
              aria-label="按项目状态筛选"
              value={status}
              onValueChange={(value) => setStatus(value)}
            >
              <SelectItem value="ALL">全部状态</SelectItem>
              {Object.entries(statusLabels).map(([key, label]) => (
                <SelectItem key={key} value={key}>
                  {label}
                </SelectItem>
              ))}
            </TeamSelect>
            <span className={ui.count}>{filtered.length} 个项目</span>
          </div>
          {filtered.length ? (
            listing(filtered)
          ) : (
            <div className={ui.empty}>
              {projects.length ? '没有匹配的项目，请调整搜索或筛选条件。' : '暂无项目'}
            </div>
          )}
        </>
      )}
    </div>
  )
}
