'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight, Check } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import ui from '@/components/TeamSection.module.css'

const steps = [
  ['待审阅', '项目已创建，等待团队开始审阅。'],
  ['审阅中', '团队成员查看视频，标注需要修改的地方。'],
  ['意见汇总完毕', '批注已整理，准备确认最终版本。'],
  ['通过', '审阅完成，可以交付。'],
]

export default function TeamWorkflowPage() {
  const [approved, setApproved] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    apiFetch('/api/projects')
      .then(async (response) => {
        if (!response.ok) throw new Error()
        const { projects = [] }: { projects?: { status: string }[] } = await response.json()
        if (!cancelled) setApproved(projects.filter((project) => project.status === 'APPROVED').length)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <div className={ui.page}>
      <header className={ui.header}>
        <h1>流程管理</h1>
        <Link href="/studio/team/projects?tab=status" className={ui.link}>
          查看项目状态
          <ArrowUpRight size={15} />
        </Link>
      </header>
      <div className={ui.split}>
        <section>
          <h2>默认审阅流程</h2>
          <ol className={ui.steps}>
            {steps.map(([name, description], i) => (
              <li key={name}>
                <span aria-hidden="true">{i === steps.length - 1 ? <Check size={17} /> : i + 1}</span>
                <div>
                  <strong>{name}</strong>
                  <p className={ui.note}>{description}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
        <aside>
          <h2>已通过项目</h2>
          <p className={ui.amount}>
            {failed ? (
              '暂时无法读取'
            ) : approved === null ? (
              '加载中…'
            ) : (
              <>
                {approved} <span>个项目</span>
              </>
            )}
          </p>
          <p className={ui.note}>新建项目沿用默认审阅流程。项目状态会同步显示在项目管理和审阅页。</p>
        </aside>
      </div>
    </div>
  )
}
