'use client'

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import styles from './FrameioMetaTooltip.module.css'

const SHOW_DELAY_MS = 600
const HIDE_DELAY_MS = 100
const GAP = 8
const VIEWPORT_MARGIN = 8

type TooltipSide = 'top' | 'bottom'

interface FrameioMetaTooltipProps {
  title: string
  alwaysShow?: boolean
  className?: string
  children: ReactNode
}

export default function FrameioMetaTooltip({ title, alwaysShow = false, className, children }: FrameioMetaTooltipProps) {
  const id = useId().replace(/:/g, '')
  const triggerRef = useRef<HTMLElement | null>(null)
  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const showTimerRef = useRef<number | null>(null)
  const hideTimerRef = useRef<number | null>(null)
  const openRef = useRef(false)
  const exitingRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [entering, setEntering] = useState(false)
  const [exiting, setExiting] = useState(false)
  const [side, setSide] = useState<TooltipSide>('top')
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const [arrowLeft, setArrowLeft] = useState('50%')

  const clearShow = useCallback(() => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current)
      showTimerRef.current = null
    }
  }, [])

  const clearHide = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const beginExit = useCallback(() => {
    clearShow()
    if (!openRef.current || exitingRef.current) return
    clearHide()
    exitingRef.current = true
    setExiting(true)
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null
      openRef.current = false
      exitingRef.current = false
      setOpen(false)
      setExiting(false)
      setPosition(null)
    }, HIDE_DELAY_MS)
  }, [clearHide, clearShow])

  const scheduleHide = useCallback(() => {
    clearShow()
    if (!openRef.current) return
    clearHide()
    hideTimerRef.current = window.setTimeout(beginExit, HIDE_DELAY_MS)
  }, [beginExit, clearHide, clearShow])

  const scheduleShow = useCallback(() => {
    clearHide()
    clearShow()
    showTimerRef.current = window.setTimeout(() => {
      showTimerRef.current = null
      const trigger = triggerRef.current
      if (!trigger) return
      const isTruncated = trigger.scrollWidth > trigger.clientWidth || trigger.scrollHeight > trigger.clientHeight
      if (!alwaysShow && !isTruncated) return
      openRef.current = true
      exitingRef.current = false
      setEntering(true)
      setExiting(false)
      setOpen(true)
    }, SHOW_DELAY_MS)
  }, [alwaysShow, clearHide, clearShow])

  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const tooltip = tooltipRef.current
    if (!trigger || !tooltip) return

    const measure = () => {
      const triggerRect = trigger.getBoundingClientRect()
      const rect = tooltip.getBoundingClientRect()
      const width = Math.min(rect.width || 296, window.innerWidth - VIEWPORT_MARGIN * 2)
      const height = rect.height
      const nextSide: TooltipSide = triggerRect.top - GAP - height >= VIEWPORT_MARGIN ? 'top' : 'bottom'
      const left = Math.max(
        VIEWPORT_MARGIN,
        Math.min(
          triggerRect.left + triggerRect.width / 2 - width / 2,
          window.innerWidth - width - VIEWPORT_MARGIN,
        ),
      )
      const top = nextSide === 'top' ? triggerRect.top - GAP - height : triggerRect.bottom + GAP
      const arrowX = Math.max(14, Math.min(width - 14, triggerRect.left + triggerRect.width / 2 - left))
      setSide(nextSide)
      setPosition({ left, top })
      setArrowLeft(`${arrowX}px`)
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(tooltip)
    observer.observe(trigger)
    window.addEventListener('resize', measure)
    let secondFrame = 0
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => setEntering(false))
    })
    return () => {
      cancelAnimationFrame(firstFrame)
      cancelAnimationFrame(secondFrame)
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      beginExit()
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [beginExit, open])

  useEffect(() => () => {
    if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current)
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current)
  }, [])

  const handleTriggerMouseEnter = (_event: MouseEvent<HTMLSpanElement>) => {
    scheduleShow()
  }
  const handleTriggerMouseLeave = (_event: MouseEvent<HTMLSpanElement>) => {
    scheduleHide()
  }
  const handleTriggerMouseDown = (_event: MouseEvent<HTMLSpanElement>) => {
    beginExit()
  }

  return (
    <>
      <span
        ref={triggerRef}
        className={className}
        onMouseEnter={handleTriggerMouseEnter}
        onMouseLeave={handleTriggerMouseLeave}
        onMouseDown={handleTriggerMouseDown}
        aria-describedby={open ? id : undefined}
      >
        {children}
      </span>
      {open && createPortal(
        <div
          ref={tooltipRef}
          id={id}
          role="tooltip"
          className={styles.tooltip}
          data-position={position ? side : undefined}
          data-entering={entering || undefined}
          data-exiting={exiting || undefined}
          style={{
            left: position?.left ?? 0,
            top: position?.top ?? 0,
            '--arrow-left': arrowLeft,
          } as CSSProperties}
          onMouseEnter={clearHide}
          onMouseLeave={scheduleHide}
        >
          <div className={styles.content}>
            <div className={styles.textContent}>
              <div className={styles.tooltipTitle}>{title}</div>
            </div>
          </div>
          <svg
            className={styles.arrow}
            width="27"
            height="7"
            viewBox="0 0 27 7"
            fill="none"
            aria-hidden="true"
            focusable="false"
          >
            <path
              className={styles.arrowBorder}
              d="M11.234 6.089l-4.3-4.014A4 4 0 004.204 1h18.154a4 4 0 00-2.73 1.075l-4.3 4.014a3 3 0 01-4.094 0z"
            />
            <path
              className={styles.arrowFill}
              d="M11.916 5.026L7.48.885A3.293 3.293 0 005.233 0H21.33c-.834 0-1.637.316-2.247.885l-4.436 4.14a2 2 0 01-2.73 0z"
            />
          </svg>
        </div>,
        document.body,
      )}
    </>
  )
}
