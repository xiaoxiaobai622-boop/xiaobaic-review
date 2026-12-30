import { reportPlaybackFailure, type PlaybackFailureEvent } from './playback-telemetry'
import { presentedTier, validSize } from './presentation-quality'

export type Selection = 'default' | 'explicit' | 'policy' | 'comparison' | 'quick-preview'
export type PlaybackSelection = Selection | { readonly current: Selection }
type Observation = {
  id: string
  selection?: PlaybackSelection
  frame?: { width: number; height: number }
}
const observed = new WeakMap<HTMLVideoElement, Observation>()

// A passive, one-shot rVFC per installed source / size change. Do not infer
// presentation from metadata, decoded frame counts, a 206, or playback time.
// No pixels or URL are read. No action here drives the media element.
export function observePresentation(video: HTMLVideoElement, id: string, selection?: PlaybackSelection) {
  const record: Observation = { id, selection }
  observed.set(video, record)
  let epoch = 0
  let handle: number | undefined
  const clear = () => {
    epoch++
    record.frame = undefined
    try {
      if (handle !== undefined) video.cancelVideoFrameCallback?.(handle)
    } catch { /* a stale measurement cannot outlive the epoch */ }
    handle = undefined
  }
  const arm = () => {
    clear()
    if (!video.requestVideoFrameCallback) return
    const current = epoch
    try {
      handle = video.requestVideoFrameCallback((_now, meta) => {
        if (current !== epoch || observed.get(video) !== record) return
        handle = undefined
        if (validSize(meta.width) && validSize(meta.height) && Number.isFinite(meta.mediaTime)) {
          record.frame = { width: meta.width, height: meta.height }
        }
      })
    } catch { /* no presentation evidence on this platform */ }
  }
  video.addEventListener('emptied', clear)
  video.addEventListener('loadstart', arm)
  video.addEventListener('resize', arm)
  arm()
  return () => {
    clear()
    video.removeEventListener('emptied', clear)
    video.removeEventListener('loadstart', arm)
    video.removeEventListener('resize', arm)
    if (observed.get(video) === record) observed.delete(video)
  }
}

// One per terminal event, before the source is detached. The media clock
// is distinct from the PTS of the last picture. A default zero on an empty
// element is not a confirmed position; never borrow another video's clock.
export function terminalEvidence(video: HTMLVideoElement | null, videoId?: string, lastPosition?: number) {
  const record = video ? observed.get(video) : undefined
  const presented = record && record.id === videoId && record.frame
  const time = video?.currentTime
  const position = typeof time === 'number' && Number.isFinite(time) && (time > 0 || (time === 0 && presented))
    ? time : typeof lastPosition === 'number' && Number.isFinite(lastPosition) && lastPosition > 0
      ? lastPosition : undefined
  return {
    incidentId: globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(36).slice(2),
    position,
  }
}

// Capture only presentation facts, never a reference to a different
// installation's frame, mutable selection ref or the element itself.
export function capturePresentation(video: HTMLVideoElement | null, videoId?: string | null) {
  const source = video ? observed.get(video) : undefined
  const record = source && source.id === videoId ? source : undefined
  const frame = record?.frame
  const selection = record?.selection
  return {
    actualQuality: presentedTier(frame?.width, frame?.height),
    selection: typeof selection === 'string' ? selection : selection?.current,
    presentedWidth: frame?.width, presentedHeight: frame?.height,
  }
}

export function reportObservedFailure(video: HTMLVideoElement | null, event: PlaybackFailureEvent,
  presentation = capturePresentation(video, event.videoId)) {
  const requestedQuality = event.quality
  const measured = {
    ...event, ...presentation, requestedQuality, quality: presentation.actualQuality,
    protocol: requestedQuality === 'hls' ? 'hls' : 'progressive',
  }
  reportPlaybackFailure(measured)
}
