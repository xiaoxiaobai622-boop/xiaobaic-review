'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { apiFetch } from '@/lib/api-client'
import { getActiveTeamId } from '@/lib/team-store'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useRetainedValue } from '@/hooks/usePresence'

type Step = [string, string, number, number, number, number]

const capacity: Step = ['capacity', '回到团队管理的「容量管理」，查看已使用空间和剩余容量。', 290, 172, 1120, 100]
const projects: Step[] = [
  ['project-center', '打开左侧导航的项目中心。', 8, 10, 42, 45],
  ['project-center', '找到已经完成交付、确认不再使用的项目，例如「春日花絮」。', 640, 286, 234, 45],
  ['project-more', '将鼠标移到项目卡片上，点击右侧的更多操作按钮。', 841, 353, 38, 38],
  ['project-menu', '在项目操作菜单中选择「删除」。', 650, 562, 220, 36],
  ['project-confirm', '核对项目名称和删除范围，确认已备份后再点「删除」。', 538, 385, 364, 190],
  capacity,
]
const versions: Step[] = [
  ['project-center', '在项目中心打开需要清理的项目，例如「城市短片」。', 920, 282, 265, 50],
  ['video-card', '找到需要检查的视频。即使只看到一个视频卡片，里面也可能有多个历史版本。', 355, 186, 206, 265],
  ['video-menu', '点击视频卡片右侧的更多操作按钮，选择「版本信息」。', 340, 510, 205, 40],
  ['video-open', '在左侧版本信息区向下滚动，查看全部版本。最新版本排在最上方。', 62, 423, 276, 526],
  ['version-list', '核对每个版本的文件名、上传时间和大小。示例中 V3 是最新版本。', 63, 450, 274, 420],
  ['version-delete', '选定无需保留的旧版本。例如 V2 的文件大小为 896 MB。', 66, 450, 268, 210],
  ['version-delete', '点击该版本下方的「放入回收站」。', 73, 674, 250, 35],
  ['version-confirm', '确认提示中只有你选中的版本，例如 V2。确认后，其他版本继续保留。', 501, 394, 438, 172],
  ['recycle-confirm', '打开该项目左侧的「回收站」，找到刚才移入的版本，点击「立即永久删除」并确认。返回容量管理核对用量。', 501, 394, 438, 172],
]
const singleDelete: Step = ['recycle-bin', '单条删除时，点击文件行最右侧的「立即永久删除」。', 1377, 212, 38, 39]
const confirmDelete: Step = ['recycle-confirm', '核对单条删除提示，点击「确认」。', 501, 394, 438, 172]
const confirmBatch: Step = ['recycle-batch-confirm', '核对已选数量，点击「立即永久删除」。', 501, 383, 438, 194]
const recycle: Step[] = [
  versions[0],
  ['recycle-entry', '在项目详情左侧打开「回收站」，查看这个项目的素材。', 64, 237, 273, 38],
  ['recycle-select', '查看已删除的视频、旧版本、照片及相关文件。每项都会显示剩余保留时间。', 360, 192, 1060, 52],
  ['recycle-select', '检查文件名，确认已经备份且无需恢复。', 417, 196, 164, 43],
  ['recycle-select', '勾选需要彻底删除的文件。也可直接使用单行右侧的删除按钮。', 366, 203, 26, 27],
  ['recycle-batch', '点击「永久删除所选」，核对文件数量后确认。', 1302, 161, 121, 38],
  capacity,
]

function Screenshot({ step }: { step: Step }) {
  const [image, caption, x, y, width, height] = step
  const style = { left: x / 14.4 + '%', top: y / 9.6 + '%', width: width / 14.4 + '%', height: height / 9.6 + '%' }
  return <div className="relative overflow-hidden rounded-xl border border-border">
    <Image src={'/guide/storage/' + image + '.png'} alt={caption} width={1440} height={960} unoptimized />
    <span aria-hidden className="absolute rounded-sm border-2 border-amber-400 shadow-[0_0_0_1px_#111]" style={style} />
  </div>
}

