import { isTimeBuffered } from './media-buffer'

export type NativeWait = 'nativeHlsStartupStalled' | 'nativeHlsBufferStalled'
export type NativeIssue = {
  incidentId: string
  cause: 'unavailable' | 'auth' | 'network' | 'unsupported' | 'decode' | 'observation'
  hlsErrorDetails: NativeWait | 'nativeHlsPresentationGap' | 'nativeHlsMediaError'
  mediaErrorCode?: number
  probeStatus?: number
  position: number
  presentationEnd?: number
  verifiedThrough?: number
}
// This binding is local to a mounted player. It is never part of the
// serializable incident, which must not contain the manifest address.
export type NativeScope = {
  videoId?: string; projectId?: string; version?: number; quality?: string; manifest: string
}
export type NativeFailure = { scope: NativeScope; issue: NativeIssue }
export function matchNativeRetry(previous: NativeFailure | undefined, ticket: NativeIssue | undefined, scope: NativeScope) {
  if (!previous || previous.issue !== ticket || !scope.videoId || !scope.manifest ||
      !Number.isSafeInteger(scope.version) || !scope.quality) return undefined
  const original = previous.scope
  return original.videoId === scope.videoId && original.projectId === scope.projectId &&
    original.version === scope.version && original.quality === scope.quality &&
    original.manifest === scope.manifest ? previous.issue : undefined
}

type Hooks = {
  manualRetry?: NativeIssue
  intended: () => boolean | undefined
  notice: (wait: NativeWait | null) => void
  report: (issue: NativeIssue, recovered: boolean) => void
  review: (interval: NativeIssue | null) => void
  terminal: (error: NativeIssue) => void
}

const NOTICE_MS = 4000
const STOP_MS = 30000
const CLOCK_EPSILON = 0.025
const id = () => globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(36).slice(2)

// Only act on a discontinuity exposed by the element. Some engines expose
// an empty seekable list during startup. Never infer a segment HTTP result.
function separateRanges(ranges: TimeRanges | undefined, from: number, to: number) {
  if (!ranges || ranges.length < 2) return false
  for (let i = 1; i < ranges.length; i++) {
    if (ranges.start(i) > ranges.end(i - 1) && ranges.start(i) > from && ranges.end(i - 1) < to) return true
  }
  return false
}

function outsideCadence(periods: number[], delta: number) {
  if (periods.length < 6) return false
  const longest = Math.max(...periods)
  if (delta >= 12 * longest) return true
  // A partially decoded tail can already have one slightly longer interval.
  // Only discard one outlier in a full window with 11 consistent neighbours.
  // Multiple sparse frames, a prior long hold, or mixed periods stay ambiguous.
  if (periods.length < 12 || delta < 2 * longest) return false
  const regular = periods.slice()
  regular.splice(regular.indexOf(longest), 1)
  const limit = Math.max(...regular)
  return limit <= 1.25 * Math.min(...regular) && longest < 6 * limit && delta >= 12 * limit
}

