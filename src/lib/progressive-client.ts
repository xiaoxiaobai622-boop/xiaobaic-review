import type { BufferIssue } from './mp4-buffer-error'
import type { ConfirmRange, VideoImpact } from './mp4-impact'
import type { PageIncident, RangeNotice } from './cdn-mp4'
import { reportObservedFailure } from './playback-observation'
import { observeProgressiveAuth } from './progressive-auth'
import { contentAddress, progressiveAccess, type ProgressiveContext } from './progressive-access'

// One opaque URL per installation. No media status probes, source mutation,
// load(), play(), seek or pause is needed to renew a viable stream.
export function attachProgressive(
  video: HTMLVideoElement, source: string, context: ProgressiveContext,
  renew: () => Promise<string | boolean>, refused: (status: number, reported: boolean, issue?: BufferIssue) => void,
  exactPreview = false,
) {
  const url = contentAddress(source)
  if (!url) return
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('')
  url.searchParams.set('_mp4', nonce)
  if (exactPreview) url.searchParams.set('_exact', '1')
  const seen = new Set<string>()
  const stop = new Set<() => void>()
  let lastStatus: number | undefined
  let closed = false
  let terminalIncident = false
  let stopReader: (() => void) | undefined
  let bufferEnd = 0
  const ranges = new Set<() => void>()
  const discontinuities = ['seeking', 'seeked', 'emptied', 'abort', 'error', 'ended'] as const
  let cutoff = -Infinity
  const notices = new Map<string, { detail: RangeNotice; position?: number }>()
  const currentRequest = (start: number) => !video.seeking && (cutoff === -Infinity || start > performance.timeOrigin + cutoff)
  const mediaPosition = () => Number.isFinite(video.currentTime) && video.currentTime > 0 ? video.currentTime : undefined
  const noticed = (detail: RangeNotice) => {
    if (closed || notices.size >= 16 || seen.has(detail.id) || notices.has(detail.id)) return
    const position = currentRequest(detail.started) ? mediaPosition() : undefined
    notices.set(detail.id, { detail, position })
  }
  const discardRanges = () => {
    // Resource timing can arrive after a seek has already completed. Compare
    // the request's start (same performance timeline), not its response time.
    cutoff = performance.now()
    bufferEnd = 0
    for (const cancel of ranges) cancel()
    ranges.clear()
  }
  const halt = () => {
    terminalIncident = true
    discardRanges()
    for (const cancel of stop) cancel()
    stop.clear()
  }
  const buffer = () => {
    const b = video.buffered
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= video.currentTime && video.currentTime <= b.end(i)) bufferEnd = b.end(i)
    }
  }
  function first(incidentId: string, status: number, cause: 'network' | 'auth' | 'unavailable' = 'auth',
    stage: 'mp4-control' | 'mp4-range' = 'mp4-range', rangeFault?: string, rangeResultStatus?: number, integrityMismatch?: boolean,
    at?: { position?: number }) {
    const event = { ...context, cause, incidentId, stage, rangeFault, rangeResultStatus, integrityMismatch, httpStatus: status || undefined,
      sourceQuality: context.quality === 'source', fallback: false }
    reportObservedFailure(video, { ...event, position: at ? at.position : video.currentTime, recovered: false })
    return (impact?: VideoImpact) => {
      if (closed || terminalIncident) return
      // A confirmed control exchange needs continuous presentation *after*
      // revalidation. A rejected media interval also has to cross the edge
      // of the old buffer. Cached frames alone cannot prove new bytes played.
      const after = stage === 'mp4-control' ? video.currentTime : impact?.last ?? bufferEnd
      const active = stage === 'mp4-control' ? stop : ranges
      const cancel = observeProgressiveAuth(video, event, () => active.delete(cancel), after, impact)
      active.add(cancel)
    }
  }
  const read = (entries: PerformanceEntry[]) => {
    for (const item of entries) {
      if (closed || item.name !== url.href) continue
      const result = item as PerformanceResourceTiming
      if (result.initiatorType === 'fetch') continue
      // Edge can expose Server-Timing but omit responseStatus on rejected
      // media. Resolve this entry's outcome before dispatching its first fault.
      const timings = result.serverTiming || []
      const denied = timings.find(t => t.name === 'mp4denied' && /^[45]\d\d$/.test(t.description))
      const outcome = denied ? Number(denied.description) : result.responseStatus || undefined
      if (outcome && outcome >= 400) lastStatus = outcome
      for (const timing of timings) {
        if (timing.name === 'mp4lease' && !lastStatus) {
          const proof = /^([a-f0-9]{16})-([0-9]+)-([0-9]+)$/.exec(timing.description)
          if (proof) access.receipt(Math.trunc(performance.timeOrigin + result.startTime), proof[1],
            Number(proof[2]), Number(proof[3]))
        }
        const network = timing.name === 'mp4net'
        if (!network && timing.name !== 'mp4auth') continue
        const match = network
          ? /^(http|reset|truncated|timeout)-(0|206|408|500|502|503|504)-([a-f0-9-]{36})$/.exec(timing.description)
          : /^(auth)-(401|403)-([a-f0-9-]{36})$/.exec('auth-' + timing.description)
        if (!match || seen.has(match[3])) continue
        seen.add(match[3])
        const delivered = first(match[3], Number(match[2]), network ? 'network' : 'auth',
          'mp4-range', match[1], outcome)
        if (timings.some(t => t.name === 'mp4renew') && !lastStatus) {
          // Keep the first incident even if this range was skipped. A seek
          // is neither evidence of recovery nor a terminal media failure.
          const current = cutoff === -Infinity || result.startTime > cutoff
          if (current && !video.seeking && !video.error) delivered()
        } else halt()
      }
    }
  }
  // Worker's messages carry only the attachment nonce and incident facts.
  // The URL and its signature never enter the playback telemetry payload.
  let worker: ServiceWorkerContainer | undefined
  try { worker = navigator.serviceWorker } catch { /* Restricted storage policy. */ }
  const consumeWitness = (item: PageIncident, confirm: ConfirmRange) => {
    void import('./mp4-witness').then(({ workerImpact }) => {
      if (closed || terminalIncident) return
      const proof = workerImpact(item)
      if (proof) confirm(proof)
    }).catch(() => { /* No sample evidence. Preserve only the original failure. */ })
  }
  const onRange = (event: MessageEvent) => {
    const item = event.data
    if (closed || !worker?.controller || event.source !== worker.controller || !item ||
        item.attachment !== nonce || !/^[a-f0-9-]{36}$/.test(item.id) || seen.has(item.id) ||
        !Number.isInteger(item.status)) return
    if (item.kind === 'media-range-notice-v1') {
      if (Number.isFinite(item.started) && ['plan', 'http', 'reset', 'timeout', 'truncated', 'auth'].includes(item.fault)) noticed(item)
      return
    }
    if (item.kind !== 'media-range-v1' || !Number.isInteger(item.result)) return
    const confirm = handleRange(item)
    if (confirm) consumeWitness(item, confirm)
  }
  function handleRange(item: PageIncident): ConfirmRange | undefined {
    if (closed || seen.has(item.id)) return
    seen.add(item.id)
    const cause = item.fault === 'auth' ? 'auth' : item.fault && item.fault !== 'integrity' ? 'network' : 'unavailable'
    // A late result must not relabel the seek destination as the failure time.
    // Older workers send no early notice. Leave the position unknown on a cut.
    const at = notices.get(item.id) ?? { position: currentRequest(item.started) && !item.cancelled ? mediaPosition() : undefined }
    notices.delete(item.id)
    const delivered = first(item.id, item.status, cause, 'mp4-range', item.fault || undefined, item.cancelled ? undefined : item.result,
      item.integrityMismatch === true || undefined, at)
    if (item.cancelled) return
    if (!item.renewed || item.integrityMismatch || item.fault === 'integrity') {
      lastStatus = item.result
      halt()
      return
    }
    const valid = () => !closed && !terminalIncident && !video.error && currentRequest(item.started)
    if (item.result === 206 && valid()) return impact => {
      // A seek may have completed while the replacement was being checked,
      // or between reading a page and appending its final fragment.
      if (valid() && video.currentTime <= impact.last) delivered(impact)
    }
  }
  worker?.addEventListener('message', onRange)
  const observer = typeof PerformanceObserver === 'undefined' ? null :
    new PerformanceObserver(list => read(list.getEntries()))
  observer?.observe({ entryTypes: ['resource'] })
  for (const name of discontinuities) video.addEventListener(name, discardRanges)
  video.addEventListener('progress', buffer)
  video.addEventListener('timeupdate', buffer)
  const terminate = (status: number, reported: boolean, issue?: BufferIssue) => {
    halt()
    refused(status, reported, issue)
  }
  const access = progressiveAccess(url, video, context, {
    renew, refused: terminate,
    install: (href, pageReader) => {
      const native = () => { if (!closed) video.src = href }
      if (!pageReader) { native(); return }
      void import('./cdn-mp4').then(({ attachCdnMp4 }) => {
        if (closed) return
        stopReader = attachCdnMp4(video, href, {
          ready: () => access.ready(), native, noticed, fault: handleRange,
          refused: (status, _source, issue) => { if (!closed) terminate(status, terminalIncident, issue) },
        })
      }).catch(() => { if (!closed) terminate(0, false) })
    },
    incident: (cause, status) => first(crypto.randomUUID(), status, cause, 'mp4-control'),
  })
  return {
    status() {
      read(observer?.takeRecords() || [])
      read(performance.getEntriesByName(url.href, 'resource'))
      return { httpStatus: lastStatus, reported: terminalIncident }
    },
    close() {
      // A detached reader may never report the outcome. Keep its known
      // first error exactly once, with no invented result or recovery.
      for (const { detail } of notices.values()) {
        handleRange({ ...detail, cancelled: true, renewed: false, result: 0 })
      }
      notices.clear()
      closed = true
      access.close()
      stopReader?.()
      worker?.removeEventListener('message', onRange)
      try { worker?.controller?.postMessage({ kind: 'release-video-index', attachment: nonce }) } catch { /* Closed worker. */ }
      observer?.disconnect()
      for (const name of discontinuities) video.removeEventListener(name, discardRanges)
      discardRanges()
      video.removeEventListener('progress', buffer)
      video.removeEventListener('timeupdate', buffer)
      for (const cancel of stop) cancel()
      stop.clear()
    },
  }
}
