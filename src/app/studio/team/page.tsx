'use client'

import { useStudioTitle } from '@/lib/use-studio-title'
import { type TeamGiftInfo, giftedPlanLabel } from '@/lib/beta-gift'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Building2, CheckCircle2, Pencil, Plus, UserRound } from 'lucide-react'
import { useSearchParams } from 'next/navigation'
import { appPrompt } from '@/components/AppDialogProvider'
import TeamOverview from '@/components/TeamOverview'
import TeamPlanPanel from '@/components/TeamPlanPanel'
import TeamDangerZone from '@/components/TeamDangerZone'
import { TeamPushSetup } from '@/components/TeamPushSetup'
import { useAuth } from '@/components/AuthProvider'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StudioPageSkeleton } from '@/components/StudioPageSkeleton'
import { apiFetch, apiPatch, apiPost } from '@/lib/api-client'
import { getActiveTeamId, setActiveTeamId } from '@/lib/team-store'
import { maskPhoneDisplay } from '@/lib/phone-display'
import { InitialsAvatar } from '@/components/InitialsAvatar'
import { useActionFeedback, ActionFeedback } from '@/components/ActionFeedback'
import { useSmoothLoading } from '@/hooks/useSmoothLoading'

type TeamRole = 'OWNER' | 'ADMIN' | 'MEMBER'
type TeamCenterItem = {
  role: TeamRole
  team: { id: string; name: string; slug: string; avatarUrl: string | null; status: string; _count?: { members: number; projects: number } }
}
type TeamData = TeamCenterItem['team'] & {
  createdAt: string
  createdById: string
  subscriptionPlan: string
  subscriptionStartedAt: string
  subscriptionExpiresAt: string | null
  status: string
  members: TeamMemberProfile[]
  quota?: { maxMembers: number; maxProjects: number; maxVideos: number; maxStorageGB: number } | null
  entitlements?: TeamGiftInfo & {
    displayPlan: 'FREE' | 'ENTERPRISE'
    entitlementTier: 'ENTERPRISE' | 'LEGACY_PRESERVED' | 'FREE'
    isEnterprise: boolean
    hasLegacyEntitlement: boolean
  }
}
type TeamMemberProfile = {
  id: string
  role: TeamRole
  status: string
  teamNickname: string | null
  teamProfession: string | null
  department: string | null
  bio: string | null
  user: { id: string; name: string | null; email: string; phone: string | null; avatarUrl: string | null }
}

function formatTeamExpiry(team: Pick<TeamData, 'status' | 'entitlements'>) {
  if (team.status !== 'ACTIVE') return '已停用'
  const gift = giftedPlanLabel(team.entitlements)
  if (gift) return gift
  return '长期有效'
}

/** 额度说明：数字一律从团队真实 quota 读，「不限」按 0/负数口径判。 */
function describeTeamQuota(team: TeamData) {
  const quota = team.quota
  if (!quota) return '额度由团队设置给出，稍后重新加载可查看具体数值。'
  const unlimited = (value: number) => !(value > 0)
  const seats = `${quota.maxMembers} 名成员`
  const storage = `${quota.maxStorageGB} GB 存储`
  const projects = unlimited(quota.maxProjects) ? '项目数量不限' : `最多 ${quota.maxProjects} 个项目`
  const videos = unlimited(quota.maxVideos) ? '视频数量不限' : `最多 ${quota.maxVideos} 条视频`
  return `${seats}、${storage}，${projects}、${videos}。`
}

function describeSubscriptionPlan(team: Pick<TeamData, 'status' | 'entitlements'>) {
  if (team.status !== 'ACTIVE') return '当前团队已停用'
  const gift = giftedPlanLabel(team.entitlements)
  if (gift) return gift
  if (team.entitlements?.isEnterprise) return '当前为企业版'
  if (team.entitlements?.betaGift?.status === 'SCHEDULED') return '当前为免费版，内测赠送待生效'
  if (team.entitlements?.hasLegacyEntitlement) return team.entitlements.betaGift ? '当前为免费版（有独立授权）' : '当前为免费版（原内测权益已保留）'
  return '当前为免费版'
}

