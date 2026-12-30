import type { Mp4Track } from './mp4-index'

// These offsets never leave the playback attachment. A page can span
// multiple GOPs, contain audio only or split an access unit at *either* end.
// Only R/VFC on real video samples can confirm the repaired bytes.
export type RepairedPage = { start?: number; end?: number; missing?: number }
export type VideoImpact = { last: number; samples: Set<number> }
export type ConfirmRange = (impact: VideoImpact) => void

export function videoImpact(page: RepairedPage) {
  const { start, end, missing = start } = page
  if (start === undefined || end === undefined || missing === undefined ||
      ![start, end, missing].every(Number.isSafeInteger) ||
      start < 0 || missing < start || missing > end || end - start >= 2 * 1024 * 1024) return
  const samples = new Set<number>()
  let last = -Infinity
  let invalid = false
  const lo = missing, hi = end
  function add(pos: number, length: number, pts: number) {
    if (invalid || pos > hi || pos + length <= lo) return
    if (!Number.isFinite(pts) || samples.size >= 8192) { invalid = true; return }
    samples.add(Math.round(pts * 1e6))
    last = Math.max(last, pts)
  }
  function table(t: Pick<Mp4Track, 'positions' | 'sizes' | 'dts' | 'cts' | 'count' | 'offset' | 'scale'>) {
    // mp4-index validates monotonically increasing, non-overlapping offsets.
    // Decode order need not match presentation order (B-frames).
    let low = 0, high = t.count
    while (low < high) {
      const mid = (low + high) >>> 1
      if (t.positions[mid] + t.sizes[mid] <= lo) low = mid + 1
      else high = mid
    }
    for (let n = low; n < t.count && t.positions[n] <= hi && !invalid; n++) {
      add(t.positions[n], t.sizes[n], (t.dts[n] + t.cts[n] + t.offset) / t.scale)
    }
  }
  return {
    add, table, end, firstByte: missing,
    finish(): VideoImpact | undefined {
      if (!invalid && samples.size && last >= 0) return { last, samples }
    },
  }
}

export function presentedSample(impact: VideoImpact, pts: number) {
  // Browser mediaTime may be truncated to whole microseconds.
  const q = Math.round(pts * 1e6)
  return impact.samples.has(q) || impact.samples.has(q - 1) || impact.samples.has(q + 1)
}
