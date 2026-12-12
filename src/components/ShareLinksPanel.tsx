'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, FolderUp, History, Link2, Loader2, QrCode, ShieldOff, ShieldCheck, LockKeyhole, Settings2, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SharedHover } from '@/components/ui/SharedHover'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Switch } from '@/components/ui/switch'
import { appAlert, appConfirm } from '@/components/AppDialogProvider'
import { useTranslations } from 'next-intl'
import CreateShareDialog, { type ShareTarget } from '@/components/CreateShareDialog'
import { useRetainedValue } from '@/hooks/usePresence'
import { apiFetch } from '@/lib/api-client'
import QRCode from 'qrcode'
import { copyTextToClipboard } from '@/lib/clipboard'

type ShareLink = {
  id: string; url: string; name: string; type: string; scopeType: string; scopeId: string | null
  permissions: string[]; authMode: string; expiresAt: string | null; maxViews: number | null
  viewCount: number; status: string; createdAt: string
}

/** What the shared cells actually read. */
type LinkExpiryFields = Pick<ShareLink, 'expiresAt' | 'status'>
type LinkIdentityFields = Pick<ShareLink, 'id' | 'name'>

type AccessRecord = { id: string; createdAt: string; accessMethod: string; email: string | null; ipAddress: string | null }

/** Same three words the access dialog uses, so one visit means one thing. */
const ACCESS_METHOD_LABEL: Record<string, string> = {
  NONE: '免密访问',
  PASSWORD: '访问口令',
  OTP: '邮箱验证码',
  GUEST: '访客身份',
}

/**
 * `status` already reads 已过期 once the deadline passes (the list endpoint
 * derives it), so this column only ever answers "到什么时候" for a link that is
 * still open — repeating the verdict here would be two labels for one fact.
 */
