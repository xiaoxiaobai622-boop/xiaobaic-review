'use client'

import TeamSelect from '@/components/TeamSelect'
import { SelectItem } from '@/components/ui/select'

import { usePresence } from '@/hooks/usePresence'
import { useEffect, useState, useId } from 'react'
import ui from '@/components/TeamSection.module.css'
import { Button } from '@/components/ui/button'
import TeamDateField from '@/components/TeamDateField'
import { StudioPageSkeleton } from '@/components/StudioPageSkeleton'
import { apiFetch } from '@/lib/api-client'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

type AuditActor = { id: string; name: string | null; email: string | null }
type AuditEvent = {
  id: string
  action: string
  metadata: unknown
  createdAt: string
  actor: AuditActor | null
  target: AuditActor | null
}
type TeamMemberOption = { user: { id: string; name: string | null; email: string } }

const actionLabels: Record<string, string> = {
  INVITE_CREATED: '创建邀请',
  INVITE_REVOKED: '撤销邀请',
  INVITE_ACCEPTED: '接受邀请',
  JOIN_APPROVED: '通过加入申请',
  JOIN_REJECTED: '拒绝加入申请',
  ROLE_CHANGED: '修改团队角色',
  MEMBER_ACCESS_CHANGED: '修改项目访问',
  PROJECT_ROLE_CHANGED: '修改项目角色',
  MEMBER_DISABLED: '停用成员',
  MEMBER_ENABLED: '启用成员',
  MEMBER_REMOVED: '移除成员',
  MEMBER_LEFT: '成员退出',
  OWNER_TRANSFERRED: '转让负责人',
  SEAT_LIMIT_HIT: '席位已满',
  PROJECT_RESTRICTED_CHANGED: '修改受限项目',
}

function actorLabel(actor: AuditActor | null) {
  return actor?.name || actor?.email || actor?.id || '系统'
}

function AuditRow({ event }: { event: AuditEvent }) {
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const presence = usePresence(open, 160)
  return (
    <>
      <tr>
        <td>
          <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString('zh-CN')}</time>
        </td>
        <td>
          <span className={ui.mobile}>操作人　</span>
          <strong>{actorLabel(event.actor)}</strong>
        </td>
        <td>{actionLabels[event.action] || event.action}</td>
        <td>
          <span className={ui.mobile}>对象　</span>
          {event.target ? actorLabel(event.target) : '—'}
        </td>
        <td>
          {event.metadata ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={detailsId}
              className={ui.link}
              onClick={() => setOpen((value) => !value)}
            >
              {open ? '收起详情' : '查看详情'}
            </button>
          ) : (
            '—'
          )}
        </td>
      </tr>
      {presence.mounted && (
        <tr className={ui.expanded} aria-hidden={!open} inert={!open}>
          <td colSpan={5}>
            <div id={detailsId} data-state={presence.state} className={ui.reveal}>
              <div>
                <pre>{JSON.stringify(event.metadata, null, 2)}</pre>
              </div>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

export default function TeamAuditPage() {
  const [teamId, setTeamId] = useState<string | null>(null)
  const [members, setMembers] = useState<TeamMemberOption[]>([])
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [action, setAction] = useState('ALL')
  const [actorUserId, setActorUserId] = useState('ALL')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadedOnce, setLoadedOnce] = useState(false)
  const showSkeleton = useSmoothLoading(loading && !loadedOnce)
  const [error, setError] = useState('')

  const load = async (id: string, filters: { action: string; actorUserId: string; from: string; to: string }) => {
    const { action, actorUserId, from, to } = filters
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ limit: '100' })
      if (action !== 'ALL') params.set('action', action)
      if (actorUserId !== 'ALL') params.set('actorUserId', actorUserId)
      if (from) params.set('from', from)
      if (to) params.set('to', to)
      const response = await apiFetch(`/api/teams/${id}/audit?${params.toString()}`, { cache: 'no-store' })
      if (!response.ok)
        throw new Error(response.status === 403 ? '只有团队负责人或管理员可以查看操作日志。' : '操作日志加载失败')
      const data = await response.json()
      setEvents(data.events || [])
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '操作日志加载失败')
    } finally {
      setLoadedOnce(true)
      setLoading(false)
    }
  }

  useEffect(() => {
    ;(async () => {
      try {
        const center = await apiFetch('/api/team-center', { cache: 'no-store' })
        const data = await center.json()
        const id = data.activeTeamId || data.teams?.[0]?.team.id
        if (!id) {
          setLoadedOnce(true)
          setLoading(false)
          return
        }
        setTeamId(id)
        const memberResponse = await apiFetch(`/api/teams/${id}/members`, { cache: 'no-store' })
        if (memberResponse.ok) setMembers((await memberResponse.json()).members || [])
        await load(id, { action: 'ALL', actorUserId: 'ALL', from: '', to: '' })
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : '操作日志加载失败')
        setLoadedOnce(true)
        setLoading(false)
      }
    })()
  }, [])

  if (showSkeleton) return <StudioPageSkeleton label="正在加载操作日志..." variant="audit" />

  const applyFilters = () => {
    if (teamId) void load(teamId, { from, to, action, actorUserId })
  }
  return (
    <div className={ui.page}>
      <header className={ui.header}>
        <h1>操作日志</h1>
        <span className={ui.count}>最多显示最近 100 条记录</span>
      </header>
      <form
        className={ui.auditFilters}
        onSubmit={(event) => {
          event.preventDefault()
          applyFilters()
        }}
      >
        <TeamDateField label="开始日期" value={from} max={to || undefined} onChange={setFrom} />
        <TeamDateField label="结束日期" value={to} min={from || undefined} onChange={setTo} />
        <label>
          操作人
          <TeamSelect aria-label="操作人" value={actorUserId} onValueChange={(value) => setActorUserId(value)}>
            <SelectItem value="ALL">全部操作人</SelectItem>
            {members.map(({ user }) => (
              <SelectItem key={user.id} value={user.id}>
                {user.name || user.email}
              </SelectItem>
            ))}
          </TeamSelect>
        </label>
        <label>
          动作
          <TeamSelect aria-label="动作" value={action} onValueChange={(value) => setAction(value)}>
            <SelectItem value="ALL">全部动作</SelectItem>
            {Object.entries(actionLabels).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </TeamSelect>
        </label>
        <Button type="submit" disabled={loading || !teamId}>
          筛选
        </Button>
      </form>
      {error ? (
        <div role="alert" className={ui.empty}>
          <p className="text-destructive">{error}</p>
          {teamId && (
            <Button variant="outline" onClick={applyFilters}>
              重试
            </Button>
          )}
        </div>
      ) : (
        <section aria-busy={loading}>
          <div className={ui.line}>
            <h2>操作记录</h2>
            <span>{loading ? '加载中…' : events.length + ' 条'}</span>
          </div>
          {events.length === 0 ? (
            !loading && <div className={ui.empty}>没有匹配的操作日志，请调整筛选条件。</div>
          ) : (
            <table className={ui.auditTable}>
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作人</th>
                  <th>动作</th>
                  <th>对象</th>
                  <th>详情</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <AuditRow key={event.id} event={event} />
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  )
}