// A native HLS element does not expose its segment requests. Observe the element
// only. A stalled download with playable buffer is not a playback failure.
export function watchNativeHls(video: HTMLVideoElement, hooks: Hooks) {
  const doc = video.ownerDocument
  const win = doc.defaultView
  let closed = false
  let away = false
  // VideoPlayer defers its first play() until loadeddata. Only an explicit
  // outstanding intent can be blocked here. Preloading alone is not a play.
  let beforeFirstPlay = false
  let epoch = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame: number | undefined
  let waitAt = 0
  let issue: NativeIssue | undefined
  let manual = hooks.manualRetry
  // Keep the first unresolved interval until an explicit replay actually
  // covers it. A seek, a missing callback or ended cannot clear the notice.
  let interval = manual?.presentationEnd !== undefined ? manual : undefined
  if (interval) hooks.review(interval)
  let initialRestore = manual?.presentationEnd !== undefined
  let replay: { time: number; pts: number; count: number } | undefined
  type Frame = { time: number; pts: number; count: number; rate: number; clock: number; aligned: boolean }
  let last: Frame | undefined
  let pendingInterval: { from: number; to: number } | undefined
  // Local media cadence, not a nominal FPS from the catalogue. Keep a small
  // window of adjacent, aligned pictures on the current presentation timeline.
  const periods: number[] = []
  let clockSamples = 0
  let clockAt = 0
  let clockValue = 0
  let interrupted = false
  function clearTimeline() {
    pendingInterval = undefined
    last = undefined
    periods.length = 0
    clockSamples = 0
    interrupted = false
  }
  let proof: { time: number; pts: number; count: number } | undefined
  let notice: NativeWait | null = null
  const display = (next: NativeWait | null) => {
    if (notice === next) return
    notice = next
    hooks.notice(next)
  }
  const active = () => {
    if (closed || away || doc.hidden || !video.isConnected || video.seeking || video.ended ||
        video.error || !(video.playbackRate > 0) || !Number.isFinite(video.currentTime)) return false
    const intent = hooks.intended()
    if (!video.paused) return intent !== false
    return intent === true && beforeFirstPlay && video.readyState < 2 &&
      video.preload === 'auto' && (video.networkState === 2 || video.readyState === 1)
  }
  const empty = () => video.readyState < 3 &&
    !(Number.isFinite(video.duration) && video.duration > 0 && video.duration - video.currentTime <= 0.15) &&
    !isTimeBuffered(video, video.currentTime)
  const cancelWait = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  function suspend() {
    epoch++
    cancelWait()
    if (frame !== undefined) video.cancelVideoFrameCallback?.(frame)
    frame = undefined
    clearTimeline()
    if (replay) manual = undefined
    replay = undefined
    proof = undefined
    display(null)
  }
  function reset() {
    beforeFirstPlay = false
    suspend()
    issue = undefined
  }
  function checkWait() {
    if (!active()) return
    const t = video.currentTime
    if (timer !== undefined && Math.abs(t - waitAt) > CLOCK_EPSILON) cancelWait()
    // Progress can dismiss an obsolete notice, but without frames it
    // cannot recover this incident. Do not charge a later wait to it.
    if (issue && !proof && Math.abs(t - issue.position) > 0.5) {
      issue = undefined
      display(null)
      cancelWait()
    }
    if (!empty()) {
      cancelWait()
      return
    }
    if (timer !== undefined) return
    if (issue && (issue.hlsErrorDetails === 'nativeHlsBufferStalled' || issue.hlsErrorDetails === 'nativeHlsStartupStalled')) {
      display(issue.hlsErrorDetails)
    }
    waitAt = t
    const delay = issue ? STOP_MS - NOTICE_MS : NOTICE_MS
    const due = performance.now() + delay
    const current = epoch
    timer = setTimeout(() => {
      if (current !== epoch || closed) return
      timer = undefined
      if (!active() || !empty()) return
      if (Math.abs(video.currentTime - waitAt) > CLOCK_EPSILON || performance.now() > due + 2000) {
        // No evidence for a continuous wait across scheduler suspension.
        checkWait()
        return
      }
      if (issue) {
        const blocked = issue
        close()
        hooks.terminal(blocked)
        return
      }
      const detail = waitAt < CLOCK_EPSILON && !last ? 'nativeHlsStartupStalled' : 'nativeHlsBufferStalled'
      issue = { incidentId: id(), cause: 'unavailable', hlsErrorDetails: detail, position: waitAt }
      hooks.report(issue, false)
      display(detail)
      checkWait()
    }, delay)
  }

  function recordInterval() {
    if (!pendingInterval || interval || issue) return
    // An intentionally long sample and a lost segment can expose identical
    // clocks, presentedFrames and picture timestamps. Native playback does
    // not supply authenticated sample durations or segment bodies. Record
    // the observation separately. It cannot stop playback or imply damage.
    interval = { incidentId: id(), cause: 'observation', hlsErrorDetails: 'nativeHlsPresentationGap',
      position: pendingInterval.from, presentationEnd: pendingInterval.to }
    pendingInterval = undefined
    hooks.report(interval, false)
    hooks.review(interval)
  }
  // A presentation event is the only input to recovery. In particular,
  // playing, timeupdate, a good manifest and ended are not proof.
  function presented(now: number, meta: VideoFrameCallbackMetadata) {
    const pts = meta.mediaTime
    if (!Number.isFinite(pts)) return
    const rate = video.playbackRate
    const aligned = Math.abs(pts - video.currentTime) <= 0.25
    const previous = last
    const delta = previous ? pts - previous.pts : 0
    const elapsed = previous ? now - previous.time : 0
    // The UA can advance audio and its clock across missing pictures. A
    // coalesced callback, a clock jump, a known seekable discontinuity or a
    // sparse frame cadence cannot establish a presentation hole.
    const adjacent = previous && aligned && previous.aligned && rate === previous.rate &&
      meta.presentedFrames === previous.count + 1 && delta > 0 && elapsed > 0
    const continuous = adjacent && !interrupted && clockSamples >= 2 && now - clockAt <= 850 &&
      Math.abs(elapsed * rate / 1000 - delta) <= 0.25
    // Wait for the next picture to distinguish an isolated interval
    // from a change into a consistently lower frame rate. A visibility
    // change, pause, seek or a new timeline cancels the pending sample.
    if (pendingInterval) {
      if (adjacent && !interrupted && delta * 12 <= pendingInterval.to - pendingInterval.from) recordInterval()
      pendingInterval = undefined
    }
    if (previous && continuous && Number.isFinite(video.duration) && video.duration > 0 &&
        pts < video.duration - CLOCK_EPSILON &&
        outsideCadence(periods, delta) &&
        !interval && !issue && !separateRanges(video.seekable, previous.pts, pts)) {
      pendingInterval = { from: previous.pts, to: pts }
    }
    if (adjacent && !interrupted) {
      periods.push(delta)
      if (periods.length > 12) periods.shift()
    } else if (previous && (delta <= 0 || rate !== previous.rate || interrupted)) {
      periods.length = 0
    }
    // Only an explicit retry of the exact same installation can prove the
    // saved range. Ignore preroll, but invalidate proof on any later jump.
    if (manual && pts >= manual.position - 0.25) {
      const jump = replay ? !previous || delta < 0 || delta > 0.4 * Math.max(1, rate)
        : pts > manual.position + 0.25
      if (jump) {
        manual = undefined
        replay = undefined
      } else if (!aligned || (replay && (delta === 0 || elapsed > 500))) {
        // A late callback is not evidence of recovery. For a stall with an
        // observed start, require a completely new continuous proof. A
        // known missing interval still requires uninterrupted coverage.
        if (manual.presentationEnd !== undefined) {
          manual = undefined
          replay = undefined
        } else if (replay) replay.count = 0
      } else {
        if (!replay?.count) replay = { time: now, pts, count: 0 }
        replay.count++
        if (replay.count >= 6 && now - replay.time >= 900 && pts - replay.pts >= 1 &&
            pts >= Math.max(manual.position + 1, manual.presentationEnd ?? 0)) {
          if (manual.presentationEnd !== undefined) {
            hooks.report({ ...manual, verifiedThrough: pts }, true)
            hooks.review(null)
            interval = undefined
          } else {
            hooks.report({ ...manual, position: pts }, true)
          }
          manual = undefined
          replay = undefined
        }
      }
    }
    remember({ time: now, pts, count: meta.presentedFrames, rate, clock: video.currentTime, aligned })
    if (timer !== undefined && (!previous || delta > 0)) {
      // Some native players present a last frame just after waiting and
      // emit no more events. Start measuring again from that frame.
      cancelWait()
      checkWait()
    }
    if (!issue) return
    if (!aligned || (previous && (delta <= 0 || delta > 0.4 * Math.max(1, rate) || elapsed > 500))) {
      proof = undefined
    }
    if (!aligned) return
    if (!proof) {
      if (Math.abs(pts - issue.position) > 0.5) {
        issue = undefined
        display(null)
        return
      }
      proof = { time: now, pts, count: 0 }
    }
    proof.count++
    if (proof.count >= 6 && pts - proof.pts >= 1 && now - proof.time >= 900 &&
        video.currentTime - issue.position >= 1) {
      hooks.report({ ...issue, position: video.currentTime }, true)
      issue = undefined
      proof = undefined
      display(null)
    }
  }
  function remember(sample: Frame) {
    clockSamples = 0
    clockAt = sample.time
    clockValue = sample.clock
    interrupted = false
    last = sample
  }
  function atRestoreStart() {
    return manual?.presentationEnd !== undefined && Math.abs(video.currentTime - manual.position) <= CLOCK_EPSILON &&
      !doc.hidden && !away && video.isConnected && !video.ended && !video.error && hooks.intended() !== false
  }
  function beginSeek() {
    // A manual review can start with the target frame before seeked.
    // That frame cannot prove recovery. A second user seek cancels proof.
    const first = initialRestore && atRestoreStart() && (!replay || replay.count <= 1)
    initialRestore = false
    if (first) replay = undefined
    else if (manual?.presentationEnd !== undefined) manual = undefined
    reset()
  }
  function listenFrame() {
    if (closed || frame !== undefined || !video.requestVideoFrameCallback) return
    const current = epoch
    frame = video.requestVideoFrameCallback((now, meta) => {
      if (current !== epoch || closed) return
      frame = undefined
      if (!active()) return
      presented(now, meta)
      listenFrame()
    })
  }
  function inspect() {
    if (!active()) return
    listenFrame()
    checkWait()
  }
  const clock = () => {
    if (!active()) return
    if (last && !interrupted) {
      const now = performance.now()
      const elapsed = now - clockAt
      const advanced = video.currentTime - clockValue
      const drift = video.currentTime - last.clock - (now - last.time) * last.rate / 1000
      if (elapsed > 850 || advanced < -CLOCK_EPSILON || Math.abs(drift) > 0.25) interrupted = true
      else if (elapsed >= 80 && advanced > CLOCK_EPSILON) {
        clockSamples++
        clockAt = now
        clockValue = video.currentTime
      }
    }
    inspect()
  }
  const rebase = () => { suspend(); inspect() }
  const hide = () => { away = true; suspend() }
  const show = () => { away = false; rebase() }
  const events: [EventTarget, string, () => void][] = []
  function listen(target: EventTarget, names: string[], fn: () => void) {
    for (const name of names) {
      events.push([target, name, fn])
      target.addEventListener(name, fn)
    }
  }
  listen(video, ['loadstart'], () => { beforeFirstPlay = true; inspect() })
  listen(video, ['play', 'playing', 'loadeddata'], () => { beforeFirstPlay = false; inspect() })
  listen(video, ['waiting', 'stalled', 'loadedmetadata'], inspect)
  listen(video, ['seeking'], beginSeek)
  listen(video, ['seeked'], inspect)
  listen(video, ['timeupdate'], clock)
  listen(video, ['pause'], () => { beforeFirstPlay = false; suspend() })
  listen(video, ['ratechange'], rebase)
  listen(video, ['durationchange'], clearTimeline)
  listen(video, ['ended'], () => {
    // Preserve an already observed interval if this was the final pair.
    // The ended event itself proves neither a gap nor a recovery.
    if (!doc.hidden && !away && !video.seeking && !video.error) recordInterval()
    reset()
  })
  listen(video, ['emptied'], reset)
  listen(doc, ['visibilitychange'], rebase)
  if (win) {
    listen(win, ['pagehide'], hide)
    listen(win, ['pageshow'], show)
  }
  function close() {
    if (closed) return
    closed = true
    reset()
    for (const [target, name, fn] of events) target.removeEventListener(name, fn)
  }
  return { close, pending: () => issue, retrying: () => manual }
}
