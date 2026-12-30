import { onPlaybackRetirement } from './share-playback-handoff'
import { hasMediaReader } from './media-reader'
import type { StreamKind } from './hls-lease'

type Quality = Exclude<StreamKind, 'hls'>
export type ProgressiveContext = { videoId: string; projectId?: string; quality: Quality }
type Lease = {
  renew: () => Promise<string | boolean>
  install: (url: string, pageReader: boolean) => void
  refused: (status: number, reported: boolean) => void
  incident: (cause: 'auth' | 'network', status: number) => () => void
}
class GrantError extends Error {
  constructor(readonly status: number, readonly missing = false, readonly retryAfter = 0) {
    super('Playback grant unavailable')
  }
}

export function contentAddress(source: string) {
  const url = new URL(source, location.href)
  if (url.origin === location.origin && /^\/api\/content\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname) &&
      !url.search && !url.hash) return url
}

// Validate before attaching the native element. A live grant can slide the
// idle TTL, never the absolute limit. Only the existing authenticated mint
// can replace an expired grant, including after a long pause.
export function progressiveAccess(
  address: URL, video: HTMLVideoElement, context: ProgressiveContext, lease: Lease,
) {
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let due = Infinity, expires = 0, absolute = Infinity
  let inFlight: Promise<void> | undefined
  let busy = false, installed = false
  let current = address.pathname
  let generation = ''
  let holder: string | null = null
  let retired: string | null = null
  let cdn = false
  let lastGrant = -Infinity
  let unavailable: { status: number; confirm: () => void; rechecked: boolean } | undefined

  function schedule() {
    clearTimeout(timer)
    if (!signal.aborted && !video.ended) timer = setTimeout(wake, Math.max(1, due - Date.now()))
  }

  function valid(sent: number, remaining: number, hard: number) {
    absolute = sent + hard
    expires = Math.min(sent + remaining, absolute)
    due = expires - Math.min(60_000, Math.ceil(remaining * 0.5))
  }

  const control = async (action: 'open' | 'active' | 'rotate', credential?: string) => {
    const sent = Date.now()
    const response = await fetch(address.href, {
      method: 'POST', cache: 'no-store', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: {
        'X-Playback-Control': action, 'X-Playback-Video': context.videoId,
        'X-Playback-Quality': context.quality,
        ...(context.projectId ? { 'X-Playback-Project': context.projectId } : {}),
        ...(credential ? { Authorization: 'Bearer ' + credential } : {}),
      },
    })
    const h = response.headers
    if (response.status !== 204) {
      const retry = h.get('Retry-After') || '0'
      const after = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
      throw new GrantError(response.status, response.status === 403 && h.get('X-Playback-Error') === 'MP4_GRANT_MISSING',
        Math.max(0, after || 0))
    }
    const delivery = h.get('X-Playback-Delivery')
    if (delivery && delivery !== 'cdn-v1') throw new GrantError(409)
    if (installed && cdn !== (delivery === 'cdn-v1')) throw new GrantError(409)
    cdn = delivery === 'cdn-v1'
    const remaining = Number(h.get('X-Playback-Remaining'))
    const hard = Number(h.get('X-Playback-Absolute'))
    const next = h.get('X-Playback-Generation')
    if (h.get('X-Playback-Video') !== context.videoId || h.get('X-Playback-Quality') !== context.quality ||
        (context.projectId && h.get('X-Playback-Project') !== context.projectId) ||
        !Number.isSafeInteger(remaining) || !Number.isSafeInteger(hard) || remaining <= 0 || hard <= 0 ||
        !next || (action === 'active' && next !== generation) || (action === 'rotate' && next === generation)) {
      throw new GrantError(409)
    }
    generation = next
    holder = h.get('X-Playback-Holder')
    if (holder !== retired) retired = null
    // Until the browser returns the new cookie, a Set-Cookie response alone
    // cannot establish which grant the next native Range will carry.
    if (action !== 'rotate') valid(sent, remaining, hard)
  }

  const acquire = async () => {
    if (signal.aborted || (!retired && performance.now() - lastGrant < 5000)) throw new GrantError(403)
    lastGrant = performance.now()
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      const next = await Promise.race([lease.renew(), new Promise<false>(resolve => {
        timeout = setTimeout(() => resolve(false), 8000)
      })])
      const fresh = typeof next === 'string' ? contentAddress(next) : undefined
      if (!fresh || signal.aborted || current === fresh.pathname || address.pathname === fresh.pathname) throw new GrantError(403)
      if (!installed) {
        address.pathname = fresh.pathname
        await control('open')
      } else {
        await control('rotate', fresh.pathname.split('/').pop())
        await control('active')
      }
      current = fresh.pathname
    } finally { clearTimeout(timeout) }
  }

  const check = async () => {
    if (busy || signal.aborted) return
    busy = true
    clearTimeout(timer)
    let auth: (() => void) | undefined
    // Do not allow a stalled control call to carry playback past the last
    // proven absolute deadline. No timer grants rights to a media request.
    if (installed && absolute > Date.now() && absolute - Date.now() <= 30_000) {
      deadline = setTimeout(() => {
        if (!signal.aborted && Date.now() >= absolute) lease.refused(403, false)
      }, absolute - Date.now())
    }
    try {
      if (installed && (retired || (absolute - Date.now() <= 60_000 && !unavailable))) {
        await acquire()
      } else {
        try {
          await control(installed ? 'active' : 'open')
        } catch (error) {
          if (!(error instanceof GrantError) || !error.missing || signal.aborted) throw error
          auth = lease.incident('auth', error.status)
          await acquire()
        }
        if (!auth && (absolute - Date.now() <= 60_000 || due <= Date.now())) await acquire()
      }
      if (signal.aborted) return
      if (due <= Date.now()) throw new GrantError(403)
      if (!installed) {
        let pageReader = false
        if (cdn) {
          const controlled = await hasMediaReader()
          if (signal.aborted) return
          if (due <= Date.now()) await control('active')
          if (signal.aborted) return
          if (controlled) address.searchParams.set('_edge', '1')
          else pageReader = window.isSecureContext && typeof MediaSource !== 'undefined' &&
            typeof MediaSource.isTypeSupported === 'function' && !!globalThis.crypto?.subtle &&
            typeof AbortSignal.any === 'function' && typeof AbortSignal.timeout === 'function' &&
            MediaSource.isTypeSupported('video/mp4; codecs="avc1.42c028"')
        }
        installed = true
        lease.install(address.href, pageReader)
      }
      auth?.()
      unavailable?.confirm()
      unavailable = undefined
      schedule()
    } catch (error) {
      if (signal.aborted) return
      const status = error instanceof GrantError ? error.status : 0
      const transient = !status || status === 408 || status === 429 || status >= 500
      // A control outage does not invalidate an existing grant. Allow one
      // bounded validation before the confirmed deadline. A normal media
      // GET can confirm a sliding renewal as well. Never replay media here.
      if (transient && installed && !auth && Date.now() < expires) {
        const left = expires - Date.now()
        if (!unavailable) {
          const after = error instanceof GrantError ? error.retryAfter : 0
          unavailable = { status, confirm: lease.incident('network', status), rechecked: false }
          due = Math.min(expires, Date.now() + Math.max(after, Math.min(5000, Math.ceil(left / 2))))
        } else {
          unavailable.rechecked = true
          due = expires
        }
        schedule()
        return
      }
      lease.refused(status, !!auth || (transient && !!unavailable))
    } finally { clearTimeout(deadline); busy = false }
  }

  function wake() {
    if (signal.aborted || !installed || busy || video.ended) return
    if (Date.now() < due) { schedule(); return }
    if (unavailable && (unavailable.rechecked || Date.now() >= expires)) {
      lease.refused(unavailable.status, true)
      return
    }
    inFlight = check().finally(() => { inFlight = undefined })
  }

  // A share bearer can rotate much sooner than the four-hour video
  // credential. Only the player that used the retired session acts. Join
  // any pending rotation and drop its late notification after a handoff.
  const unsubscribe = onPlaybackRetirement(previous => {
    if (!holder || previous !== holder || retired || signal.aborted) return
    retired = previous
    const replace = () => {
      if (signal.aborted || retired !== previous || !installed) return
      due = 0
      wake()
    }
    if (inFlight) void inFlight.then(replace)
    else replace()
  })
  const onWake = () => { if (document.visibilityState === 'visible') wake() }
  video.addEventListener('play', wake)
  video.addEventListener('seeking', wake)
  document.addEventListener('visibilitychange', onWake)
  inFlight = check().finally(() => { inFlight = undefined })
  return {
    // A visibility/play wake and the page's next Range can race after
    // suspension. Join the existing check before asking for fresh bytes.
    async ready() {
      if (!busy && Date.now() >= due) wake()
      await inFlight
      signal.throwIfAborted()
      if (Date.now() >= expires) throw new GrantError(403)
    },
    // Measured from the start of the native request, not from completion
    // of a slow transfer. Ignore stale responses crossing a grant change.
    receipt(sent: number, key: string, remaining: number, hard: number) {
      if (signal.aborted || !installed || busy || key !== generation || !Number.isSafeInteger(remaining) ||
          !Number.isSafeInteger(hard) || remaining <= 0 || hard <= 0 || sent + remaining <= expires ||
          sent + hard > absolute + 1000 || Date.now() >= absolute - 60_000) return
      // Do not postpone the planned policy check simply because bytes
      // arrived. A receipt only moves the rescue deadline on a live grant.
      const previousDue = due
      valid(sent, remaining, hard)
      if (!unavailable) due = Math.min(previousDue, due)
      unavailable?.confirm()
      unavailable = undefined
      schedule()
    },
    close() {
      unsubscribe()
      controller.abort()
      clearTimeout(deadline)
      clearTimeout(timer)
      video.removeEventListener('play', wake)
      video.removeEventListener('seeking', wake)
      document.removeEventListener('visibilitychange', onWake)
    },
  }
}
