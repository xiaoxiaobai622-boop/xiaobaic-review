import Link from 'next/link'
import { planName } from '@/lib/storage-display'
import { Gift } from 'lucide-react'
import { giftBeijingTime, planPeriod, type TeamGiftInfo } from '@/lib/beta-gift'

export default function CreatorGiftNotice({ info, overLimit }: { info?: TeamGiftInfo; overLimit?: boolean }) {
  const gift = info?.creatorGift
  if (!gift || gift.status === 'REVOKED' || gift.status === 'ROLLED_BACK') return null
  if (gift.status === 'EXPIRED') return (
    <section aria-label="创作者版赠期" className="space-y-2 text-sm leading-6 text-muted-foreground">
      <h2 className="font-medium text-foreground">创作者版赠送已到期</h2>
      <p>北京时间 {giftBeijingTime(gift.expiresAt)} 到期。当前有效套餐为{planName(info?.displayPlan)}，{planPeriod(info)}。已有项目和文件继续保留。</p>
      {overLimit && <p>当前用量已达到或超过容量上限，释放空间后即可继续上传。</p>}
      <Link className="inline-flex min-h-12 items-center text-primary" href="/studio/team/storage/guide">如何释放团队存储空间</Link>
    </section>
  )
  const days = Math.ceil((Date.parse(gift.expiresAt) - Date.parse(gift.evaluatedAt)) / 86400000)
  return (
    <section aria-label="创作者版赠期" className="space-y-2 text-sm leading-6 text-muted-foreground">
      <h2 className="flex flex-wrap items-center gap-2 font-medium text-foreground">
        <Gift size={18} aria-hidden="true" />创作者版
        <span className="rounded-full bg-primary/10 px-3 text-xs text-primary">限时赠送</span>
        {gift.status === 'ACTIVE' ? '剩余 ' + days + ' 天' : gift.status === 'SUSPENDED' ? '团队已停用' : '待生效'}
      </h2>
      <p className="tabular-nums">北京时间 {giftBeijingTime(gift.startsAt)} 至 {giftBeijingTime(gift.expiresAt)}</p>
      {info?.hasDirectCreator && info.displayPlan === 'CREATOR' && <p>当前创作者版{planPeriod(info)}，以上赠期单独计算。</p>}
      {info?.displayPlan === 'ENTERPRISE' && <p>企业版权益优先生效，创作者版赠期同步计算。</p>}
      <p>创作者版体验期结束后，团队将恢复原有有效套餐。已有项目和文件会继续保留。</p>
      {overLimit && <p>当前用量已达到或超过恢复后的容量上限。到期后需释放空间才能继续上传。</p>}
    </section>
  )
}
