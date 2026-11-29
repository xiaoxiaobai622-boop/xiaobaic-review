'use client'

import type React from 'react'
import { useCallback, useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import styles from './SharedHover.module.css'

export interface SharedHoverProps extends React.HTMLAttributes<HTMLElement> {
  as?: 'div' | 'nav'
  radius?: number
  graceMs?: number
  durationMs?: number
}

function isUsableHoverItem(el: HTMLElement | null, root: HTMLElement): el is HTMLElement {
  if (!el || !root.contains(el)) return false
  if (el.closest('[data-shared-hover-root]') !== root) return false
  if ((el as HTMLButtonElement).disabled) return false
  if (el.getAttribute('aria-disabled') === 'true') return false
  if (el.getAttribute('aria-hidden') === 'true') return false
  return true
}

/**
 * 共享滑行悬停底衬（对标 Frame.io Vapor SharedHover）：
 * 首次移入时 0ms 原位落点并淡入，同一容器内跨项移动时底衬带着尺寸与圆角丝滑跟移。
 */
export function SharedHover({
  as = 'div',
  radius = 8,
  graceMs = 90,
  durationMs = 165,
  className,
  style,
  children,
  onPointerOver,
  onPointerOut,
  onPointerLeave,
  ...rest
}: SharedHoverProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const indicatorRef = useRef<HTMLDivElement | null>(null)
  const activeElRef = useRef<HTMLElement | null>(null)
  const isVisibleRef = useRef(false)
  const leaveTimerRef = useRef<number | null>(null)
  const rafRef = useRef<number | null>(null)

  const clearTimers = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const positionTo = useCallback((target: HTMLElement) => {
    const root = rootRef.current
    const indicator = indicatorRef.current
    if (!root || !indicator) return

    const rRect = root.getBoundingClientRect()
    const tRect = target.getBoundingClientRect()
    const scaleX = root.offsetWidth > 0 ? rRect.width / root.offsetWidth : 1
    const scaleY = root.offsetHeight > 0 ? rRect.height / root.offsetHeight : 1
    const x = (tRect.left - rRect.left) / scaleX - root.clientLeft + root.scrollLeft
    const y = (tRect.top - rRect.top) / scaleY - root.clientTop + root.scrollTop
    const resolvedRadius = target.dataset.hoverRadius
      ? `${target.dataset.hoverRadius}px`
      : (getComputedStyle(target).borderRadius || `${radius}px`)

    indicator.style.width = `${tRect.width / scaleX}px`
    indicator.style.height = `${tRect.height / scaleY}px`
    indicator.style.borderRadius = resolvedRadius
    indicator.style.transform = `translate3d(${x}px, ${y}px, 0)`
  }, [radius])

  const scheduleHide = useCallback((delayMs: number) => {
    clearTimers()
    activeElRef.current = null
    const applyHide = () => {
      leaveTimerRef.current = null
      isVisibleRef.current = false
      indicatorRef.current?.removeAttribute('data-visible')
    }
    if (delayMs <= 0) {
      applyHide()
    } else {
      leaveTimerRef.current = window.setTimeout(applyHide, delayMs)
    }
  }, [clearTimers])

  const showTarget = useCallback((target: HTMLElement) => {
    clearTimers()
    const indicator = indicatorRef.current
    if (!indicator) return

    if (target.dataset.hoverActive === 'true') {
      scheduleHide(0)
      return
    }

    const wasVisible = isVisibleRef.current
    activeElRef.current = target

    if (!wasVisible) {
      indicator.removeAttribute('data-gliding')
      positionTo(target)
      void indicator.offsetWidth
      isVisibleRef.current = true
      indicator.setAttribute('data-visible', 'true')
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null
        if (isVisibleRef.current) {
          indicatorRef.current?.setAttribute('data-gliding', 'true')
        }
      })
    } else {
      indicator.setAttribute('data-gliding', 'true')
      positionTo(target)
    }
  }, [clearTimers, positionTo, scheduleHide])

  useEffect(() => {
    const root = rootRef.current
    if (!root || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const current = activeElRef.current
      if (!current) return
      if (!isUsableHoverItem(current, root) || current.dataset.hoverActive === 'true') {
        scheduleHide(0)
        return
      }
      if (isVisibleRef.current) positionTo(current)
    })
    observer.observe(root)
    return () => observer.disconnect()
  }, [positionTo, scheduleHide])

  useEffect(() => () => clearTimers(), [clearTimers])

  const handlePointerOver = (event: React.PointerEvent<HTMLElement>) => {
    onPointerOver?.(event)
    const root = rootRef.current
    if (!root) return
    const target = (event.target as HTMLElement | null)?.closest?.('[data-hover-item]') as HTMLElement | null
    if (!isUsableHoverItem(target, root)) return
    if (target === activeElRef.current) {
      if (leaveTimerRef.current !== null) {
        window.clearTimeout(leaveTimerRef.current)
        leaveTimerRef.current = null
      }
      return
    }
    showTarget(target)
  }

  const handlePointerOut = (event: React.PointerEvent<HTMLElement>) => {
    onPointerOut?.(event)
    const root = rootRef.current
    if (!root) return
    const fromItem = (event.target as HTMLElement | null)?.closest?.('[data-hover-item]') as HTMLElement | null
    if (!fromItem || fromItem.closest('[data-shared-hover-root]') !== root) return
    const related = event.relatedTarget as HTMLElement | null
    if (related && fromItem.contains(related)) return
    const nextItem = related?.closest?.('[data-hover-item]') as HTMLElement | null
    if (isUsableHoverItem(nextItem, root) && nextItem.dataset.hoverActive !== 'true') return
    scheduleHide(graceMs)
  }

  const handlePointerLeave = (event: React.PointerEvent<HTMLElement>) => {
    onPointerLeave?.(event)
    scheduleHide(graceMs)
  }

  const Comp = as
  return (
    <Comp
      ref={rootRef as React.Ref<HTMLDivElement & HTMLElement>}
      data-shared-hover-root=""
      className={cn(styles.root, className)}
      style={{ '--sh-radius': `${radius}px`, '--sh-duration': `${durationMs}ms`, ...style } as React.CSSProperties}
      onPointerOver={handlePointerOver}
      onPointerOut={handlePointerOut}
      onPointerLeave={handlePointerLeave}
      {...rest}
    >
      <div ref={indicatorRef} aria-hidden="true" className={styles.indicator} />
      {children}
    </Comp>
  )
}
