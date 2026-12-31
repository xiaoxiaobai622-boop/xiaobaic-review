'use client'

import { createContext, useContext, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowRight, Check, Copy, Headphones, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useRetainedValue } from '@/hooks/usePresence'
import { openEnterpriseSupport } from '@/lib/enterprise-support'
import { copyTextToClipboard } from '@/lib/clipboard'
import { cn, formatFileSize } from '@/lib/utils'

export type DownloadSelection =
  | { kind: 'video' | 'file'; name: string; bytes: number }
  | { kind: 'batch' | 'files'; count: number; bytes: number }
  | { kind: 'folder' | 'zip'; name?: string }

const DialogContext = createContext<((selection: DownloadSelection) => void) | null>(null)
export const DownloadRestrictionProvider = DialogContext.Provider
export const useDownloadRestriction = () => useContext(DialogContext)

type DownloadAudience = 'owner' | 'member' | 'visitor'

// Never infer purchase authority from the active team, project management or a platform role.
export function downloadAudience(role?: string | null): DownloadAudience {
  if (role === 'OWNER') return 'owner'
  if (role === 'ADMIN' || role === 'MEMBER') return 'member'
  return 'visitor'
}

type Props = {
  audience: DownloadAudience
  selection: DownloadSelection | null
  teamId?: string
  teamName?: string
  onClose: () => void
}

const action = 'shadow-none'

// A file-type mark only. A denied download must not trigger a preview or media request.
function FileMark({ folder }: { folder: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 40 44" className="h-11 w-10 shrink-0 text-primary">
      {folder ? <>
        <path d="M2 12a4 4 0 0 1 4-4h9l5 5h14a4 4 0 0 1 4 4v16a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4Z" fill="currentColor" opacity=".45" />
        <rect x="2" y="16" width="36" height="21" rx="4" fill="currentColor" />
      </> : <>
        <path d="M4 6a4 4 0 0 1 4-4h16l12 12v24a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z" fill="currentColor" />
        <path d="M24 2v9a3 3 0 0 0 3 3h9Z" fill="white" opacity=".6" />
      </>}
      <path d="M17 22a1 1 0 0 1 1.5-.87l7 4.1a1 1 0 0 1 0 1.74l-7 4.1A1 1 0 0 1 17 30.2Z" fill="white" />
    </svg>
  )
}

const downloadLabel = {
  video: '视频原文件',
  file: '原文件',
  files: '批量下载',
  batch: '批量下载',
  folder: '文件夹内的原文件',
  zip: '文件夹打包下载',
}

function MemberActions({ name, onClose }: { name: string; onClose: () => void }) {
  const [result, setResult] = useState<'copied' | 'manual' | null>(null)
  const message = '你好，我需要下载「' + name + '」的原文件，麻烦帮忙确认团队的下载权限，谢谢。'
  return (
    <>
      {result === 'manual' && (
        <textarea aria-label="下载申请文案" readOnly value={message}
          ref={field => { if (field) { field.focus(); field.select() } }}
          className="mt-3 w-full resize-none rounded-lg border bg-muted p-3 text-sm" rows={4} />
      )}
      <div data-dialog-actions="" className="mt-7 flex flex-wrap items-center justify-end gap-2.5">
        <Button type="button" variant="ghost" onClick={onClose} className={action}>{result ? '完成' : '取消'}</Button>
        <Button type="button" className={action} onClick={async () => {
          setResult(await copyTextToClipboard(message) ? 'copied' : 'manual')
        }}>
          {result === 'copied' ? <Check aria-hidden /> : <Copy aria-hidden />}
          {result === 'copied' ? '已复制' : '复制申请文案'}
        </Button>
      </div>
      <p role="status" className="mt-3 text-right text-sm text-muted-foreground empty:hidden">
        {result === 'copied' ? '文案已复制，请自行发给团队管理员。' : result === 'manual' ? '请手动复制上方文案，发给团队管理员。' : null}
      </p>
    </>
  )
}