function TeamInfoPanel({ team, role, onSaved }: { team: TeamData; role: TeamRole | null; onSaved?: () => void }) {
  const [name, setName] = useState(team.name)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [copiedId, setCopiedId] = useState(false)
  const nameFeedback = useActionFeedback()
  useEffect(() => setName(team.name), [team.name])

  const save = async () => {
    if (!name.trim() || saving) return
    setSaving(true)
    nameFeedback.clear()
    try {
      await apiPatch(`/api/teams/${team.id}`, { name: name.trim() })
      setEditing(false)
      nameFeedback.show('success', '团队名称已保存')
      onSaved?.()
    } catch (reason) {
      nameFeedback.show('error', reason instanceof Error ? reason.message : '保存失败，请稍后重试')
    } finally { setSaving(false) }
  }

  const copyTeamId = async () => {
    await navigator.clipboard.writeText(team.id)
    setCopiedId(true)
    window.setTimeout(() => setCopiedId(false), 1600)
  }

  return <div className="space-y-5">
    <Card><CardHeader><CardTitle className="text-base">基本资料</CardTitle></CardHeader><CardContent>
      <div className="max-w-2xl divide-y divide-border/70">
        <div className="pb-3">
          <div className="flex items-center gap-4">
            <span className="w-20 shrink-0 text-sm text-muted-foreground">团队名称</span>
            {editing ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <input autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={80} className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary" />
                <Button size="sm" onClick={save} disabled={saving || !name.trim()}>保存</Button>
                <Button size="sm" variant="outline" onClick={() => { setName(team.name); setEditing(false) }}>取消</Button>
              </div>
            ) : (
              <>
                <p className="min-w-0 flex-1 truncate text-sm font-medium">{team.name}</p>
                {role === 'OWNER' && (
                  <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground" onClick={() => setEditing(true)} aria-label="修改团队名称">
                    <Pencil className="h-3.5 w-3.5" />修改
                  </Button>
                )}
              </>
            )}
          </div>
          {nameFeedback.feedback && <div className="ml-24 mt-2"><ActionFeedback feedback={nameFeedback.feedback} onDismiss={nameFeedback.clear} /></div>}
        </div>
        <div className="flex items-center gap-4 pt-3">
          <span className="w-20 shrink-0 text-sm text-muted-foreground">团队 ID</span>
          <code className="min-w-0 flex-1 truncate font-mono text-sm">{team.id}</code>
          <Button type="button" variant="outline" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={() => void copyTeamId()}>{copiedId ? '已复制' : '复制'}</Button>
        </div>
        <p className="ml-24 text-xs text-muted-foreground">用于接口与运营后台定位。发客户的地址请用「分享审阅链接」里的短码——这串号打不开分享页。</p>
      </div>
    </CardContent></Card>
    <Card><CardHeader><CardTitle className="text-base">团队规模</CardTitle></CardHeader><CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-4"><div><p className="text-xs text-muted-foreground">成员</p><p className="mt-1 text-xl font-semibold">{team._count?.members ?? 0}</p></div><div><p className="text-xs text-muted-foreground">项目</p><p className="mt-1 text-xl font-semibold">{team._count?.projects ?? 0}</p></div><div><p className="text-xs text-muted-foreground">创建时间</p><p className="mt-1 text-sm">{new Date(team.createdAt).toLocaleDateString('zh-CN')}</p></div><div><p className="text-xs text-muted-foreground">团队有效期</p><p className={`mt-1 text-sm font-medium ${team.status !== 'ACTIVE' ? 'text-destructive' : 'text-primary'}`}>{formatTeamExpiry(team)}</p></div></CardContent></Card>
    <Card lang="zh-CN">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">当前套餐</CardTitle>
        <Button asChild variant="outline" size="sm" className="max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px]">
          <Link href="/studio/team?tab=plan">套餐与权益</Link>
        </Button>
      </CardHeader>
      <CardContent>
        <div className="flex items-start gap-3 rounded-md border border-primary/20 bg-primary-visible p-3">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div>
            <p className="text-sm font-medium">{describeSubscriptionPlan(team)}</p>
            <p className="mt-1 text-xs text-muted-foreground">{describeTeamQuota(team)}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  </div>
}

