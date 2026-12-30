import type { mp4Index } from './mp4-index'
import type { PageIncident } from './cdn-mp4'
import { settleBufferIssue } from './mp4-buffer-error'
import { capturePresentation, reportObservedFailure, observePresentation, terminalEvidence } from './playback-observation'
import { observeProgressiveAuth } from './progressive-auth'

// Older workers don't intercept the public path. A separate capability
// handshake keeps the opt-in local to this element, with no registration,
// cache, activation or other service worker changes on the help page.
async function tutorialWorker() {
  try {
    const worker = navigator.serviceWorker
    const controller = worker?.controller
    if (!controller) return
    return await new Promise<ServiceWorkerContainer | undefined>(resolve => {
      const { port1, port2 } = new MessageChannel()
      const timer = setTimeout(() => finish(), 400)
      function finish(result?: ServiceWorkerContainer) {
        clearTimeout(timer)
        port1.close()
        resolve(result)
      }
      port1.onmessage = e => finish(e.data === 'tutorial-range-v1' && worker.controller === controller ? worker : undefined)
      try { controller.postMessage('tutorial-range-capability', [port2]) } catch { finish() }
    })
  } catch { return }
}

export function tutorialReader(video: HTMLVideoElement, revision: string) {
  const url = new URL('/api/help/tutorial/video', location.origin)
  url.searchParams.set('v', revision)
  const ctx = { videoId: 'help-tutorial-' + revision.slice(0, 12), quality: '2160p', fallback: false }
  const lifetime = new AbortController()
  const { signal } = lifetime
  const disposeObservation = observePresentation(video, ctx.videoId, 'policy')
  let stop: (() => void) | undefined
  let node: HTMLSourceElement | undefined
  let terminal = false
  let finishBufferIssue: (() => void) | undefined
  let cutoff = -Infinity
  type Index = Awaited<ReturnType<typeof mp4Index>>
  let index: Index | undefined
  const waiting = new Set<() => void>()
  const indexed = (movie: Index) => {
    if (signal.aborted || terminal || index) return
    index = movie
    for (const resume of waiting) resume()
    waiting.clear()
  }
  const seen = new Set<string>()
  const pending = new Set<() => void>()
  function reset() {
    for (const cancel of pending) cancel()
    pending.clear()
    cutoff = performance.timeOrigin + performance.now()
    waiting.clear()
  }
  function fail(status = 0, errorTarget: 'video' | 'source' = 'source') {
    if (signal.aborted || terminal || video.error?.code === 1) return
    reset()
    terminal = true
    const mediaErrorCode = video.error?.code
    const httpStatus = status >= 400 && status <= 599 ? status : undefined
    reportObservedFailure(video, { ...ctx, position: video.currentTime, errorTarget, httpStatus, mediaErrorCode,
      cause: mediaErrorCode === 3 ? 'decode' : status === 401 || status === 403 ? 'auth'
        : httpStatus ? 'unavailable' : mediaErrorCode === 2 ? 'network' : 'unknown', recovered: false })
  }
  function incident(detail: PageIncident) {
    if (signal.aborted || terminal || seen.has(detail.id)) return
    seen.add(detail.id)
    const first = { ...ctx, incidentId: detail.id, stage: 'mp4-range' as const,
      cause: detail.fault === 'auth' ? 'auth' : detail.fault && detail.fault !== 'integrity' ? 'network' : 'unavailable',
      integrityMismatch: detail.integrityMismatch === true || undefined,
      httpStatus: detail.status || undefined, rangeFault: detail.fault || undefined, rangeResultStatus: detail.result }
    reportObservedFailure(video, { ...first, position: video.currentTime, recovered: false })
    if (!detail.renewed || detail.integrityMismatch || detail.fault === 'integrity') {
      reset()
      terminal = true
    } else if (detail.result === 206 && detail.started > cutoff && !video.seeking && !video.error) {
      // The buffer exposed to JS can still be empty while the next page
      // arrives. Only count recovery after the last affected video sample
      // and subsequent uninterrupted presentation. A seek cancels proof.
      const arm = () => {
        if (!index || signal.aborted || terminal || video.seeking || video.error || detail.started <= cutoff ||
            typeof detail.start !== 'number' || typeof detail.end !== 'number' ||
            !Number.isSafeInteger(detail.start) || !Number.isSafeInteger(detail.end)) return
        const videoTrack = index.tracks[0]
        let last = -Infinity
        for (let n = 0; n < videoTrack.count; n++) {
          const pos = videoTrack.positions[n]
          if (pos > detail.end || pos + videoTrack.sizes[n] <= detail.start) continue
          last = Math.max(last, (videoTrack.dts[n] + videoTrack.cts[n] + videoTrack.offset) / videoTrack.scale)
        }
        if (!Number.isFinite(last) || video.currentTime > last) return
        const cancel = observeProgressiveAuth(video, first, () => pending.delete(cancel), last)
        pending.add(cancel)
      }
      if (index) arm()
      else if (waiting.size < 16) waiting.add(arm)
    }
  }
  video.addEventListener('seeking', reset, { signal })
  video.addEventListener('ended', reset, { signal })
  video.addEventListener('error', () => fail(0, 'video'), { signal })
  function native() {
    if (signal.aborted || terminal) return
    node = document.createElement('source')
    node.type = 'video/mp4'
    node.src = url.href
    node.addEventListener('error', () => {
      const entries = performance.getEntriesByName(url.href, 'resource')
      const status = entries.length === 1 ? (entries[0] as PerformanceResourceTiming).responseStatus : 0
      fail(status)
    }, { signal })
    video.appendChild(node)
  }

  async function install() {
    if (!window.isSecureContext || !globalThis.crypto?.subtle || typeof AbortSignal.any !== 'function' ||
        typeof AbortSignal.timeout !== 'function' || typeof crypto.randomUUID !== 'function') return native()
    const address = new URL(url)
    address.searchParams.set('_edge', '1')
    const probe = await fetch(address, { method: 'OPTIONS', cache: 'no-store', mode: 'same-origin',
      credentials: 'omit', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
    if (signal.aborted) return
    if (!probe.ok && probe.status !== 405) return fail(probe.status)
    if (probe.headers.get('X-Media-Plan') !== '1') return native()
    const nonce = crypto.randomUUID().replaceAll('-', '')
    address.searchParams.set('_mp4', nonce)
    const worker = await tutorialWorker()
    if (signal.aborted) return
    if (worker) {
      worker.addEventListener('message', event => {
        const item = event.data
        if (event.source !== worker.controller || item?.attachment !== nonce) return
        if (!index && item.kind === 'tutorial-index-v1' && item.index instanceof Uint8Array &&
            item.index.length <= 512 * 1024 + 16 && Number.isSafeInteger(item.size)) {
          void import('./mp4-index').then(({ mp4Index }) => mp4Index(item.size, async (a, b) => {
            if (a < 0 || b > item.index.length) throw new RangeError('No sample table')
            return item.index.subarray(a, b)
          })).then(indexed).catch(() => { /* unknown timeline: retain only the first fault */ })
          return
        }
        if (item.kind !== 'media-range-v1' || !/^[a-f0-9-]{36}$/.test(item.id) || !Number.isInteger(item.status) || !Number.isInteger(item.result)) return
        incident(item)
      }, { signal })
      video.src = address.href
      return
    }
    if (typeof MediaSource === 'undefined' || typeof MediaSource.isTypeSupported !== 'function') return native()
    const { attachCdnMp4 } = await import('./cdn-mp4')
    if (signal.aborted) return
    stop = attachCdnMp4(video, address.href, {
      ready: async () => {}, native, fault: incident,
      refused: (status, source, issue) => {
        if (issue && !status) {
          if (terminal || signal.aborted) return
          terminal = true
          reset()
          const evidence = terminalEvidence(video, ctx.videoId)
          const presentation = capturePresentation(video, ctx.videoId)
          if (!video.paused) video.pause()
          finishBufferIssue = settleBufferIssue(video, issue, diagnosis => {
            reportObservedFailure(video, { ...ctx, ...evidence, ...diagnosis, recovered: false }, presentation)
          })
          return
        }
        fail(status)
        // Native tutorial controls have no application error overlay. Revoking
        // a blob URL alone leaves a bound element waiting at the last good
        // byte forever. Signal the confirmed delivery failure on this same
        // MediaSource only, after the original incident has been retained.
        if (source?.readyState === 'open') {
          try { source.endOfStream('network') } catch { video.pause() }
        }
      },
      indexed: movie => { if (!('pair' in movie)) indexed(movie) },
    })
  }
  void install().catch(() => fail())
  return () => {
    finishBufferIssue?.()
    lifetime.abort()
    stop?.()
    reset()
    node?.remove()
    disposeObservation()
  }
}
