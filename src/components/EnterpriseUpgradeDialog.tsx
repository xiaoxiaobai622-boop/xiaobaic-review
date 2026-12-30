'use client'

import Link from 'next/link'
import { Building2, CheckCircle2, Headphones, Lock, Sparkles, X } from 'lucide-react'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { openEnterpriseSupport } from '@/lib/enterprise-support'
import type { PlanCapability } from '@/lib/team-entitlements'

export interface EnterpriseUpgradeDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  feature?: PlanCapability | 'enterprise_upgrade'
  teamId?: string | null
  teamName?: string | null
  /** External share visitors must not see internal team management links or team IDs. */
  isExternalVisitor?: boolean
}

const FEATURE_COPY: Record<PlanCapability | 'enterprise_upgrade', { title: string; description: string; highlights: string[] }> = {
  hd_1080_playback: {
    title: '1080P 高清审阅为企业版功能',
    description: '当前团队为免费版，最高支持 720P 视频审阅。开通企业版后可解锁 1080P 与原画质视频审阅。',
    highlights: ['1080P 高清视频审阅', '原画质视频审阅', '视频与审阅素材下载', '团队内部评论'],
  },
  source_quality_playback: {
    title: '原画质审阅为企业版功能',
    description: '当前团队为免费版，仅支持 720P 视频审阅。开通企业版后可按原始分辨率审阅视频细节。',
    highlights: ['原画质视频审阅（支持 4K 等原始分辨率）', '1080P 高清视频审阅', '原文件与批量打包下载', '团队内部评论'],
  },
  asset_download: {
    title: '下载功能为企业版专属权益',
    description: '当前团队为免费版，不支持视频、原文件、审阅素材、批量及文件夹打包下载。',
    highlights: ['单文件与原文件下载', '多选批量与文件夹打包下载', '1080P 与原画质审阅', '团队内部评论'],
  },
  internal_comments: {
    title: '内部评论为企业版专属功能',
    description: '当前团队为免费版，支持普通公开评论、时间点评论与画面批注；仅团队内部可见的内部评论需开通企业版。',
    highlights: ['团队内部评论（对外链访客不可见）', '1080P 与原画质视频审阅', '原文件与批量打包下载'],
  },
  enterprise_upgrade: {
    title: '联系客服开通企业版',
    description: '开通企业版即可为当前团队解锁高清与原画质审阅、全场景素材下载及内部评论协作能力。',
    highlights: ['1080P 高清视频审阅', '原画质视频审阅', '视频/原文件/批量/文件夹打包下载', '团队内部评论'],
  },
}

const actionTarget = 'max-sm:min-h-[50px] [@media(any-pointer:coarse)]:min-h-[50px]'

export function EnterpriseUpgradeDialog({
  open,
  onOpenChange,
  feature = 'enterprise_upgrade',
  teamId = null,
  teamName = null,
  isExternalVisitor = false,
}: EnterpriseUpgradeDialogProps) {
  const copy = FEATURE_COPY[feature] ?? FEATURE_COPY.enterprise_upgrade

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent lang="zh-CN" hideClose className="max-w-md rounded-2xl border-border bg-popover p-6 shadow-elevation-lg">
        <DialogHeader className="space-y-3 text-left">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300">
            {isExternalVisitor ? <Lock className="h-5 w-5" /> : <Sparkles className="h-5 w-5" />}
          </div>
          <DialogTitle className="text-lg font-semibold tracking-normal">
            {copy.title}
          </DialogTitle>
          <DialogDescription className="text-sm leading-6 text-muted-foreground">
            {isExternalVisitor
              ? '该能力需内容所属团队开通企业版后方可使用。如需高清/原画审阅或下载，请联系分享方团队管理员。'
              : copy.description}
          </DialogDescription>
        </DialogHeader>

        {!isExternalVisitor && (
          <div className="rounded-xl border border-border/80 bg-muted/40 p-4">
            <div className="mb-2.5 flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
              <span>企业版包含能力</span>
              {teamName && (
                <span className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-full bg-background px-2 py-0.5 text-[11px] text-foreground">
                  <Building2 className="h-3 w-3 shrink-0 text-primary" />
                  <span className="truncate">{teamName}</span>
                </span>
              )}
            </div>
            <ul className="space-y-2">
              {copy.highlights.map((item) => (
                <li key={item} className="flex items-center gap-2 text-xs text-foreground">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <DialogFooter className="mt-2 flex-col gap-2 sm:flex-row sm:justify-end">
          {isExternalVisitor ? (
            <Button type="button" className={actionTarget} onClick={() => onOpenChange(false)}>
              我知道了
            </Button>
          ) : (
            <>
              <Button asChild variant="outline" className={actionTarget} onClick={() => onOpenChange(false)}>
                <Link href="/studio/team?tab=plan">查看套餐与权益</Link>
              </Button>
              <Button
                type="button"
                className={`gap-1.5 ${actionTarget}`}
                onClick={() => {
                  onOpenChange(false)
                  openEnterpriseSupport({
                    teamId,
                    teamName,
                    feature,
                  })
                }}
              >
                <Headphones className="h-4 w-4" />
                联系客服开通
              </Button>
            </>
          )}
        </DialogFooter>
        <DialogClose
          type="button"
          aria-label="关闭"
          className="absolute right-4 top-4 inline-flex items-center justify-center rounded-sm opacity-70 ring-offset-background transition-opacity hover:bg-accent hover:text-foreground hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 max-sm:right-1 max-sm:top-1 max-sm:size-[50px] [@media(any-pointer:coarse)]:right-1 [@media(any-pointer:coarse)]:top-1 [@media(any-pointer:coarse)]:size-[50px]"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}
