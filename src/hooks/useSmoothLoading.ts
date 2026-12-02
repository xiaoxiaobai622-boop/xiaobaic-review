'use client'

import { useEffect, useState } from 'react'

type SmoothPhase = 'idle' | 'grace' | 'dwelling' | 'ready'

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 消除「快加载闪一下骨架」的平滑状态机：
 * 1. 加载时长不超过 delayMs（默认 160ms）：处于 grace 阶段，即使内部骨架已挂壳也不会闪出灰块，加载一完成立即直出真内容；
 * 2. 超过 delayMs 真正露出骨架后：进入 dwelling 阶段，至少稳定停留 minVisibleMs（默认 260ms）再允许切换到真内容；
 * 3. 若本身慢于 delayMs + minVisibleMs：进入 ready 阶段，接口一回来立即呈现，不额外拖慢。
 */
export function useSmoothLoading(
  loading: boolean,
  options?: { delayMs?: number; minVisibleMs?: number },
): boolean {
  const delayMs = options?.delayMs ?? 160
  const minVisibleMs = options?.minVisibleMs ?? 260
  const [phase, setPhase] = useState<SmoothPhase>(loading ? 'grace' : 'idle')

  if (loading && phase === 'idle') {
    setPhase('grace')
  } else if (!loading && (phase === 'grace' || phase === 'ready')) {
    setPhase('idle')
  }

  useEffect(() => {
    if (loading && phase === 'grace') {
      if (prefersReducedMotion()) {
        const immediate = window.setTimeout(() => setPhase('ready'), 0)
        return () => window.clearTimeout(immediate)
      }
      const timer = window.setTimeout(() => setPhase('dwelling'), Math.max(0, delayMs))
      return () => window.clearTimeout(timer)
    }

    if (phase === 'dwelling') {
      const timer = window.setTimeout(() => setPhase('ready'), Math.max(0, minVisibleMs))
      return () => window.clearTimeout(timer)
    }
  }, [loading, phase, delayMs, minVisibleMs])

  return loading || phase === 'dwelling'
}
