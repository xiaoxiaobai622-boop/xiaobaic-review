'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronRight, Film, Folder, Trash2, X } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { useAuth } from './AuthProvider'
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogDescription } from './ui/dialog'
import { Button } from './ui/button'
import { SharedHover } from './ui/SharedHover'
import { useRetainedValue } from '@/hooks/usePresence'
import { apiFetch } from '@/lib/api-client'
import { getActiveTeamId } from '@/lib/team-store'
import { formatStorage, planName } from '@/lib/storage-display'
import type { claimStorageNotice } from '@/lib/team-storage-notice'

type Notice = Awaited<ReturnType<typeof claimStorageNotice>>
const guide = '/studio/team/storage/guide'
const steps = [
  { id: 'versions', text: '清理视频历史版本', icon: Film },
  { id: 'projects', text: '删除不再需要的项目', icon: Folder },
  { id: 'recycle', text: '清理项目内的素材回收站', icon: Trash2 },
]

function idle() {
  if (document.visibilityState !== 'visible' || document.fullscreenElement) return false
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"], input:focus, textarea:focus, [contenteditable]:focus, [role="textbox"]:focus')) return false
  return !Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio')).some(media => !media.paused && !media.ended)
}

export default function TeamStorageNotice() {
  const { user } = useAuth()
  const path = usePathname()
  const [notice, setNotice] = useState<Notice>(null)
  const retained = useRetainedValue(notice, 150)
  const data = retained.value
  const userId = user?.id
  useEffect(() => {
    if (!userId || !path || !/^\/studio\/(projects|team)(?:\/|$)/.test(path) ||
        path.includes('/share') || path.includes('/storage/guide')) return
    let running = false
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    let pending: Notice = null
    let frame = 0
    let shown = false
    let retryPending = true
    const schedule = (delay: number) => {
      clearTimeout(timer)
      timer = setTimeout(check, delay)
    }
    const send = async (teamId: string, action: string, leaseId?: string) => {
      const response = await apiFetch('/api/team-storage-notice', {
        method: 'POST', cache: 'no-store', keepalive: action === 'ack' || action === 'release',
        headers: { 'Content-Type': 'application/json', 'X-Team-Id': teamId },
        body: JSON.stringify({ action, leaseId }),
      })
      if (!response.ok) throw new Error('Storage notice unavailable')
      return response.json() as Promise<{ notice: Notice; retryMs: number }>
    }
    const release = () => {
      if (pending && !shown) void send(pending.teamId, 'release', pending.leaseId).catch(() => {})
      pending = null
      cancelAnimationFrame(frame)
    }
    const check = async () => {
      const teamId = getActiveTeamId()
      if (!teamId || running || !idle()) return schedule(1500)
      running = true
      let delay = 60000
      try {
        const { notice: claim, retryMs } = await send(teamId, 'claim')
        if (!claim) {
          if (!shown && retryPending) delay = retryMs
          retryPending = false
          return
        }
        pending = claim
        retryPending = true
        shown = false
        if (stopped || getActiveTeamId() !== teamId || !idle()) return release()
        const started = performance.now()
        const { notice: verified } = await send(teamId, 'verify', claim.leaseId)
        if (!verified || stopped || getActiveTeamId() !== teamId || !idle() ||
            performance.now() - started >= retryMs) return release()
        setNotice(verified)
        // Wait for the dialog to paint before consuming the durable receipt.
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            if (!pending || stopped || document.visibilityState !== 'visible' ||
                getActiveTeamId() !== teamId || !document.querySelector('[data-storage-notice][data-state="open"]')) {
              release()
              setNotice(null)
              return
            }
            shown = true
            pending = null
            void send(teamId, 'ack', verified.leaseId).catch(() => {})
          })
        })
      } catch {
        release()
        delay = 6000
      } finally {
        running = false
        if (!stopped) schedule(delay)
      }
    }
    const refresh = () => schedule(1100)
    const change = () => { release(); setNotice(null); refresh() }
    refresh()
    window.addEventListener('team-storage-changed', refresh)
    window.addEventListener('active-team-changed', change)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      stopped = true
      release()
      clearTimeout(timer)
      window.removeEventListener('team-storage-changed', refresh)
      window.removeEventListener('active-team-changed', change)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [userId, path])
  const close = () => setNotice(null)
  return (
    <Dialog open={!!notice} onOpenChange={open => { if (!open) close() }}>
      <DialogContent hideClose data-storage-notice="" className="!rounded-[28px] sm:!p-6">
        {data && <>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <DialogTitle className="!text-xl !font-medium sm:!text-2xl">团队存储空间已满</DialogTitle>
              <p className="mt-2 break-words text-sm text-muted-foreground">{data.name} · {planName(data.plan)}</p>
            </div>
            <DialogClose aria-label="关闭" className="grid size-[48px] shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              <X size={20} aria-hidden="true" />
            </DialogClose>
          </div>
          <div className="space-y-2 rounded-2xl bg-muted/50 p-4 text-sm tabular-nums">
            <div className="flex flex-wrap justify-between gap-2">
              <strong>已使用 {formatStorage(data.used)} / {formatStorage(data.limit)}</strong>
              <span>{(Number(data.used) / Number(data.limit) * 100).toFixed(1).replace(/\.0$/, '')}%</span>
            </div>
            <div className="h-2 rounded-full bg-primary" role="progressbar" aria-label="已用存储空间" aria-valuenow={100} />
            <div className="flex flex-wrap justify-between gap-2 text-muted-foreground">
              <span>回收站占用 {formatStorage(data.recycle)}</span>
              {BigInt(data.reserved) > 0 && <span>含上传预留 {formatStorage(data.reserved)}</span>}
              {BigInt(data.used) > BigInt(data.limit) && <span>超出 {formatStorage(BigInt(data.used) - BigInt(data.limit))}</span>}
            </div>
          </div>
          <DialogDescription className="!text-sm leading-6">
            暂时无法上传新文件。已有素材仍可查看和审阅。{!data.canManage && '请联系团队管理员清理空间。'}
          </DialogDescription>
          {data.canManage && <SharedHover className="space-y-1">
            {steps.map(({ id, text, icon: Icon }) => (
              <Link key={id} href={guide + '#' + id} onClick={close} data-hover-item="" className="flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm focus-visible:outline focus-visible:outline-ring">
                <Icon size={19} aria-hidden="true" />{text}<ChevronRight className="ml-auto" size={16} aria-hidden="true" />
              </Link>
            ))}
          </SharedHover>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button asChild variant="ghost" className="h-12 rounded-full"><Link onClick={close} href={guide}>查看清理教程</Link></Button>
            <Button asChild className="h-12 rounded-full"><Link onClick={close} href="/studio/team/storage">去管理空间</Link></Button>
          </div>
        </>}
      </DialogContent>
    </Dialog>
  )
}
