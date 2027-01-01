'use client'

import { type TeamGiftInfo, giftedPlanLabel } from '@/lib/beta-gift'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import { useEffect, useRef, useState } from 'react'
import { TEAM_AVATAR_CHANGED, type TeamAvatarChange } from '@/lib/team-avatar'
import { InitialsAvatar } from '@/components/InitialsAvatar'
import { Building2, Check, ChevronDown, ExternalLink, LogIn, Plus, Users, UserCog } from 'lucide-react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { apiFetch, apiPost } from '@/lib/api-client'
import { getActiveTeamId, setActiveTeamId } from '@/lib/team-store'
import { useAuth } from '@/components/AuthProvider'
import motion from '@/components/ui/surface-motion.module.css'
import { usePresence } from '@/hooks/usePresence'
import { cn } from '@/lib/utils'

type TeamItem = {
  role: 'OWNER' | 'ADMIN' | 'MEMBER'
  memberSince: string
  team: {
    id: string
    name: string
    slug: string
    avatarUrl: string | null
    status?: string
    subscriptionPlan?: string
    subscriptionExpiresAt?: string | null
    entitlements?: TeamGiftInfo & {
      displayPlan: 'FREE' | 'ENTERPRISE' | 'CREATOR'
      entitlementTier: 'ENTERPRISE' | 'LEGACY_PRESERVED' | 'FREE' | 'CREATOR'
      isEnterprise: boolean
      hasLegacyEntitlement: boolean
    }
    createdBy?: { id: string; name: string | null; email: string }
    _count?: { members: number; projects: number }
  }
}

type InviteItem = {
  id: string
  teamId: string
  role: 'OWNER' | 'ADMIN' | 'MEMBER'
  token: string
  team: { id: string; name: string; slug: string; avatarUrl: string | null }
  expiresAt: string
}

const ROLE_LABELS: Record<'OWNER' | 'ADMIN' | 'MEMBER', string> = {
  OWNER: '创建人',
  ADMIN: '管理员',
  MEMBER: '成员',
}

function formatTeamExpiry(team: TeamItem['team']) {
  if (team.status === 'DISABLED') return '已停用'
  const gift = giftedPlanLabel(team.entitlements)
  if (gift) return gift
  if (team.entitlements?.isEnterprise) return '企业版'
  if (team.entitlements?.betaGift?.status === 'SCHEDULED') return '免费版 · 内测赠送待生效'
  if (team.entitlements?.hasLegacyEntitlement) return team.entitlements.betaGift ? '免费版 · 有独立授权' : '免费版 · 原内测权益保留'
  return '免费版'
}

