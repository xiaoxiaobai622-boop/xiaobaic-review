'use client'

import { useEffect, useState } from 'react'

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 延迟卸载浮层/折叠区，使点击或快捷键关闭时能播完退场动画。
 * 关闭瞬间 state 即刻切为 'closed'（配合 aria-hidden 与 inert），动画结束后再卸载 DOM。
 */
export function usePresence(open: boolean, exitMs = 140) {
  const [mounted, setMounted] = useState(open)

  if (open && !mounted) {
    setMounted(true)
  }

  useEffect(() => {
    if (open || !mounted) return
    const delay = prefersReducedMotion() ? 0 : Math.max(0, exitMs)
    const timer = window.setTimeout(() => {
      setMounted(false)
    }, delay)
    return () => window.clearTimeout(timer)
  }, [open, mounted, exitMs])

  return {
    mounted,
    state: (open ? 'open' : 'closed') as 'open' | 'closed',
  }
}

/**
 * 在值置空后短暂保留最后一次非空数据，供依赖目标数据的弹窗/卡片完成退场动画。
 */
export function useRetainedValue<T>(value: T | null, exitMs = 150) {
  const open = value !== null
  const { mounted, state } = usePresence(open, exitMs)
  const [retained, setRetained] = useState<T | null>(value)

  if (value !== null && value !== retained) {
    setRetained(value)
  } else if (!open && !mounted && retained !== null) {
    setRetained(null)
  }

  return {
    open,
    mounted,
    state,
    value: open ? value : mounted ? retained : null,
  }
}
