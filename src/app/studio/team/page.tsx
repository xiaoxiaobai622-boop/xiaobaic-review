'use client'

import { useStudioTitle } from '@/lib/use-studio-title'
import { type TeamGiftInfo, giftedPlanLabel } from '@/lib/beta-gift'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Building2, ChevronDown, Pencil, Plus, UserRound } from 'lucide-react'
import { useSearchParams } from 'next/navigation'
import { appPrompt } from '@/components/AppDialogProvider'
import { usePresence } from '@/hooks/usePresence'
import styles from '@/components/TeamAdmin.module.css'
import TeamAvatarField from '@/components/TeamAvatarField'
import TeamOverview from '@/components/TeamOverview'
import TeamPlanPanel from '@/components/TeamPlanPanel'
import TeamDangerZone from '@/components/TeamDangerZone'
import { TeamPushSetup } from '@/components/TeamPushSetup'
import { useAuth } from '@/components/AuthProvider'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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
  team: {
    id: string
    name: string
    slug: string
    avatarUrl: string | null
    status: string
    _count?: { members: number; projects: number }
  }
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
  const seats = unlimited(quota.maxMembers) ? '席位不限' : quota.maxMembers + ' 个席位'
  const storage = unlimited(quota.maxStorageGB) ? '存储不限' : quota.maxStorageGB + ' GB 存储'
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

function TeamInfoPanel({ team, role, onSaved, onAvatarChange }: { team: TeamData; role: TeamRole | null; onSaved?: () => void; onAvatarChange: (url: string | null) => void }) {
  const [name, setName] = useState(team.name)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [copiedId, setCopiedId] = useState(false)
  const nameFeedback = useActionFeedback()
  const [open, setOpen] = useState(false)
  const danger = usePresence(open, 170)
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
    } finally {
      setSaving(false)
    }
  }

  const copyTeamId = async () => {
    try {
      await navigator.clipboard.writeText(team.id)
    } catch {
      nameFeedback.show('error', '无法复制，请手动选择团队 ID。')
      return
    }
    setCopiedId(true)
    window.setTimeout(() => setCopiedId(false), 1600)
  }

  return (
    <>
      <section aria-label="基本资料">
        <TeamAvatarField team={team} editable={role === 'OWNER' && team.status === 'ACTIVE'} onChange={onAvatarChange} />
        <div className={styles.fieldRow}>
          <span>团队名称</span>
          {editing ? (
            <form
              className="flex min-w-0 flex-wrap gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
            >
              <input
                autoFocus
                aria-label="团队名称"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={80}
                className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary max-sm:min-w-full"
              />
              <Button type="submit" disabled={saving || !name.trim()}>
                保存
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setName(team.name)
                  setEditing(false)
                }}
              >
                取消
              </Button>
            </form>
          ) : (
            <div className={styles.row}>
              <span className="break-all font-medium">{team.name}</span>
              {role === 'OWNER' && (
                <Button
                  type="button"
                  variant="ghost"
                  className="shrink-0"
                  onClick={() => setEditing(true)}
                  aria-label="修改团队名称"
                >
                  <Pencil className="size-4" />
                  修改
                </Button>
              )}
            </div>
          )}
        </div>
        <div className={styles.fieldRow}>
          <span>团队 ID</span>
          <div>
            <div className={styles.row}>
              <span className="select-all break-all tabular-nums">{team.id}</span>
              <Button type="button" variant="ghost" onClick={() => void copyTeamId()}>
                {copiedId ? '已复制' : '复制'}
              </Button>
            </div>
            <p className={styles.caption}>用于查询团队。给客户审阅时，请发送项目分享链接。</p>
          </div>
        </div>
        <ActionFeedback feedback={nameFeedback.feedback} onDismiss={nameFeedback.clear} />
        <div className={styles.fieldRow}>
          <span>团队规模</span>
          <p>
            {team._count?.members ?? 0} 名成员 · {team._count?.projects ?? 0} 个项目
          </p>
        </div>
        <div className={styles.fieldRow}>
          <span>创建时间</span>
          <p>
            {new Date(team.createdAt).toLocaleDateString('zh-CN')} · 团队{formatTeamExpiry(team)}
          </p>
        </div>
        <div className={styles.fieldRow}>
          <span>当前套餐</span>
          <div>
            <div className={styles.row}>
              <span className="font-medium">{describeSubscriptionPlan(team)}</span>
              <Link className={styles.subLink} href="/studio/team?tab=plan">
                套餐与权益
                <ArrowRight size={15} />
              </Link>
            </div>
            <p className={styles.caption}>{describeTeamQuota(team)}</p>
          </div>
        </div>
      </section>
      {team.status === 'ACTIVE' && (role === 'OWNER' || role === 'ADMIN') && (
        <div className={styles.push}>
          <TeamPushSetup />
        </div>
      )}
      {team.status === 'ACTIVE' && role && (
        <section className="border-t border-border">
          <button
            className={styles.disclosure}
            type="button"
            aria-expanded={open}
            aria-controls="team-danger"
            onClick={() => setOpen(!open)}
          >
            {role === 'OWNER' ? '退出与解散团队' : '退出团队'}
            <ChevronDown aria-hidden="true" size={17} />
          </button>
          <div
            id="team-danger"
            className={styles.reveal}
            data-state={danger.state}
            aria-hidden={!open}
            inert={!open}
          >
            <div>{danger.mounted && <TeamDangerZone team={team} role={role} />}</div>
          </div>
        </section>
      )}
    </>
  )
}

