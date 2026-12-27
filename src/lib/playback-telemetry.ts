export interface PlaybackFailureEvent {
  incidentId?: string
  stage?: 'mp4-control' | 'mp4-range'
  probeStatus?: number
  position?: number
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
export function reportPlaybackFailure(event: PlaybackFailureEvent): void {
  if (typeof navigator === 'undefined') return
  const payload = new Blob([JSON.stringify(event)], { type: 'application/json' })
  try {
    if (typeof navigator.sendBeacon === 'function' && navigator.sendBeacon('/api/playback/failure', payload)) return
  } catch {
    // A rejected beacon was not queued. Submit it once using the same endpoint.
  }
  if (typeof fetch === 'function') {
    void fetch('/api/playback/failure', { method: 'POST', body: payload, keepalive: true }).catch(() => {})
  }
}
