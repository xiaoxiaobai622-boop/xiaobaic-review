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

export function reportObservedFailure(video: HTMLVideoElement | null, event: PlaybackFailureEvent) {
  const source = video ? observed.get(video) : undefined
  const record = source && source.id === event.videoId ? source : undefined
  const frame = record?.frame
  const selection = record?.selection
  const requestedQuality = event.quality
  const actualQuality = presentedTier(frame?.width, frame?.height)
  const measured = {
    ...event, requestedQuality, actualQuality, quality: actualQuality,
    protocol: requestedQuality === 'hls' ? 'hls' : 'progressive',
    selection: typeof selection === 'string' ? selection : selection?.current,
    presentedWidth: frame?.width, presentedHeight: frame?.height,
  }
  reportPlaybackFailure(measured)
}
