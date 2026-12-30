function normalizeFrameTime(seconds: number, fps: number) {
  if (!(fps > 0) || !Number.isFinite(fps) || !Number.isFinite(seconds) || seconds < 0) return seconds
  const next = (Math.floor(seconds * fps) + 1) / fps
  const micros = next * 1e6
  // Correct floating point multiplication at integral microseconds before floor.
  const truncated = Math.floor(micros + Number.EPSILON * Math.max(1, micros) * 2)
  return seconds === truncated / 1e6 ? next : seconds
}

/** Step from the displayed PTS, not the independently advancing audio clock.
 * Seek a quarter-frame inside the destination to survive timestamp rounding.
 * Only explicit, paused frame commands use this offset. */
export function stepTarget(current: number, presented: number | null, fps: number, duration: number, forward: boolean,
  anchor: number | null = null) {
  if (!(fps > 0) || !Number.isFinite(fps) || !Number.isFinite(current)) return current
  const period = 1 / fps
  const recent = presented !== null && Number.isFinite(presented) && Math.abs(presented - current) < 1.5 * period
  // A paused seek does not guarantee another rVFC. Keep the cadence of the
  // last real frame from this attachment, including a nonzero HLS PTS phase.
  const reference = anchor !== null && Number.isFinite(anchor) ? anchor : 0
  const origin = recent ? presented : reference + Math.floor((current - reference) * fps + 0.001) / fps
  const next = origin + (forward ? 1 : -1) * period
  if (next < 0) return 0
  const inside = next + 0.25 * period
  if (!Number.isFinite(duration) || duration <= 0) return inside
  return Math.min(inside, Math.max(0, duration - 0.5 * period))
}

/** Per media attachment. Only rVFC may supply a displayed frame. The anchor
 * survives user seeks for step arithmetic, never as evidence of new output. */
export class FrameStepClock {
  shown: number | null = null
  private anchor: number | null = null

  // seeked only settles the clock. A queued callback from before pause can
  // still arrive later. Keep the target constraint through the paused hold,
  // including after a correct frame, until playback resumes or a new seek.
  private holding = false

  reset() {
    this.shown = this.anchor = null
    this.resume()
  }

  resume() {
    this.holding = false
  }

  private contains(time: number, pts: number, fps: number, media?: Pick<HTMLVideoElement, 'buffered'>) {
    if (time < pts && time < 0.15 && media?.buffered.length &&
        Math.abs(media.buffered.start(0) - pts) < 0.000002) return true
    return time >= pts - 0.000002 && time < pts + 1 / fps
  }

  seek(time: number, fps: number, media?: Pick<HTMLVideoElement, 'paused' | 'buffered'>) {
    this.holding = media?.paused ?? true
    // An early callback may even precede the queued seeking event.
    if (this.shown !== null && !this.contains(time, this.shown, fps, media)) this.shown = null
  }

  present(pts: number, time: number, fps: number, seeking: boolean,
    media?: Pick<HTMLVideoElement, 'paused' | 'buffered'>) {
    if (media && !media.paused) this.resume()
    if (!Number.isFinite(pts) || ((seeking || this.holding) && !this.contains(time, pts, fps, media))) return false
    this.shown = this.anchor = pts
    return true
  }

  // Without a matching callback the requested time is a draft coordinate,
  // never proof of presentation. Keep it out of shown and the cadence anchor.
  annotationTime(media: Pick<HTMLVideoElement, 'currentTime' | 'seeking' | 'buffered'>, fps: number) {
    const time = media.currentTime
    const pts = this.shown
    if (pts === null || ((media.seeking || this.holding) && !this.contains(time, pts, fps, media))) return time
    return normalizeFrameTime(pts, fps)
  }

  step(time: number, fps: number, duration: number, forward: boolean, seeking: boolean) {
    if (seeking) this.seek(time, fps)
    const target = stepTarget(time, this.shown, fps, duration, forward, this.anchor)
    this.shown = null
    this.holding = true
    return target
  }
}