export default function StorageGuide() {
  const [retention, setRetention] = useState<number>()
  const [selected, select] = useState<Step | null>(null)
  const retained = useRetainedValue(selected, 150)
  useEffect(() => {
    const teamId = getActiveTeamId()
    if (teamId) apiFetch('/api/teams/' + teamId + '/overview', { cache: 'no-store' })
      .then(res => res.ok ? res.json() : null).then(value => setRetention(value?.retentionDays)).catch(() => {})
  }, [])
  const sections = [
    { id: 'projects', title: '删除不再使用的项目', steps: projects,
      note: '普通项目删除后无法恢复。删除项目可能同时删除项目内的视频、历史版本、批注及相关文件。请提前确认已经完成备份。归档项目仍占用空间。系统示例项目可在项目回收站恢复。' },
    { id: 'versions', title: '删除视频历史版本', steps: versions,
      note: '优先清理不再需要的历史版本，保留当前使用和已交付的版本。单个版本的「放入回收站」只处理该版本。删除整个视频会涉及全部版本。回退版本会将最新版本转入收录文件，保留其原文件。' },
    { id: 'recycle', title: '清理项目内的素材回收站', steps: recycle,
      note: '项目中心的「项目回收站」用于恢复系统示例项目。清理素材请进入对应项目，打开左侧「回收站」。放入回收站的文件在保留期间仍然占用团队空间。永久删除后无法恢复，请谨慎操作。' +
        (retention ? '当前保留期为 ' + retention + ' 天。' : '') + '具体剩余时间以文件旁的提示为准。' },
  ]
  return <article className="mx-auto w-full max-w-5xl space-y-8 px-4 py-6 sm:px-8">
    <header className="space-y-3">
      <Link href="/studio/team/storage" className="inline-flex min-h-12 items-center text-sm text-primary">返回容量管理</Link>
      <h1 className="text-2xl font-semibold">如何释放团队存储空间</h1>
      <p className="text-sm leading-6 text-muted-foreground">建议先检查历史版本。没有删除权限时，请联系团队管理员。点击截图可放大查看。</p>
      <nav className="flex flex-wrap gap-3" aria-label="清理教程">
        {sections.map(section => <a key={section.id} href={'#' + section.id} className="rounded-full bg-muted px-4 py-3 text-sm hover:bg-foreground/10">{section.title}</a>)}
      </nav>
    </header>
    {sections.map(section => <section key={section.id} id={section.id} className="scroll-mt-6 space-y-4 border-t border-border pt-6">
      <h2 className="text-xl font-medium">{section.title}</h2>
      <p className="rounded-2xl bg-muted/60 p-4 text-sm leading-7">{section.note}</p>
      <ol className="grid gap-6 sm:grid-cols-2">
        {section.steps.map((step, index) => <li key={index} className="flex flex-col justify-between gap-3">
          <p className="text-sm leading-6"><strong className="mr-2 text-primary">{index + 1}.</strong>{step[1]}</p>
          <button type="button" onClick={() => select(step)} className="cursor-zoom-in rounded-xl focus-visible:outline focus-visible:outline-ring">
            <Screenshot step={step} />
          </button>
        </li>)}
      </ol>
      {section.id === 'recycle' && <div className="grid gap-6 sm:grid-cols-2">
        {[confirmBatch, singleDelete, confirmDelete].map(step => <div key={step[0]} className="space-y-3">
          <p className="text-sm">{step[1]}</p>
          <button type="button" onClick={() => select(step)} className="cursor-zoom-in rounded-xl focus-visible:outline focus-visible:outline-ring">
            <Screenshot step={step} />
          </button>
        </div>)}
      </div>}
      <Link className="inline-flex min-h-12 items-center text-sm text-primary" href="/studio/team/storage?tab=projects">查看项目占用</Link>
    </section>)}
    <Dialog open={retained.open} onOpenChange={open => { if (!open) select(null) }}>
      <DialogContent className="max-w-6xl" aria-describedby={undefined}>
        {retained.value && <>
          <DialogTitle className="pr-9 text-base">{retained.value[1]}</DialogTitle>
          <div className="overflow-auto"><div className="min-w-[850px]"><Screenshot step={retained.value} /></div></div>
        </>}
      </DialogContent>
    </Dialog>
  </article>
}