export default function TeamSwitcher({ compact = false }: { compact?: boolean } = {}) {
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const menuPresence = usePresence(open, 135)
  const [teams, setTeams] = useState<TeamItem[]>([])
  const [invitations, setInvitations] = useState<InviteItem[]>([])
  const [createOpen, setCreateOpen] = useState(false)
  const [teamName, setTeamName] = useState('')
  const [error, setError] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)

  const giftRevision = useBetaGiftBoundary(...teams.map(item => item.team.entitlements))
  useEffect(() => {
    function syncAvatar(event: Event) {
      const { teamId, avatarUrl } = (event as CustomEvent<TeamAvatarChange>).detail
      setTeams(previous => previous.map(item => item.team.id === teamId
        ? { ...item, team: { ...item.team, avatarUrl } }
        : item))
    }
    window.addEventListener(TEAM_AVATAR_CHANGED, syncAvatar)
    return () => window.removeEventListener(TEAM_AVATAR_CHANGED, syncAvatar)
  }, [])

  const activeTeamId = getActiveTeamId() || teams[0]?.team.id || null
  const activeTeam = teams.find((item) => item.team.id === activeTeamId) || teams[0]

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !open) return
      event.stopPropagation()
      setOpen(false)
    }
    if (open) {
      document.addEventListener('mousedown', handleClickOutside)
      document.addEventListener('keydown', handleKeyDown, true)
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const response = await apiFetch('/api/team-center', { cache: 'no-store' })
        if (!response.ok || cancelled) return
        const data = await response.json()
        if (cancelled) return
        setTeams(data.teams || [])
        setInvitations(data.invitations || [])
      } catch {
        // The header should still work even if the team center cannot load.
      }
    })()

    return () => {
      cancelled = true
    }
  }, [open, user?.id, giftRevision])

  const selectTeam = async (teamId: string) => {
    setActiveTeamId(teamId)
    setOpen(false)
    try {
      await apiPost('/api/teams/switch', { teamId })
    } catch {
      // Local state is authoritative; the reload below will refresh auth.
    }
    window.location.reload()
  }

  const createTeam = async () => {
    const name = teamName.trim()
    if (!name) {
      setError('请输入团队名称')
      return
    }

    setError('')
    try {
      const created = await apiPost<{ team: { id: string } }>('/api/teams', { name })
      setActiveTeamId(created.team.id)
      setCreateOpen(false)
      setOpen(false)
      window.location.reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建团队失败')
    }
  }

  if (!user) return null

  const roleLabel = activeTeam ? ROLE_LABELS[activeTeam.role] : ''

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={compact
          // 窄栏只有图标，键盘落点必须看得见，且 offset 要跟栏的 bg-card 同色。
          ? 'relative flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground shadow-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-card'
          : 'flex min-h-11 w-48 shrink-0 items-center gap-2 rounded-lg border border-border bg-background px-2.5 text-xs sm:px-3 sm:text-sm font-medium text-foreground shadow-sm transition-colors hover:bg-accent sm:w-56'}
        aria-label="团队中心"
        title={compact ? (activeTeam?.team.name || '团队中心') : undefined}
      >
        {activeTeam?.team.avatarUrl ? (
          <InitialsAvatar name={activeTeam.team.name} src={activeTeam.team.avatarUrl} className="size-6 shrink-0 rounded-md" isInternal />
        ) : (
          <Building2 className={compact ? 'h-[20px] w-[20px] shrink-0 text-foreground' : 'h-4 w-4 shrink-0 text-primary'} />
        )}
        {!compact && (
          <span className="min-w-0 flex-1 truncate text-left">
            {activeTeam?.team.name || (teams.length === 0 ? '创建 / 加入团队' : '团队中心')}
          </span>
        )}
        {invitations.length > 0 && (
          <span className={compact
            ? 'absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground'
            : 'flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground'}>
            {invitations.length}
          </span>
        )}
        {!compact && <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
      </button>

      {menuPresence.mounted && (
        <div
          data-state={menuPresence.state}
          data-side={compact ? 'right' : 'bottom'}
          aria-hidden={!open || undefined}
          inert={!open || undefined}
          className={cn(
            motion.surface,
            motion.anchored,
            compact
              ? 'absolute left-full top-0 z-50 ml-2 w-72 origin-top-left overflow-hidden rounded-lg border border-border bg-card shadow-elevation-lg'
              : 'absolute left-0 top-full z-50 mt-1 w-72 origin-top-left overflow-hidden rounded-lg border border-border bg-card shadow-elevation-lg',
          )}
        >
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
            <Building2 className="h-4 w-4 text-primary" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{activeTeam?.team.name || '团队中心'}</p>
              {roleLabel && <p className="text-xs text-muted-foreground">{roleLabel}</p>}
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto p-1">
            {invitations.length > 0 && (
              <div className="mb-1 rounded-md border border-primary/20 bg-primary-visible/40 p-2">
                <p className="px-1 pb-1 text-xs font-medium text-primary">待处理邀请</p>
                <div className="space-y-1">
                  {invitations.map((invite) => (
                    <Link
                      key={invite.id}
                      href={`/studio/team/invite/${encodeURIComponent(invite.token)}`}
                      onClick={() => setOpen(false)}
                      className="flex items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent"
                    >
                      <InitialsAvatar name={invite.team.name} src={invite.team.avatarUrl} size="sm" className="shrink-0 rounded-md" isInternal />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{invite.team.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {ROLE_LABELS[invite.role]} · 点击查看并加入
                        </span>
                      </span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    </Link>
                  ))}
                </div>
              </div>
            )}
            {teams.length > 0 ? (
              teams.map((item) => (
                <button
                  key={item.team.id}
                  type="button"
                  onClick={() => selectTeam(item.team.id)}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors ${
                    item.team.id === activeTeamId
                      ? 'bg-primary-visible text-foreground'
                      : 'hover:bg-accent'
                  }`}
                >
                  <InitialsAvatar name={item.team.name} src={item.team.avatarUrl} size="md" className="shrink-0 rounded-md" isInternal />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{item.team.name}</span>
                    <span className="block break-words text-xs text-muted-foreground">
                      {ROLE_LABELS[item.role]}
                      {item.team._count ? ` · ${item.team._count.members} 人` : ''}
                      {` · ${formatTeamExpiry(item.team)}`}
                    </span>
                  </span>
                  {item.team.id === activeTeamId && <Check className="h-4 w-4 text-primary" />}
                </button>
              ))
            ) : (
              <p className="px-3 py-4 text-center text-sm text-muted-foreground">
                你还没有加入任何团队。
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1 border-t border-border p-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                setCreateOpen(true)
              }}
              className="flex items-center gap-2 rounded-md px-2 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Plus className="h-4 w-4" />
              创建团队
            </button>
            <Link
              href="/studio/team/join"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 rounded-md px-2 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <LogIn className="h-4 w-4" />
              申请加入
            </Link>
            <Link
              href="/studio/team"
              onClick={() => setOpen(false)}
              className="col-span-2 flex items-center gap-2 rounded-md px-2 py-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <UserCog className="h-4 w-4" />
              团队管理
            </Link>
          </div>
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Users className="h-5 w-5 text-primary" />
              创建团队
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <label className="text-sm text-muted-foreground" htmlFor="team-switcher-name">
              团队名称
            </label>
            <input
              id="team-switcher-name"
              value={teamName}
              onChange={(event) => setTeamName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) void createTeam()
              }}
              placeholder="例如：小白工作室"
              className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-primary"
            />
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="button" className="w-full" onClick={createTeam}>
              创建并进入
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
