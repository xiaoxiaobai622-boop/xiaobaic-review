'use client'

import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'

export default function ReviewCommentComposer({ shown, children }: { shown: boolean; children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const [clipped, setClipped] = useState(!shown)

  useLayoutEffect(() => {
    const attach = () => {
      const host = document.getElementById('review-comment-composer')
      if (host) setTarget(host)
      return Boolean(host)
    }
    if (attach()) return

    // The player can mount after the discussion panel.
    const observer = new MutationObserver(() => { if (attach()) observer.disconnect() })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!shown) { setClipped(true); return }
    const timer = window.setTimeout(() => setClipped(false), 320)
    return () => window.clearTimeout(timer)
  }, [shown])

  return target && createPortal(
    <div data-comment-composer aria-hidden={!shown || undefined} inert={!shown || undefined}
      className={cn('grid flex-shrink-0 rounded-[8px]', shown ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none',
        clipped && 'overflow-hidden')}>
      <div className="min-h-0">{children}</div>
    </div>,
    target,
  )
}