function PersonalInfoPanel({ team, onSaved }: { team: TeamData; onSaved?: () => void }) {
  const { user } = useAuth()
  const member = team.members.find((item) => item.user.id === user?.id)
  const [teamNickname, setTeamNickname] = useState(member?.teamNickname || '')
  const [teamProfession, setTeamProfession] = useState(member?.teamProfession || '')
  const [department, setDepartment] = useState(member?.department || '')
  const [bio, setBio] = useState(member?.bio || '')
  const [saving, setSaving] = useState(false)
  const personalFeedback = useActionFeedback()

  useEffect(() => {
    setTeamNickname(member?.teamNickname || '')
    setTeamProfession(member?.teamProfession || '')
    setDepartment(member?.department || '')
    setBio(member?.bio || '')
  }, [member?.id, member?.teamNickname, member?.teamProfession, member?.department, member?.bio])

  const save = async () => {
    if (!member || saving) return
    setSaving(true)
    personalFeedback.clear()
    try {
      await apiPatch(`/api/teams/${team.id}/members/${member.user.id}`, {
        teamNickname: teamNickname.trim() || null,
        teamProfession: teamProfession.trim() || null,
        department: department.trim() || null,
        bio: bio.trim() || null,
      })
      personalFeedback.show('success', '团队个人资料已保存，新的批注会使用这些信息。')
      onSaved?.()
    } catch (reason) {
      personalFeedback.show('error', reason instanceof Error ? reason.message : '保存失败，请稍后重试')
    } finally { setSaving(false) }
  }

  return <div className="space-y-5">
    <Card><CardHeader><CardTitle className="text-base">账号资料</CardTitle></CardHeader><CardContent>
      <div className="flex items-center gap-4"><InitialsAvatar name={user?.name || user?.email || '我'} src={user?.avatarUrl} size="lg" isInternal /><div className="min-w-0"><p className="font-medium">{user?.name || '未设置姓名'}</p><p className="mt-1 truncate text-sm text-muted-foreground">{maskPhoneDisplay(user?.phone) || user?.email}</p></div></div>
      <Button asChild className="mt-5" variant="outline"><Link href="/profile"><UserRound className="h-4 w-4" />编辑账号姓名与头像<ArrowRight className="h-4 w-4" /></Link></Button>
    </CardContent></Card>
    <Card><CardHeader><CardTitle className="text-base">团队个人资料</CardTitle><p className="text-sm text-muted-foreground">这些信息只属于当前团队，用于批注作者识别，不会覆盖账号全局姓名。</p></CardHeader><CardContent className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1.5"><span className="text-sm font-medium">团队昵称</span><input value={teamNickname} onChange={(event) => setTeamNickname(event.target.value)} maxLength={80} placeholder={user?.name || '例如：小白'} className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary" /></label>
        <label className="space-y-1.5"><span className="text-sm font-medium">团队职业</span><input value={teamProfession} onChange={(event) => setTeamProfession(event.target.value)} maxLength={80} placeholder="例如：剪辑师、制片人" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary" /></label>
        <label className="space-y-1.5"><span className="text-sm font-medium">部门</span><input value={department} onChange={(event) => setDepartment(event.target.value)} maxLength={80} placeholder="例如：后期部" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary" /></label>
      </div>
      <label className="block space-y-1.5"><span className="text-sm font-medium">个人简介</span><textarea value={bio} onChange={(event) => setBio(event.target.value)} maxLength={240} rows={4} placeholder="介绍你的职责或擅长领域，方便团队协作" className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-primary" /><span className="block text-right text-xs text-muted-foreground">{bio.length}/240</span></label>
      <ActionFeedback feedback={personalFeedback.feedback} onDismiss={personalFeedback.clear} />
      <Button onClick={() => void save()} disabled={!member || saving}>{saving ? '保存中...' : '保存团队资料'}</Button>
    </CardContent></Card>
  </div>
}

