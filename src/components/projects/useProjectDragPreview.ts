'use client'

import { useCallback, useEffect, useRef, type DragEvent, type PointerEvent } from 'react'

type DragLabels = { title: string; batch: string; moveTo: string }
type Grab = { card: HTMLElement; u: number; v: number; x: number; y: number }

export function useProjectDragPreview() {
  const grab = useRef<Grab | null>(null)
  const dispose = useRef<(() => void) | null>(null)

  const clear = useCallback(() => {
    dispose.current?.()
    dispose.current = null
    grab.current = null
  }, [])

  useEffect(() => clear, [clear])

  function prepare(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0) return
    clear()
    const card = (event.target as Element).closest<HTMLElement>('[data-card-root]')
    if (!card) return
    if ((event.target as Element).closest('a')?.parentElement !== card) return
    const { left, top, width, height } = card.getBoundingClientRect()
    card.dataset.cardPressed = ''
    const { clientX: x, clientY: y, pointerId } = event
    // A relative grip survives both the press effect and a second grab during rebound.
    const u = (x - left) / width
    const v = (y - top) / height
    card.style.transformOrigin = `${u * 100}% ${v * 100}%`
    const point = { card, u, v, x, y }
    grab.current = point

    // dragstart can report the press location even after the pointer has moved.
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    window.addEventListener('pointermove', e => {
      if (e.pointerId !== pointerId) return
      point.x = e.clientX
      point.y = e.clientY
    }, options)
    window.addEventListener('pointerup', clear, options)
    window.addEventListener('pointercancel', clear, options)
    window.addEventListener('blur', clear, { signal: controller.signal })
    dispose.current = () => {
      controller.abort()
      delete card.dataset.cardPressed
    }
  }

  function start(event: DragEvent, dashboard: HTMLElement | null, labels: DragLabels) {
    const card = event.currentTarget.closest<HTMLElement>('[data-card-root]')
    const point = grab.current
    clear()
    if (!card) return
    const rect = card.getBoundingClientRect()
    const { x, y, u, v } = point?.card === card ? point : {
      x: event.clientX, y: event.clientY,
      u: (event.clientX - rect.left) / rect.width,
      v: (event.clientY - rect.top) / rect.height,
    }
    // Use the unscaled layout for the copy. Only its contents scale, never the cursor position.
    const width = card.offsetWidth
    const height = card.offsetHeight
    const offsetX = u * width
    const offsetY = v * height

    // Keep native folder drop handling, but draw the preview in viewport CSS pixels.
    const layer = document.createElement('div')
    layer.inert = true
    layer.setAttribute('aria-hidden', 'true')
    layer.dataset.projectDragPreview = ''
    layer.dataset.projectGrid = card.closest<HTMLElement>('[data-project-grid]')?.dataset.projectGrid
    // Position must track every event, even with the global reduced-motion transition duration.
    layer.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:1000;transition-property:none;'
    layer.style.width = width + 'px'
    const copy = card.cloneNode(true) as HTMLElement
    copy.removeAttribute('data-card-root')
    copy.dataset.dragging = 'true'
    copy.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'))
    copy.style.cssText = 'transform:none;transition:none;opacity:.95;box-shadow:0 8px 24px rgb(0 0 0 / .18);'
    copy.style.height = height + 'px'
    copy.style.transformOrigin = `${offsetX}px ${offsetY}px`
    layer.appendChild(copy)

    // Dock a short label outside the tree before the preview covers the folders.
    // The actual drop target is still determined solely by the native pointer.
    const sidebar = document.querySelector('[data-project-folders]')?.closest('aside')
    const hint = document.createElement('div')
    hint.dataset.projectDragHint = ''
    hint.className = 'absolute flex w-max max-w-72 items-center gap-1.5 rounded-lg bg-foreground px-3 py-2 text-sm text-background shadow-md motion-safe:transition-opacity motion-safe:duration-100'
    hint.style.opacity = '0'
    hint.style.left = offsetX + 'px'
    hint.style.top = offsetY + 'px'
    const prefix = document.createElement('span')
    prefix.className = 'shrink-0'
    const name = document.createElement('strong')
    name.className = 'truncate font-semibold'
    const count = document.createElement('span')
    count.className = 'shrink-0 border-l border-current/25 pl-1.5 text-xs tabular-nums'
    count.textContent = labels.batch
    count.hidden = !labels.batch
    hint.append(prefix, name, count)
    layer.appendChild(hint)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!reduced) copy.style.transition = 'opacity 100ms ease-out'
    let compact = false
    let destination: HTMLElement | null = null

    function place(clientX: number, clientY: number, target?: EventTarget | null) {
      const panel = sidebar?.getBoundingClientRect()
      if (panel?.width) {
        const dock = clientX - .85 * offsetX < panel.right && clientY >= panel.top && clientY <= panel.bottom
        const row = target instanceof Element ? target.closest<HTMLElement>('[data-project-destination]') : null
        if (dock && (!compact || destination !== row)) {
          prefix.textContent = labels.moveTo
          prefix.hidden = !row
          name.textContent = row?.dataset.projectDestination ?? (labels.batch || labels.title)
          count.hidden = !row || !labels.batch
        }
        if (dock !== compact) {
          copy.style.opacity = dock ? '0' : '.95'
          hint.style.opacity = dock ? '1' : '0'
          compact = dock
        }
        if (dock) {
          const bounds = row?.getBoundingClientRect()
          const y = bounds ? bounds.top + bounds.height / 2 : clientY
          const x = Math.max(panel.right + 10, clientX + 16)
          hint.style.transform = `translate3d(${x - clientX}px, calc(-50% + ${y - clientY}px), 0)`
        }
        destination = row
      }
      layer.style.transform = `translate3d(${clientX - offsetX}px, ${clientY - offsetY}px, 0)`
    }
    place(x, y)
    // Keep the transparent drag image mounted for browsers that only snapshot rendered nodes.
    const blank = document.createElement('canvas')
    blank.width = blank.height = 1
    blank.style.cssText = 'position:absolute;left:0;top:0;'
    layer.appendChild(blank)
    document.body.appendChild(layer)
    event.dataTransfer.setDragImage(blank, 0, 0)

    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    card.dataset.dragging = 'true'
    const cleanup = () => {
      controller.abort()
      delete card.dataset.dragging
      layer.remove()
    }
    dispose.current = cleanup

    const returnHome = () => {
      controller.abort()
      if (layer.hidden || !card.isConnected || reduced) {
        clear()
        return
      }
      // Match the current grip even if the list scrolled or the lift is still in progress.
      const home = card.getBoundingClientRect()
      const left = home.left + u * home.width - offsetX
      const top = home.top + v * home.height - offsetY
      const { scale, opacity } = getComputedStyle(copy)
      hint.style.opacity = '0'
      delete card.dataset.dragging

      const duration = 180
      const easing = 'cubic-bezier(.2, 0, 0, 1)'
      const slide = layer.animate([
        { transform: layer.style.transform },
        { transform: `translate3d(${left}px, ${top}px, 0)` },
      ], { duration, easing, fill: 'forwards' })
      copy.animate([
        { scale, opacity, easing },
        { scale: '1', opacity: .95, offset: .7 },
        { scale: '1', opacity: 0 },
      ], { duration, fill: 'forwards' })
      slide.onfinish = () => {
        if (dispose.current === cleanup) clear()
      }
    }

    const follow = (e: globalThis.DragEvent) => {
      layer.hidden = false
      place(e.clientX, e.clientY, e.target)
    }
    // Crossing a new element may emit dragenter without a dragover at that point.
    window.addEventListener('dragenter', follow, options)
    window.addEventListener('dragover', follow, options)
    window.addEventListener('dragleave', e => {
      if (!e.relatedTarget && (e.clientX <= 0 || e.clientY <= 0 ||
        e.clientX >= window.innerWidth || e.clientY >= window.innerHeight)) layer.hidden = true
    }, options)
    // Accept a local release so the browser doesn't delay dragend for its own snap-back.
    dashboard?.addEventListener('dragover', e => {
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
    }, options)
    window.addEventListener('drop', e => {
      if (!dashboard?.contains(e.target as Node)) {
        clear()
        return
      }
      e.preventDefault()
      returnHome()
    }, options)
    window.addEventListener('dragend', returnHome, options)
    window.addEventListener('blur', clear, { signal: controller.signal })
  }

  return { prepare, start }
}
