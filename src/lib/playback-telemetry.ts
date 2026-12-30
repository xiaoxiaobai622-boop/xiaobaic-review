export interface PlaybackFailureEvent {
  incidentId?: string
  stage?: 'mp4-control' | 'mp4-range' | 'mp4-append' | 'mp4-remove'
  bufferSignal?: 'error' | 'abort' | 'exception'
  probeStatus?: number
  position?: number
  presentationEnd?: number
  verifiedThrough?: number
  cause: string
  errorTarget?: 'source' | 'video'
  httpStatus?: number
  mediaErrorCode?: number
  hlsErrorType?: string
  hlsErrorDetails?: string
  videoId?: string | null
  projectId?: string
  quality?: string
  sourceQuality?: boolean
  recovered?: boolean
  fallback?: boolean
}

/**
 * Best-effort failure counter. sendBeacon keeps this off the playback path and
 * survives the page being closed right after the error. The payload has no
 * token, URL or account data: video/project ids and the classification only.
 */
function submit(payload: Blob) {
  try {
    if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon('/api/playback/failure', payload)) return
  } catch {
    // A rejected beacon was not queued. Submit it once using the same endpoint.
  }
  if (typeof fetch === 'function') {
    void fetch('/api/playback/failure', { method: 'POST', body: payload, keepalive: true }).catch(() => {})
  }
}

// Browsers may accept a beacon into a queue while offline and then drop it.
// Hold a small number of already-sanitized, correlated reports in this page
// only. Never persist requests, media, URL strings or credentials.
const pending = new Map<string, { payload: Blob; expires: number }>()
let expiry: ReturnType<typeof setTimeout> | undefined
function flush() {
  clearTimeout(expiry)
  const now = performance.now()
  const online = navigator.onLine !== false
  for (const [id, item] of pending) {
    if (now >= item.expires || online) {
      pending.delete(id)
      if (now < item.expires) submit(item.payload)
    }
  }
  const next = pending.values().next().value
  if (next) expiry = setTimeout(flush, Math.max(1, Math.ceil(next.expires - now)))
  else window.removeEventListener('online', flush)
}

export function reportPlaybackFailure(event: PlaybackFailureEvent): void {
  if (typeof navigator === 'undefined') return
  const payload = new Blob([JSON.stringify(event)], { type: 'application/json' })
  if (typeof window !== 'undefined' && navigator.onLine === false && event.incidentId &&
      /^[a-zA-Z0-9_-]{1,64}$/.test(event.incidentId) && payload.size <= 2048) {
    const id = event.incidentId + (event.recovered ? ':recovery' : ':first')
    if (pending.has(id)) return
    if (pending.size >= 16) {
      const oldest = pending.keys().next().value
      if (oldest !== undefined) pending.delete(oldest)
    }
    pending.set(id, { payload, expires: performance.now() + 60000 })
    window.addEventListener('online', flush)
    flush()
    return
  }
  submit(payload)
}