export function DownloadPlanDialog({ selection, audience = 'visitor', teamId, teamName, onClose }: Props) {
  const titleRef = useRef<HTMLHeadingElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const { open, value } = useRetainedValue(selection, 150)
  const name = value && 'count' in value
    ? '已选 ' + value.count + (value.kind === 'batch' ? ' 个视频' : ' 个文件')
    : value?.name || (value?.kind === 'video' ? '所选视频' : value?.kind === 'file' ? '所选文件' : '所选文件夹')
  const size = value && 'bytes' in value && Number.isFinite(value.bytes) && value.bytes > 0
    ? formatFileSize(value.bytes).replace(/\.00 /, ' ') : null

  function consult() {
    onClose()
    openEnterpriseSupport({
      teamId, teamName, feature: 'asset_download',
      prefill: '你好，我想咨询' + (teamName ? '「' + teamName + '」' : '当前团队') + '的下载权限和适用套餐。',
    })
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!next) onClose() }}>
      <DialogContent hideClose lang="zh-CN"
        onOpenAutoFocus={event => {
          opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          if (titleRef.current) {
            event.preventDefault()
            titleRef.current.focus({ preventScroll: true })
          }
        }}
        onCloseAutoFocus={event => {
          if (opener.current?.isConnected && document.activeElement === document.body) {
            event.preventDefault()
            opener.current.focus({ preventScroll: true })
          }
        }}
        overlayProps={{ className: 'bg-black/35 dark:bg-black/65' }}
        className="max-w-[438px] gap-0 rounded-2xl border-border/60 bg-popover p-5 shadow-xl sm:p-7">
        <DialogClose aria-label="关闭" className="absolute right-3 top-3 max-sm:right-1 max-sm:top-1 grid size-9 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring dark:hover:bg-foreground/10 max-sm:size-[54px] [@media(any-pointer:coarse)]:size-[54px]">
          <X aria-hidden="true" className="size-5" />
        </DialogClose>
        <div className="flex min-w-0 items-center gap-3 pr-12">
          <FileMark folder={value?.kind === 'folder' || value?.kind === 'zip'} />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium" title={name} dir="auto">{name}</p>
            <p className="mt-0.5 text-[13px] text-muted-foreground">
              {value && downloadLabel[value.kind]}{size && ' · ' + size}
            </p>
          </div>
        </div>
        <DialogTitle ref={titleRef} tabIndex={-1} className="mb-2 mt-6 text-xl font-semibold leading-snug tracking-normal outline-none">
          {audience === 'owner' ? '下载需要升级套餐' : audience === 'member' ? '请联系团队管理员' : '此链接仅供在线审阅'}
        </DialogTitle>
        <DialogDescription className="text-balance text-sm leading-relaxed [overflow-wrap:anywhere]">
          {audience === 'owner' ? (
            <><bdi>{teamName || '当前团队'}</bdi>使用的是免费版，暂不支持{value?.kind === 'zip' ? '文件夹打包下载' : value && 'count' in value ? '批量下载' : '下载原文件'}。</>
          ) : audience === 'member' ? '当前团队尚未开通原文件下载。你可以复制申请，发给团队管理员。'
            : '如需原文件，请联系分享方开放下载或单独发送文件。'}
        </DialogDescription>
        {audience === 'owner' ? (
          <div data-dialog-actions="" className="mt-7 flex flex-wrap items-center justify-end gap-2.5">
            <Button type="button" variant="ghost" onClick={consult} className={cn(action, 'px-2.5 text-muted-foreground')}>
              <Headphones aria-hidden="true" />咨询客服
            </Button>
            <Button asChild className={action}>
              <Link href="/studio/team?tab=plan" prefetch={false}>查看套餐<ArrowRight aria-hidden="true" /></Link>
            </Button>
          </div>
        ) : audience === 'member' ? (
          <MemberActions key={name} name={name} onClose={onClose} />
        ) : (
          <div data-dialog-actions="" className="mt-7 flex justify-end">
            <Button type="button" className={action} onClick={onClose}>我知道了</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
