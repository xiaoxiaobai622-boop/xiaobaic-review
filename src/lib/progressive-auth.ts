import { presentedSample, type VideoImpact } from './mp4-impact'
import type { PlaybackFailureEvent } from './playback-telemetry'
import { reportObservedFailure } from './playback-observation'

// Called only once the affected control or media request is authorized.
// A reply or a single "playing" event never establishes recovery.
export function observeProgressiveAuth(
  video: HTMLVideoElement, event: PlaybackFailureEvent, done: () => void, after = -1, impact?: VideoImpact,
) {
  if (!video.requestVideoFrameCallback) return () => {}
  let previous = -1, wall = 0, first = 0, start = 0, count = 0
  let cancelled = false, witnessed = !impact
  // Keep a separate media timeline even while playing the previous buffer.
  // A missing seeking event must not turn a jump over the affected interval
  // into a new proof one second later. Control-only checks have no byte span.
  let cursor = video.currentTime
  const observe = (now: number, metadata: VideoFrameCallbackMetadata) => {
    if (cancelled || video.error) return
    const t = metadata.mediaTime
    if (event.stage === 'mp4-range') {
      const step = t - cursor
      if (video.seeking || step > 0.4 * Math.max(1, video.playbackRate) || step < -0.25) {
        done()
        return
      }
      cursor = t
    }
    const playing = !video.paused && !video.seeking && Math.abs(t - video.currentTime) < 0.25
    if (impact && !witnessed) {
      if (playing && presentedSample(impact, t)) witnessed = true
      else if (t > impact.last + 1e-6) { done(); return }
    }
    const valid = witnessed && t >= after && playing
    if (!valid || now - wall > 500 || t <= previous || t - previous > 0.4 * Math.max(1, video.playbackRate)) count = 0
    if (valid) {
      if (!count++) { first = now; start = t }
      wall = now
      previous = t
      if (count >= 6 && now - first >= 900 && t - start >= 1) {
        reportObservedFailure(video, { ...event, position: video.currentTime, recovered: true })
        done()
        return
      }
    }
    frame = video.requestVideoFrameCallback(observe)
  }
  let frame = video.requestVideoFrameCallback(observe)
  return () => {
    cancelled = true
    video.cancelVideoFrameCallback(frame)
  }
}
