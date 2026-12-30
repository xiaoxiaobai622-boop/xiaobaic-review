// Only for whole, clear, multiplexed MPEG-TS VOD fragments. A 200 and
// 188-byte packet alignment alone say nothing about the end of the PES.
type Fragment = {
  type: string
  sn?: number | string
  cc?: number
  level?: number
  playlistOffset?: number
  duration: number
  endList?: boolean
  gap?: boolean
}

type Track = {
  pid: number
  pts: number
  low: number
  high: number
  count: number
  remaining: number
}
type Sample = {
  sn: number
  cc: number
  level: number
  offset: number
  duration: number
  video: Track
  audio: Track
}

const WRAP = 2 ** 33
function seconds(after: number, before: number) {
  const ticks = after - before
  return (ticks > WRAP / 2 ? ticks - WRAP : ticks < -WRAP / 2 ? ticks + WRAP : ticks) / 90000
}

// Parse only PES headers. Never retain payloads or assume a frame rate,
// byte rate, PID, zero start time or monotonically ordered B-frame PTS.
function sample(data: Uint8Array, offset: number) {
  let audio: Track | undefined
  let video: Track | undefined
  for (let i = offset; i + 188 <= data.length; i += 188) {
    const pid = ((data[i + 1] & 31) << 8) | data[i + 2]
    const control = data[i + 3]
    if (pid === 0 || pid === 0x1fff) continue
    if ((data[i + 1] & 0x80) || (control & 0xc0)) return
    const adaptation = control & 0x20 ? 1 + data[i + 4] : 0
    if (adaptation > 1 && (data[i + 5] & 0x80)) return // declared discontinuity
    if (!(control & 0x10)) continue
    const start = i + 4 + adaptation
    const bytes = i + 188 - start
    if (bytes <= 0) return
    let track = video?.pid === pid ? video : audio?.pid === pid ? audio : undefined
    if (data[i + 1] & 0x40) {
      if (bytes < 14 || data[start] || data[start + 1] || data[start + 2] !== 1) {
        if (track) return
        continue
      }
      const stream = data[start + 3]
      if (stream < 0xc0 || stream > 0xef) continue
      const isVideo = stream >= 0xe0
      if ((isVideo ? video : audio) !== track) return // multiple tracks or PID change
      if ((data[start + 6] & 0xc0) !== 0x80 || !(data[start + 7] & 0x80) || data[start + 8] < 5) return
      const p = start + 9
      if ((data[p] & 0xe1) !== 0x21 || !(data[p + 2] & 1) || !(data[p + 4] & 1)) return
      const pts = (data[p] & 14) * 2 ** 29 + data[p + 1] * 2 ** 22 +
        (data[p + 2] & 254) * 2 ** 14 + data[p + 3] * 128 + (data[p + 4] >> 1)
      if (!track) {
        track = { pid, pts, low: 0, high: 0, count: 0, remaining: 0 }
        if (isVideo) video = track
        else audio = track
      }
      const time = seconds(pts, track.pts)
      track.low = Math.min(track.low, time)
      track.high = Math.max(track.high, time)
      track.count++
      const length = data[start + 4] * 256 + data[start + 5]
      // A zero video PES length is unbounded, not a short read.
      track.remaining = length ? length + 6 : 0
    }
    if (track) track.remaining = Math.max(0, track.remaining - bytes)
  }
  if (video && audio && video.count >= 3 && audio.count >= 2) return { video, audio }
}

function extent(track: Track) {
  return track.high - track.low
}

function drift(a: Track, b: Track, expected: number) {
  return seconds(b.pts, a.pts) + b.low - a.low - expected
}

// Each attachment owns one previous sample. A seek, rendition switch, gap
// tag or discontinuity breaks the comparison. Never compare absolute URLs.
export function createVodTimeline() {
  let previous: Sample | undefined
  return (data: Uint8Array, offset: number, frag: Fragment) => {
    const prev = previous
    previous = undefined
    const { type, sn, cc, level, playlistOffset, duration } = frag
    if (type !== 'main' || frag.gap || typeof sn !== 'number' || typeof cc !== 'number' ||
        typeof level !== 'number' || typeof playlistOffset !== 'number' || !Number.isFinite(playlistOffset) ||
        !(duration > 0) || !Number.isFinite(duration)) return
    const tracks = sample(data, offset)
    if (!tracks) return
    const { video, audio } = tracks
    // A PES can legally straddle a boundary. Require both tracks to end
    // far before EXTINF as well. Never apply this duration check to a tail.
    const short = duration - Math.max(extent(video), extent(audio)) > Math.max(1.25, duration / 4)
    if (!frag.endList && short && (video.remaining || audio.remaining)) return 'fragTransportPESIncomplete'

    if (prev && sn === prev.sn + 1 && cc === prev.cc && level === prev.level &&
        video.pid === prev.video.pid && audio.pid === prev.audio.pid) {
      const expected = playlistOffset - prev.offset
      // Both clocks must contradict the same continuous playlist boundary.
      // Anchor only on a preceding segment whose own coverage agrees with it.
      if (expected > 0 && Math.abs(expected - prev.duration) < 0.5 &&
          Math.abs(expected - extent(prev.video)) < 0.75 && Math.abs(expected - extent(prev.audio)) < 1) {
        const v = drift(prev.video, video, expected)
        const a = drift(prev.audio, audio, expected)
        if (Math.abs(v) > 1.5 && Math.abs(a) > 1.5 && Math.abs(v - a) < 0.5) return 'fragTransportTimelineConflict'
      }
    }
    previous = { sn, cc, level, offset: playlistOffset, duration, video, audio }
  }
}
