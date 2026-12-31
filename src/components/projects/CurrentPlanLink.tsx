'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useTranslations } from 'next-intl'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useBetaGiftBoundary } from '@/hooks/useBetaGiftBoundary'
import { apiFetch } from '@/lib/api-client'
import { giftBeijingTime, type TeamGiftInfo } from '@/lib/beta-gift'
import type { DisplayPlan } from '@/lib/team-entitlements'

type PlanInfo = TeamGiftInfo & { displayPlan: DisplayPlan; hasLegacyEntitlement?: boolean }
type Membership = {
  team: { id: string; entitlements?: PlanInfo; subscriptionExpiresAt?: string | null }
}

export default function CurrentPlanLink({ teamId }: { teamId: string }) {
  const t = useTranslations('projects')
  const [current, setCurrent] = useState<Membership['team']>()
  const info = current?.entitlements
  const giftRevision = useBetaGiftBoundary(info)

  useEffect(() => {
    let request: AbortController | undefined
    let expiry: ReturnType<typeof setTimeout>
    let resume: ReturnType<typeof setTimeout>
    const refresh = async () => {
      request?.abort()
      const controller = new AbortController()
      request = controller
      try {
        const response = await apiFetch('/api/team-center', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw new Error(String(response.status))
        const data: { teams: Membership[] } = await response.json()
        if (controller.signal.aborted) return
        const team = data.teams.find(item => item.team.id === teamId)?.team
        setCurrent(team)

        // Only the server decides the effective plan, including renewals.
        clearTimeout(expiry)
        const now = Date.parse(response.headers.get('date') || '') || Date.now()
        const remaining = Date.parse(team?.subscriptionExpiresAt || '') - now
        if (remaining > 0 && team?.entitlements?.displayPlan === 'ENTERPRISE') {
          expiry = setTimeout(refresh, Math.min(remaining + 100, 2_000_000_000))
        }
      } catch {
        if (!controller.signal.aborted) setCurrent(undefined)
      }
    }
    const onResume = () => {
      if (document.visibilityState !== 'visible') return
      clearTimeout(resume)
      resume = setTimeout(refresh, 80)
    }
    void refresh()
    window.addEventListener('focus', onResume)
    window.addEventListener('pageshow', onResume)
    document.addEventListener('visibilitychange', onResume)
    return () => {
      request?.abort()
      clearTimeout(expiry)
      clearTimeout(resume)
      window.removeEventListener('focus', onResume)
      window.removeEventListener('pageshow', onResume)
      document.removeEventListener('visibilitychange', onResume)
    }
  }, [teamId, giftRevision])

  const enterprise = info?.displayPlan === 'ENTERPRISE'
  const label = enterprise ? t('enterprisePlan') : info?.displayPlan === 'FREE' ? t('freePlan') : t('planLink')
  const gift = info?.betaGift?.status === 'ACTIVE' ? info.betaGift : null
  const paidEnd = Date.parse(current?.subscriptionExpiresAt || '')
  const giftEnd = Date.parse(gift?.expiresAt || '')
  const end = gift && !info?.hasDirectEnterprise ? giftEnd
    : gift && Number.isFinite(giftEnd) ? Math.max(paidEnd, giftEnd) : paidEnd
  const status = !info ? '' : enterprise && Number.isFinite(end)
    ? t('planUntil', { date: giftBeijingTime(new Date(end).toISOString()).slice(0, 10) })
    : !enterprise && info.hasLegacyEntitlement ? t('planLegacy') : t('planOngoing')

  return (
    <TooltipProvider delayDuration={250}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href="/studio/team?tab=plan"
            prefetch={false}
            className="inline-flex shrink-0 items-center gap-2 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [@media(any-pointer:coarse)]:min-h-[48px]"
          >
            <span className="inline-flex items-center gap-1 rounded-full bg-[#eeb400] px-1.5 py-1 sm:gap-1.5 sm:px-2.5 text-xs font-medium text-[#191b29]">
              <svg viewBox="0 0 24 24" className="h-3 w-3" fill="currentColor" aria-hidden="true">
                <path d="M12 1.5c.75 5.9 4.6 9.75 10.5 10.5-5.9.75-9.75 4.6-10.5 10.5-.75-5.9-4.6-9.75-10.5-10.5C7.4 11.25 11.25 7.4 12 1.5Z" />
              </svg>
              <span className="hidden sm:inline">{t('planTeam')}</span>
              <span aria-hidden="true" className="hidden opacity-60 sm:inline">•</span>
              <span aria-live="polite">{label}</span>
            </span>
            {status && <span className="hidden text-xs text-muted-foreground md:inline">{status}</span>}
          </Link>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={8} className="rounded-xl px-4 py-3 text-center">
          <span className="block font-medium">{label}{status && ' · ' + status}</span>
          <span className="block text-xs text-muted-foreground">{t('planDetails')}</span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
