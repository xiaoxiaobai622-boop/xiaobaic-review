'use client'

import { useEffect, useState } from 'react'
import type { TeamGiftInfo } from '@/lib/beta-gift'

// Only re-read the server at the next effective boundary. Never grant rights
// from a client clock, and do not poll teams that have no scheduled change.
export function useBetaGiftBoundary(...items: (TeamGiftInfo | undefined | null)[]) {
  const [revision, setRevision] = useState(0)
  let next = Infinity
  let serverTime = 0
  for (const info of items) {
    if (!info?.effectiveExpiresAt || !info.evaluatedAt) continue
    const boundary = Date.parse(info.effectiveExpiresAt)
    if (boundary < next) {
      next = boundary
      serverTime = Date.parse(info.evaluatedAt)
    }
  }
  for (const gift of items.flatMap(info => [info?.betaGift, info?.creatorGift])) {
    if (!gift || (gift.status !== 'ACTIVE' && gift.status !== 'SCHEDULED')) continue
    const boundary = Date.parse(gift.status === 'ACTIVE' ? gift.expiresAt : gift.startsAt)
    if (boundary < next) {
      next = boundary
      serverTime = Date.parse(gift.evaluatedAt)
    }
  }
  useEffect(() => {
    if (!Number.isFinite(next)) return
    // Schedule by the remaining duration at the server, even on a device
    // with a different clock. Only a fresh server response changes the UI.
    const due = Number.isFinite(serverTime) ? Date.now() + (next - serverTime) : next
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      const left = due - Date.now()
      timer = setTimeout(() => {
        if (Date.now() < due) schedule()
        else setRevision(value => value + 1)
      }, Math.min(2_000_000_000, Math.max(left + 100, 100)))
    }
    schedule()
    return () => clearTimeout(timer)
  }, [next, serverTime])
  return revision
}
