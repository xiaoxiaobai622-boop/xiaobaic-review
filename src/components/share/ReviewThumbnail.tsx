'use client'

import Image, { type ImageProps } from 'next/image'
import { useEffect, useRef, useState } from 'react'

type Listener = (url: string) => void
type Ticket = { subscribe: (listener: Listener) => () => void, failed: (url: string) => void }
export type ThumbnailSource = string | Ticket
type Mint = (videoId: string, signal: AbortSignal) => Promise<string>
const FAILURE_COOLDOWN = 60_000
const MAX_ACTIVE = 4

// One pool per verified share, never shared across visitors or stored on disk.
// A hidden rail, a replaced catalog and a video change do not start a grid sweep.
export function shareThumbnails(mint: Mint) {
  const tickets = new Map<string, Ticket>()
  const queue = new Set<() => void>()
  let active = 0

  function pump() {
    while (active < MAX_ACTIVE && queue.size) {
      const next = queue.values().next().value!
      queue.delete(next)
      next()
    }
  }

  return (video: { id: string, version?: number, thumbnailPath: string }) => {
    const key = JSON.stringify([video.id, video.version, video.thumbnailPath])
    const existing = tickets.get(key)
    if (existing) return existing

    const listeners = new Set<Listener>()
    let pending: AbortController | undefined
    let url = ''
    let expires = 0

    function publish(next: string) {
      url = next
      expires = Date.now() + (next ? 600_000 : FAILURE_COOLDOWN)
      for (const listener of listeners) listener(next)
    }

    function start() {
      if (!listeners.size || pending) return
      active++
      const controller = new AbortController()
      pending = controller
      const timer = setTimeout(() => controller.abort(), 10_000)
      void mint(video.id, controller.signal).then(token => {
        if (pending === controller && listeners.size) {
          publish(token && !controller.signal.aborted ? '/api/content/' + token : '')
        }
      }).catch(() => {
        if (pending === controller && listeners.size) publish('')
      }).finally(() => {
        clearTimeout(timer)
        active--
        if (pending === controller) pending = undefined
        pump()
      })
    }

    const ticket: Ticket = {
      subscribe(listener) {
        listeners.add(listener)
        if (Date.now() < expires) listener(url)
        else if (!pending) {
          queue.add(start)
          pump()
        }
        return () => {
          listeners.delete(listener)
          if (listeners.size) return
          queue.delete(start)
          pending?.abort()
          pending = undefined
        }
      },
      failed(src) {
        if (url === src) publish('')
      },
    }
    tickets.set(key, ticket)
    return ticket
  }
}

type Props = Omit<ImageProps, 'src'> & { src: ThumbnailSource }

export function ReviewThumbnail({ src, alt, ...props }: Props) {
  if (typeof src === 'string') return <Image {...props} src={src} alt={alt} />
  return <LazyThumbnail {...props} ticket={src} alt={alt} />
}

function LazyThumbnail({ ticket, alt, ...props }: Omit<Props, 'src'> & { ticket: Ticket }) {
  const holder = useRef<HTMLSpanElement>(null)
  const [loaded, setLoaded] = useState<{ ticket: Ticket, url: string }>()
  const url = loaded?.ticket === ticket ? loaded.url : undefined

  useEffect(() => {
    let unsubscribe: (() => void) | undefined
    let disposed = false
    const request = () => {
      if (disposed || unsubscribe) return
      unsubscribe = ticket.subscribe(next => setLoaded({ ticket, url: next }))
    }
    let observer: IntersectionObserver | undefined
    if (holder.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer?.disconnect()
          request()
        }
      }, { rootMargin: '100px' })
      observer.observe(holder.current)
    } else request()
    return () => {
      disposed = true
      observer?.disconnect()
      unsubscribe?.()
    }
  }, [ticket])

  if (!url) return <span ref={holder} aria-hidden="true" className="absolute inset-0 bg-muted" />
  // Only the image element reads /api/content. Never probe and replay a
  // failed redirect (network errors, CORS and TLS are opaque to the page).
  return <Image {...props} src={url} alt={alt} onError={() => ticket.failed(url)} />
}
