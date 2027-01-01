import { Gift } from 'lucide-react'
import { betaGiftLabel, giftBeijingTime, type TeamGiftInfo } from '@/lib/beta-gift'

export default function BetaGiftNotice({ info, compact = false }: { info?: TeamGiftInfo | null; compact?: boolean }) {
  const gift = info?.betaGift
  if (!gift) return null
  const future = ['SCHEDULED', 'ACTIVE', 'SUSPENDED'].includes(gift.status)
  const remaining = info?.afterGift
  if (info?.creatorGift?.status === 'ACTIVE' && !future) return null
  const baseline = info?.creatorGift?.status === 'ACTIVE' && Date.parse(info.creatorGift.expiresAt) > Date.parse(gift.expiresAt) && !remaining?.isEnterprise
    ? '继续使用剩余的创作者版赠期。'
    : remaining?.isEnterprise
    ? '原有正式企业版继续按其授权期限生效。'
    : remaining?.hasLegacyEntitlement
      ? '使用免费版，保留原有独立授权，可看原画、下载素材和使用内部评论。'
      : '使用免费版，支持 720P、分享审阅和公开评论。赠送的高清审阅、下载和内部评论功能停止。'
  const details = (
    <>
      {info?.hasDirectEnterprise && future && <p>正式企业版优先生效，赠期不延长订阅。</p>}
      {gift.status === 'SUSPENDED' && <p>团队停用期间不可使用，赠期仍按原时间结束。</p>}
      <p>{future ? '按当前授权，赠期结束后' : '当前'}{baseline}
        {remaining?.canDownloadAssets && (remaining.canPlay1080p ? '支持 1080P 审阅。' : '平台已单独关闭 1080P。')}
        {compact && '席位和容量不变。'}
      </p>
    </>
  )

  if (compact) return (
    <section aria-label="内测团队赠期" lang="zh-CN" className="min-w-0 space-y-1.5 text-[13px] leading-relaxed text-muted-foreground">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h2 className="text-sm font-medium text-foreground">{betaGiftLabel(gift)}</h2>
        <span className="flex flex-wrap gap-x-1.5 tabular-nums">
          <time dateTime={gift.startsAt}>{giftBeijingTime(gift.startsAt)}</time>
          <span>至 <time dateTime={gift.expiresAt}>{giftBeijingTime(gift.expiresAt)}</time></span>
          <span>（北京时间，两个自然月）</span>
        </span>
      </div>
      {details}
    </section>
  )

  return (
    <section aria-label="内测团队赠期" lang="zh-CN" className="my-3 min-w-0 break-words rounded-xl border border-border bg-muted/50 p-4 text-sm leading-relaxed text-foreground">
      <p className="flex items-center gap-2 font-semibold">
        <Gift className="h-5 w-5 shrink-0" aria-hidden="true" />
        {betaGiftLabel(gift)}
      </p>
      <p className="mt-2">两个自然月 · 北京时间</p>
      <dl className="my-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 tabular-nums">
        <dt>开始</dt>
        <dd><time dateTime={gift.startsAt} className="break-normal">{giftBeijingTime(gift.startsAt)}</time></dd>
        <dt>到期</dt>
        <dd><time dateTime={gift.expiresAt} className="break-normal">{giftBeijingTime(gift.expiresAt)}</time></dd>
      </dl>
      <div>
        {details}
        <p className="mt-1">席位和容量不变，操作权限仍由团队角色和项目设置决定。</p>
      </div>
    </section>
  )
}
