'use client'

import Link from 'next/link'
import { Building2, CheckCircle2, Headphones, X } from 'lucide-react'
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
  const quality = feature === 'hd_1080_playback' || feature === 'source_quality_playback'
  const visitorTitle = quality ? '此链接未开放该清晰度' : feature === 'asset_download' ? '此链接仅供在线审阅' : '此链接未开放该功能'

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent lang="zh-CN" hideClose className="max-w-[438px]">
        <DialogHeader className="pr-9">
          <DialogTitle className="font-semibold tracking-normal">
            {isExternalVisitor ? visitorTitle : copy.title}
          </DialogTitle>
          <DialogDescription>
            {isExternalVisitor
              ? quality ? '请使用可用的清晰度继续审阅。如需更清晰的版本，请联系分享方。'
                : feature === 'asset_download' ? '如需原文件，请联系分享方开放下载或单独发送文件。' : '如需使用，请联系分享方。'
              : copy.description}
          </DialogDescription>
        </DialogHeader>

        {!isExternalVisitor && (
          <div className="border-t border-border/70 pt-4">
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
                <li key={item} className="flex items-center gap-2 text-sm text-foreground">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <DialogFooter className="mt-2 max-[370px]:flex-col max-[370px]:items-stretch">
          {isExternalVisitor ? (
            <Button type="button" className={actionTarget} onClick={() => onOpenChange(false)}>
              我知道了
            </Button>
          ) : (
            <>
              <Button asChild variant="ghost" className={actionTarget} onClick={() => onOpenChange(false)}>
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
          className="absolute right-2 top-2 size-9 inline-flex items-center justify-center rounded-full opacity-70 ring-offset-background transition-opacity hover:bg-accent hover:text-foreground hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 max-sm:right-1 max-sm:top-1 max-sm:size-[54px] [@media(any-pointer:coarse)]:right-1 [@media(any-pointer:coarse)]:top-1 [@media(any-pointer:coarse)]:size-[54px]"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}