export default function TeamPage() {
  useStudioTitle('团队管理')
  const { user } = useAuth()
  const searchParams = useSearchParams()
  const tab = searchParams?.get('tab') || 'overview'
  const [teams, setTeams] = useState<TeamCenterItem[]>([])
  const [activeTeamId, setActiveTeamIdState] = useState<string | null>(getActiveTeamId())
  const [team, setTeam] = useState<TeamData | null>(null)
  const giftRevision = useBetaGiftBoundary(team?.entitlements)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const showSkeleton = useSmoothLoading(loading)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const response = await apiFetch('/api/team-center', { cache: 'no-store' })
        if (!response.ok) throw new Error('无法加载团队')
        const data = await response.json()
        if (cancelled) return
        const nextTeams = data.teams || []
        setTeams(nextTeams)
        const nextId = nextTeams.some((item: TeamCenterItem) => item.team.id === activeTeamId) ? activeTeamId : data.activeTeamId || nextTeams[0]?.team.id || null
        setActiveTeamIdState(nextId)
        if (nextId) {
          setActiveTeamId(nextId)
          const teamResponse = await apiFetch(`/api/teams/${nextId}`, { cache: 'no-store' })
          if (teamResponse.ok && !cancelled) {
            const teamData = await teamResponse.json()
            if (!cancelled) setTeam(teamData.team)
          }
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '无法加载团队')
      } finally { if (!cancelled) setLoading(false) }
    })()
    return () => { cancelled = true }
  }, [activeTeamId, giftRevision])

  const reloadTeam = useCallback(() => {
    if (!activeTeamId) return
    apiFetch(`/api/teams/${activeTeamId}`, { cache: 'no-store' }).then(async (response) => {
      if (!response.ok) throw new Error('无法加载团队信息')
      const data = await response.json()
      setTeam(data.team)
    }).catch((reason) => setError(reason instanceof Error ? reason.message : '无法加载团队信息'))
  }, [activeTeamId])

  const activeRole = useMemo(() => teams.find((item) => item.team.id === activeTeamId)?.role || user?.teamRole || null, [activeTeamId, teams, user?.teamRole])

  const createTeam = async () => {
    const name = await appPrompt({ title: '新建团队', message: '创建后可以邀请成员共同管理项目。', inputLabel: '团队名称', placeholder: '例如：小小白团队', required: true, maxLength: 80, confirmLabel: '创建' })
    if (!name?.trim()) return
    try {
      const data = await apiPost<{ team: { id: string } }>('/api/teams', { name: name.trim() })
      setActiveTeamId(data.team.id)
      setActiveTeamIdState(data.team.id)
      window.location.reload()
    } catch (reason) { setError(reason instanceof Error ? reason.message : '创建团队失败') }
  }

  if (showSkeleton) return <StudioPageSkeleton label="正在加载团队管理..." variant={tab === 'overview' ? 'overview' : 'form'} />

  return <div className="space-y-6">
    <div className="flex items-center justify-between gap-3">{tab === 'overview' ? <div><h1 className="text-2xl font-semibold tracking-normal">团队概览</h1></div> : <span aria-hidden="true" />}<Button variant="outline" className="[@media(any-pointer:coarse)]:min-h-[50px]" onClick={createTeam}><Plus className="h-4 w-4" />新建团队</Button></div>
    {error && <div role="alert" className="rounded-md border border-destructive/30 bg-destructive-visible p-3 text-sm text-destructive">{error}</div>}
    {team && team.status !== 'ACTIVE' && <div role="status" className="rounded-md border border-warning/30 bg-warning-visible p-3 text-sm text-foreground">该团队当前已停用，项目和团队接口暂不可用。请联系平台运营启用团队。</div>}
    {!team ? <Card><CardContent className="py-16 text-center"><Building2 className="mx-auto h-10 w-10 text-muted-foreground" /><p className="mt-3 text-sm text-muted-foreground">还没有团队，先创建一个团队开始管理。</p><Button className="mt-4" onClick={createTeam}><Plus className="h-4 w-4" />创建团队</Button></CardContent></Card> : tab === 'plan' ? <TeamPlanPanel key={team.id} teamId={team.id} teamName={team.name} teamStatus={team.status} entitlements={team.entitlements} /> : tab === 'team' ? <TeamInfoPanel team={team} role={activeRole} onSaved={reloadTeam} /> : tab === 'personal' ? <PersonalInfoPanel team={team} onSaved={reloadTeam} /> : team.status !== 'ACTIVE' ? <Card><CardContent className="py-16 text-center"><Building2 className="mx-auto h-10 w-10 text-muted-foreground" /><p className="mt-3 text-sm font-medium">团队已停用</p><p className="mt-1 text-sm text-muted-foreground">团队数据仍然保留，启用后即可继续使用项目和视频。</p><Button className="mt-4" variant="outline" onClick={() => { window.history.replaceState(null, '', '/studio/team?tab=team'); window.dispatchEvent(new PopStateEvent('popstate')) }}>查看团队信息</Button></CardContent></Card> : <TeamOverview teamId={team.id} showHeading={false} />}
    {team && team.status === 'ACTIVE' && (activeRole === 'OWNER' || activeRole === 'ADMIN') && <TeamPushSetup />}
    {team && activeRole && team.status === 'ACTIVE' && <TeamDangerZone team={team} role={activeRole} />}
  </div>
}