function ExpiryCell({ link, nowMs }: { link: LinkExpiryFields, nowMs: number }) {
  if (!link.expiresAt) return <span className="text-xs text-muted-foreground">长期有效</span>
  const expiresAt = new Date(link.expiresAt)
  const daysLeft = Math.ceil((expiresAt.getTime() - nowMs) / 86_400_000)
  return <div>
    <div className="text-xs tabular-nums">{expiresAt.toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>
    {link.status === 'ACTIVE' && nowMs > 0 && <div className="text-xs text-muted-foreground">剩 {daysLeft} 天</div>}
  </div>
}

function AccessRecordsDialog({ projectId, link, open, onOpenChange }: { projectId: string, link: LinkIdentityFields | null, open: boolean, onOpenChange: (open: boolean) => void }) {
  const [records, setRecords] = useState<AccessRecord[] | null>(null)
  const [total, setTotal] = useState(0)
  const [trackingEnabled, setTrackingEnabled] = useState(true)
  const [failed, setFailed] = useState(false)
  const load = useCallback(async () => {
    if (!link) return
    setRecords(null)
    setFailed(false)
    try {
      const response = await apiFetch(`/api/projects/${projectId}/share-links/${link.id}/accesses`, { cache: 'no-store' })
      if (!response.ok) throw new Error('failed')
      const data = await response.json()
      setRecords(Array.isArray(data.accesses) ? data.accesses : [])
      setTotal(typeof data.total === 'number' ? data.total : 0)
      setTrackingEnabled(data.trackingEnabled !== false)
    } catch {
      setFailed(true)
    }
  }, [projectId, link])
  useEffect(() => {
    if (open) void load()
  }, [open, load])

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="w-[calc(100%-2rem)] max-w-[560px] !rounded-lg">
      <DialogHeader>
        <DialogTitle>访问记录{link ? ` · ${link.name}` : ''}</DialogTitle>
        <DialogDescription>{!trackingEnabled ? '访问记录未开启，这条链接被打开时不会留下记录' : records && total > records.length ? `只统计通过这条链接打开的访问，共 ${total} 次，下面显示最新 ${records.length} 条` : '只统计通过这条链接打开的访问'}</DialogDescription>
      </DialogHeader>
      {failed && <div className="flex items-center gap-3 rounded-md border border-border bg-muted/30 px-3 py-2.5 text-sm"><span className="flex-1 text-foreground">读取失败</span><Button variant="outline" size="sm" className="h-8" onClick={() => void load()}>重试</Button></div>}
      {!failed && records === null && <div className="flex items-center justify-center py-10 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>}
      {!failed && records !== null && records.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">{trackingEnabled ? '还没有人打开过这条链接' : '没有可显示的访问'}</p>}
      {!failed && records !== null && records.length > 0 && <div className="max-h-[60vh] overflow-y-auto">
        <table className="w-full text-left text-sm"><thead className="bg-muted/30 text-xs text-muted-foreground"><tr><th className="px-2 py-2 font-medium">时间</th><th className="px-2 py-2 font-medium">方式</th><th className="px-2 py-2 font-medium">访客</th></tr></thead>
          <tbody className="divide-y divide-border">{records.map(record => <tr key={record.id}><td className="px-2 py-2.5 text-xs tabular-nums text-muted-foreground">{new Date(record.createdAt).toLocaleString()}</td><td className="px-2 py-2.5 text-xs">{ACCESS_METHOD_LABEL[record.accessMethod] || record.accessMethod}</td><td className="max-w-[220px] truncate px-2 py-2.5 text-xs" title={record.email || record.ipAddress || ''}>{record.email || record.ipAddress || '—'}</td></tr>)}</tbody>
        </table>
      </div>}
    </DialogContent>
  </Dialog>
}

function PermissionToggle({ checked, onChange, title, description, disabled = false }: { checked: boolean; onChange: (value: boolean) => void; title: string; description: string; disabled?: boolean }) {
  return <div className={`flex items-center justify-between gap-4 py-3 ${disabled ? 'opacity-50' : ''}`}>
    <div className="min-w-0 flex-1">
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
    </div>
    <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={title} />
  </div>
}

function PermissionsDialog({ projectId, link, hideFeedback = false, open, onOpenChange, onSaved }: {
  projectId: string
  link: ShareLink | null
  hideFeedback?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: () => void
}) {
  const t = useTranslations('photoReview')
  const isPhoto = Boolean(link?.scopeType.startsWith('PHOTO'))
  const [name, setName] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [password, setPassword] = useState('')
  const [allowApprove, setAllowApprove] = useState(false)
  const [allowComment, setAllowComment] = useState(true)
  const [allowDownload, setAllowDownload] = useState(false)
  const [allowAttach, setAllowAttach] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!link) return
    setName(link.name)
    const expiry = link.expiresAt ? new Date(link.expiresAt) : null
    setExpiresAt(expiry ? new Date(expiry.getTime() - expiry.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '')
    setPassword('')
    setAllowApprove(link.permissions.includes('approve'))
    setAllowComment(hideFeedback ? false : link.permissions.includes('comment'))
    setAllowDownload(link.permissions.includes('download'))
    setAllowAttach(hideFeedback ? false : link.permissions.includes('attach'))
    setSaving(false)
    setError('')
  }, [link, hideFeedback])

  const save = async () => {
    if (!link) return
    setSaving(true)
    setError('')
    try {
      const permissions = [
        'view',
        ...(!hideFeedback && allowComment ? ['comment'] : []),
        ...(allowDownload ? ['download'] : []),
        ...(!hideFeedback && allowAttach ? ['attach'] : []),
        ...((isPhoto ? allowApprove : link.permissions.includes('approve')) ? ['approve'] : []),
      ]
      const response = await apiFetch(`/api/projects/${projectId}/share-links/${link.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          permissions,
          ...(isPhoto ? { name: name.trim(), expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null } : {}),
          ...(isPhoto && password.trim() ? { password: password.trim(), authMode: link.authMode === 'OTP' ? 'BOTH' : link.authMode === 'BOTH' ? 'BOTH' : 'PASSWORD' } : {}),
        }),
      })
      if (!response.ok) {
        const data = await response.json().catch(() => ({}))
        throw new Error(data.error || '保存失败')
      }
      onSaved()
      onOpenChange(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="w-[calc(100%-2rem)] max-w-[460px] !rounded-lg">
      <DialogHeader>
        <DialogTitle>更改链接权限</DialogTitle>
        <DialogDescription>{link?.name || ''} · 保存后已发出的访问令牌会失效，访客需要重新打开链接。</DialogDescription>
      </DialogHeader>
      {isPhoto && <div className="space-y-3">
        <label className="block text-xs font-medium">{t('name')}<input value={name} required maxLength={120} onChange={event => setName(event.target.value)} className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm" /></label>
        <label className="block text-xs font-medium">{t('expiresAt')}<input type="datetime-local" value={expiresAt} onChange={event => setExpiresAt(event.target.value)} className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm" /></label>
        <label className="block text-xs font-medium">{t('newPassword')}<input type="password" autoComplete="new-password" value={password} onChange={event => setPassword(event.target.value)} className="mt-1 w-full rounded-md border border-input bg-background p-2 text-sm" /></label>
        <PermissionToggle checked={allowApprove} onChange={setAllowApprove} title={t('allowApproval')} description={t('allowApprovalDescription')} />
      </div>}
      <div className="divide-y divide-border border-y border-border">
        <PermissionToggle checked={allowDownload} onChange={setAllowDownload} title="允许下载" description="接收方可以下载视频和素材" />
        <PermissionToggle
          checked={!hideFeedback && allowAttach}
          disabled={hideFeedback}
          onChange={(value) => { setAllowAttach(value); if (value) setAllowComment(true) }}
          title="允许添加附件"
          description={hideFeedback ? '当前项目已开启「隐藏反馈区」，如需允许批注请先在项目设置中关闭' : '审阅者可以在评论中上传图片、文档等附件'}
        />
        <PermissionToggle
          checked={!hideFeedback && allowComment}
          disabled={hideFeedback}
          onChange={(value) => { setAllowComment(value); if (!value) setAllowAttach(false) }}
          title="允许批注"
          description={hideFeedback ? '当前项目已开启「隐藏反馈区」，如需允许批注请先在项目设置中关闭' : '接收方可以添加时间点和画面批注'}
        />
      </div>
      {error && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <DialogFooter className="gap-2 sm:justify-end">
        <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>取消</Button>
        <Button disabled={saving} onClick={() => void save()}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}保存
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

export default function ShareLinksPanel({ project, onCountChange }: { project: any, onCountChange?: (count: number) => void }) {
  const photoText = useTranslations('photoReview')
  const [qr, setQr] = useState<{ data: string; name: string } | null>(null)
  const qrPresence = useRetainedValue(qr, 150)

  const [links, setLinks] = useState<ShareLink[]>([])
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const [accessLink, setAccessLink] = useState<LinkIdentityFields | null>(null)
  const [permissionsLink, setPermissionsLink] = useState<ShareLink | null>(null)
  const [collectTarget, setCollectTarget] = useState<ShareTarget | null>(null)
  const retainedAccessLink = useRetainedValue(accessLink, 150)
  const retainedPermissionsLink = useRetainedValue(permissionsLink, 150)
  const retainedCollectTarget = useRetainedValue(collectTarget, 150)
  const [nowMs, setNowMs] = useState(0)
  const folders = useMemo(() => Array.isArray(project.folders) ? project.folders : [], [project.folders])
  const videos = useMemo(() => Array.isArray(project.videos) ? project.videos : [], [project.videos])
  const load = useCallback(async () => {
    const response = await apiFetch(`/api/projects/${project.id}/share-links`, { cache: 'no-store' })
    if (!response.ok) return
    const data = await response.json()
    setLinks(data.shareLinks || [])
    // 剩余天数要有基准点，但基准点不能在 render 里取（服务器与水合各取一次就对不上）。
    setNowMs(Date.now())
  }, [project.id])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    onCountChange?.(links.length)
  }, [links, onCountChange])
  useEffect(() => {
    const refresh = () => void load()
    window.addEventListener('shareLinksChanged', refresh)
    return () => window.removeEventListener('shareLinksChanged', refresh)
  }, [load])

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
  }, [])

  const deleteLink = async (link: ShareLink) => {
    if (!await appConfirm('删除这条分享记录？视频和项目内容不会被删除。')) return
    const response = await apiFetch(`/api/projects/${project.id}/share-links/${link.id}`, { method: 'DELETE' })
    if (!response.ok) { appAlert('操作失败'); return }
    setLinks(current => current.filter(item => item.id !== link.id))
  }

  const showQR = async (link: ShareLink) => {
    try {
      const data = await QRCode.toDataURL(link.url, { width: 240, margin: 2 })
      setQr({ data, name: link.name })
    } catch { await appAlert(photoText('operationFailed')) }
  }
  const changePhotoLinkStatus = async (link: ShareLink) => {
    const status = link.status === 'REVOKED' ? 'ACTIVE' : 'REVOKED'
    const response = await apiFetch(`/api/projects/${project.id}/share-links/${link.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }),
    })
    if (response.ok) void load()
    else await appAlert(photoText('operationFailed'))
  }
  const scopeLabel = (link: ShareLink) => {
    if (link.scopeType === 'PHOTO_ALBUM') return photoText('albumScope')
    if (link.scopeType === 'PHOTO') return photoText('photoScope')
    if (link.scopeType === 'PHOTO_VERSION') return photoText('versionScope')
    if (link.scopeType === 'PROJECT') return '整个项目'
    if (link.scopeType === 'FOLDER') return folders.find((item: any) => item.id === link.scopeId)?.name || '文件夹'
    const video = videos.find((item: any) => item.id === link.scopeId)
    if (!video) return '视频'
    // A single-version link has to read differently from a whole-file link,
    // otherwise the two rows look like the same share twice.
    return link.scopeType === 'VIDEO_VERSION' ? `${video.name} ${video.versionLabel || `v${video.version}`}` : video.name
  }

  return <div className="mt-4 rounded-md border border-border bg-card">
    <span role="status" aria-live="polite" className="sr-only">{copiedId ? '链接已复制' : ''}</span>
    <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
      <div><h3 className="flex items-center gap-2 text-sm font-semibold"><Link2 className="h-4 w-4 text-primary" />分享记录</h3><p className="mt-1 text-xs text-muted-foreground">请从文件夹或视频的三个点菜单创建分享</p></div>
      {/* 上传接口在项目没开「允许客户提交素材」时一律 403，所以入口只在开着时才给。 */}
      {project.allowReverseShare && <Button variant="outline" size="sm" className="h-8 shrink-0 gap-1.5 px-2.5 text-xs" onClick={() => setCollectTarget({ scopeType: 'PROJECT', scopeId: '', name: project.title })}><FolderUp className="h-4 w-4" />创建收录链接</Button>}
    </div>
    <Dialog open={Boolean(qr)} onOpenChange={open => { if (!open) setQr(null) }}>
      <DialogContent className="max-w-xs">
        <DialogHeader><DialogTitle>{qrPresence.value?.name || photoText('showQr')}</DialogTitle></DialogHeader>
        {qrPresence.value && (
          // eslint-disable-next-line @next/next/no-img-element -- local data URL generated from the share address.
          <img src={qrPresence.value.data} width={240} height={240} alt={photoText('showQr')} className="mx-auto rounded" />
        )}
      </DialogContent>
    </Dialog>
    <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-left text-sm"><thead className="bg-muted/30 text-xs text-muted-foreground"><tr><th className="px-4 py-2.5 font-medium">分享名称</th><th className="px-4 py-2.5 font-medium">范围</th><th className="px-4 py-2.5 font-medium">有效期</th><th className="px-4 py-2.5 font-medium">查看次数</th><th className="px-4 py-2.5 font-medium">创建时间</th><th className="px-4 py-2.5 font-medium">状态</th><th className="px-4 py-2.5 font-medium">操作</th></tr></thead><tbody className="divide-y divide-border">{links.map(link => <tr key={link.id}><td className="px-4 py-3"><div className="flex items-center gap-1.5 font-medium">{link.name}{['PASSWORD','BOTH'].includes(link.authMode) && <span title={photoText('passwordProtected')}><LockKeyhole aria-label={photoText('passwordProtected')} className="h-3.5 w-3.5 text-muted-foreground" /></span>}</div><div className="text-xs text-muted-foreground">{link.type === 'COLLECT' ? '收录分享' : link.permissions.includes('comment') ? '审阅分享' : '交付分享'}</div></td><td className="px-4 py-3"><span className={link.scopeType.startsWith('PHOTO') ? 'rounded-md bg-muted px-2 py-1 text-xs' : ''}>{scopeLabel(link)}</span></td><td className="px-4 py-3"><ExpiryCell link={link} nowMs={nowMs} /></td><td className="px-4 py-3 tabular-nums">{link.viewCount}{link.maxViews !== null ? ` / ${link.maxViews}` : ''}</td><td className="px-4 py-3 text-xs text-muted-foreground">{new Date(link.createdAt).toLocaleString()}</td><td className="px-4 py-3"><span className={link.status === 'ACTIVE' ? 'text-emerald-600' : 'text-muted-foreground'}>{link.status === 'ACTIVE' ? '有效' : link.status === 'REVOKED' ? '已取消' : '已过期'}</span></td><td className="px-4 py-3"><div className="flex items-center gap-1"><SharedHover className="flex items-center gap-1" radius={6} graceMs={80}><Button variant="ghost" size="icon" data-hover-item="" className="h-8 w-8 hover:bg-transparent dark:hover:bg-transparent" title="访问记录" aria-label="查看这条链接的访问记录" onClick={() => setAccessLink(link)}><History className="h-4 w-4" /></Button><Button variant="ghost" size="icon" data-hover-item="" className="h-8 w-8 hover:bg-transparent dark:hover:bg-transparent" title="复制链接" aria-label="复制链接" onClick={async () => { if (await copyTextToClipboard(link.url)) { if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current); setCopiedId(link.id); copyTimerRef.current = window.setTimeout(() => { setCopiedId(null); copyTimerRef.current = null }, 1500) } }} >{copiedId === link.id ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}</Button><Button variant="ghost" size="icon" data-hover-item="" className="h-8 w-8 hover:bg-transparent dark:hover:bg-transparent" title="打开链接" aria-label="打开链接" onClick={() => window.open(link.url, '_blank', 'noopener,noreferrer')}><ExternalLink className="h-4 w-4" /></Button>{link.scopeType.startsWith('PHOTO') && <><Button variant="ghost" size="icon" data-hover-item="" className="h-8 w-8 hover:bg-transparent" title={photoText('showQr')} aria-label={photoText('showQr')} onClick={() => void showQR(link)}><QrCode className="h-4 w-4" /></Button>{link.status !== 'EXPIRED' && <Button variant="ghost" size="icon" data-hover-item="" className="h-8 w-8 hover:bg-transparent" title={photoText(link.status === 'REVOKED' ? 'reactivateLink' : 'revokeLink')} aria-label={photoText(link.status === 'REVOKED' ? 'reactivateLink' : 'revokeLink')} onClick={() => void changePhotoLinkStatus(link)}>{link.status === 'REVOKED' ? <ShieldCheck className="h-4 w-4" /> : <ShieldOff className="h-4 w-4" />}</Button>}</>}{link.status === 'ACTIVE' && link.type !== 'COLLECT' && <Button variant="ghost" size="icon" data-hover-item="" className="h-8 w-8 hover:bg-transparent dark:hover:bg-transparent" title="更改链接权限" aria-label="更改链接权限" onClick={() => setPermissionsLink(link)}><Settings2 className="h-4 w-4" /></Button>}</SharedHover><Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:bg-destructive/10 hover:text-destructive" title="删除记录" aria-label="删除分享记录" onClick={() => void deleteLink(link)}><Trash2 className="h-4 w-4" /></Button></div></td></tr>)}{links.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-muted-foreground">还没有分享记录</td></tr>}</tbody></table></div>
    <AccessRecordsDialog projectId={project.id} link={retainedAccessLink.value} open={retainedAccessLink.open} onOpenChange={(open) => { if (!open) setAccessLink(null) }} />
    <PermissionsDialog projectId={project.id} link={retainedPermissionsLink.value} hideFeedback={Boolean(project.hideFeedback)} open={retainedPermissionsLink.open} onOpenChange={(open) => { if (!open) setPermissionsLink(null) }} onSaved={() => void load()} />
    {retainedCollectTarget.mounted && <CreateShareDialog projectId={project.id} open={retainedCollectTarget.open} preset="COLLECT" target={retainedCollectTarget.value} hideFeedback={Boolean(project.hideFeedback)} onOpenChange={(open) => { if (!open) setCollectTarget(null) }} onCreated={() => void load()} />}
  </div>
}