function PersonalInfoPanel({ team, onSaved }: { team: TeamData; onSaved?: () => void }) {
  const { user } = useAuth()
  const member = team.members?.find((item) => item.user.id === user?.id)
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
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className={styles.account}>
        <InitialsAvatar name={user?.name || user?.email || '我'} src={user?.avatarUrl} size="lg" isInternal />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{user?.name || '未设置姓名'}</p>
          <p className="mt-1 truncate text-sm text-muted-foreground">
            {maskPhoneDisplay(user?.phone) || user?.email}
          </p>
        </div>
        <Button asChild variant="outline">
          <Link href="/profile">
            <UserRound className="size-4" />
            编辑账号资料
            <ArrowRight className="size-4" />
          </Link>
        </Button>
      </div>
      <form
        className="space-y-5 border-t border-border pt-6"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div>
          <h2 className="text-lg font-semibold">团队内的个人资料</h2>
          <p className={styles.caption}>仅用于「{team.name}」的批注和成员识别，账号姓名不变。</p>
        </div>
        <div className={styles.fields}>
          <label>
            团队昵称
            <input
              value={teamNickname}
              onChange={(event) => setTeamNickname(event.target.value)}
              maxLength={80}
              placeholder={user?.name || '输入昵称'}
            />
          </label>
          <label>
            团队职业
            <input
              value={teamProfession}
              onChange={(event) => setTeamProfession(event.target.value)}
              maxLength={80}
              placeholder="例如剪辑师"
            />
          </label>
          <label>
            部门
            <input
              value={department}
              onChange={(event) => setDepartment(event.target.value)}
              maxLength={80}
              placeholder="例如后期部"
            />
          </label>
          <label className="col-span-full">
            个人简介
            <textarea
              value={bio}
              onChange={(event) => setBio(event.target.value)}
              maxLength={240}
              rows={4}
              placeholder="介绍你的职责或擅长领域"
            />
          </label>
        </div>
        <ActionFeedback feedback={personalFeedback.feedback} onDismiss={personalFeedback.clear} />
        <Button type="submit" disabled={!member || saving}>
          {saving ? '保存中...' : '保存团队资料'}
        </Button>
      </form>
    </>
  )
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
        const nextId = nextTeams.some((item: TeamCenterItem) => item.team.id === activeTeamId)
          ? activeTeamId
          : data.activeTeamId || nextTeams[0]?.team.id || null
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
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [activeTeamId, giftRevision])

  const reloadTeam = useCallback(() => {
    if (!activeTeamId) return
    apiFetch(`/api/teams/${activeTeamId}`, { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('无法加载团队信息')
        const data = await response.json()
        setTeam(data.team)
      })
      .catch((reason) => setError(reason instanceof Error ? reason.message : '无法加载团队信息'))
  }, [activeTeamId])

  const activeRole = useMemo(
    () => teams.find((item) => item.team.id === activeTeamId)?.role || user?.teamRole || null,
    [activeTeamId, teams, user?.teamRole],
  )

  const createTeam = async () => {
    const name = await appPrompt({
      title: '新建团队',
      message: '创建后可以邀请成员共同管理项目。',
      inputLabel: '团队名称',
      placeholder: '例如：小小白团队',
      required: true,
      maxLength: 80,
      confirmLabel: '创建',
    })
    if (!name?.trim()) return
    try {
      const data = await apiPost<{ team: { id: string } }>('/api/teams', { name: name.trim() })
      setActiveTeamId(data.team.id)
      setActiveTeamIdState(data.team.id)
      window.location.reload()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '创建团队失败')
    }
  }

  if (showSkeleton)
    return <StudioPageSkeleton label="正在加载团队管理..." variant={tab === 'overview' ? 'overview' : 'form'} />

  const createAction = (
    <Button variant="outline" className="[@media(any-pointer:coarse)]:min-h-[50px]" onClick={createTeam}>
      <Plus aria-hidden="true" className="h-4 w-4" />
      新建团队
    </Button>
  )

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive-visible p-3 text-sm text-destructive"
        >
          {error}
        </div>
      )}
      {team && team.status !== 'ACTIVE' && (
        <div
          role="status"
          className="rounded-md border border-warning/30 bg-warning-visible p-3 text-sm text-foreground"
        >
          该团队当前已停用，项目和团队接口暂不可用。请联系平台运营启用团队。
        </div>
      )}
      {!team ? (
        <Card>
          <CardContent className="py-16 text-center">
            <Building2 className="mx-auto h-10 w-10 text-muted-foreground" />
            <p className="mt-3 text-sm text-muted-foreground">还没有团队，先创建一个团队开始管理。</p>
            <Button className="mt-4" onClick={createTeam}>
              <Plus className="h-4 w-4" />
              创建团队
            </Button>
          </CardContent>
        </Card>
      ) : tab === 'plan' ? (
        <TeamPlanPanel
          key={team.id}
          teamId={team.id}
          teamName={team.name}
          entitlements={team.entitlements}
        />
      ) : tab === 'team' || tab === 'personal' ? (
        <div className={styles.settings}>
          <header className={styles.row}>
            <h1 className="text-2xl font-semibold">{tab === 'team' ? '团队设置' : '个人资料'}</h1>
            {createAction}
          </header>
          {tab === 'team' ? (
            <TeamInfoPanel
              key={team.id}
              team={team}
              role={activeRole}
              onSaved={reloadTeam}
              onAvatarChange={avatarUrl => setTeam(current => current?.id === team.id ? { ...current, avatarUrl } : current)}
            />
          ) : (
            <PersonalInfoPanel key={team.id} team={team} onSaved={reloadTeam} />
          )}
        </div>
      ) : team.status !== 'ACTIVE' ? (
        <div className="flex justify-end">{createAction}</div>
      ) : (
        <TeamOverview key={team.id} teamId={team.id} createAction={createAction} />
      )}
    </div>
  )
}
