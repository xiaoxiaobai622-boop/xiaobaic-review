import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LoaderContext } from 'hls.js'
import { createVodTimeline } from '../src/lib/hls-ts-integrity'
import { segmentProblem } from '../src/lib/hls-transfer'

const origin = 11.125
function packet(audio: boolean, seconds: number, incomplete = false) {
  const data = new Uint8Array(188)
  const pts = Math.round(seconds * 90000) % 2 ** 33
  data.set([71, 65, audio ? 1 : 0, 16, 0, 0, 1, audio ? 192 : 224,
    incomplete ? 4 : 0, audio ? 178 : 0, 128, 128, 5, 33 + Math.floor(pts / 2 ** 30) * 2,
    Math.floor(pts / 2 ** 22) & 255, 1 + 2 * (Math.floor(pts / 2 ** 15) & 127),
    Math.floor(pts / 128) & 255, 1 + 2 * (pts & 127)])
  return data
}
function mux(at: number, ticks = 16, incomplete = false, audioStart = at) {
  const data = new Uint8Array(376 * ticks)
  for (let i = 0; i < ticks; i++) {
    data.set(packet(false, at + i / 4), i * 376)
    data.set(packet(true, audioStart + i / 4, incomplete && i === ticks - 1), i * 376 + 188)
  }
  return data
}
const context = (sn: number, patch = {}) => ({ type: 'main', cc: 0, level: 0, sn, duration: 4,
  start: (sn - 1) * 4, playlistOffset: (sn - 1) * 4, ...patch })
const check = (sn: number, data: Uint8Array, timeline?: ReturnType<typeof createVodTimeline>, patch = {}) =>
  segmentProblem({ type: 'media-fragment', responseType: 'arraybuffer', url: 'https://example.invalid/segment.ts', frag: context(sn, patch) } as LoaderContext,
    { code: 200, data: new Uint8Array(data).buffer, url: '' }, undefined, timeline)
const short = mux(origin + 4, 6, true)
const shifted = mux(origin + 12)
const anchored = (at = origin) => {
  const timeline = createVodTimeline()
  assert.equal(check(1, mux(at), timeline), undefined)
  return timeline
}
assert.equal(check(2, short, anchored()), 'fragTransportPESIncomplete')
assert.equal(check(2, shifted, anchored()), 'fragTransportTimelineConflict')
assert.equal(check(2, shifted.slice(1), anchored()), 'fragTransportLength')
assert.equal(check(2, mux(origin + 4), anchored()), undefined)
assert.equal(check(2, mux(origin + 4, 16, true), anchored()), undefined)
assert.equal(check(2, mux(origin + 4, 16, false, origin + 10), anchored()), undefined)
assert.equal(check(2, short, anchored(), { endList: true }), undefined)
assert.equal(check(2, short, anchored(), { encrypted: true }), undefined)
assert.equal(check(2, short, undefined), undefined)
assert.equal(check(2, shifted, anchored(), { cc: 1 }), undefined)
assert.equal(check(2, shifted, anchored(), { level: 1 }), undefined)
assert.equal(check(2, shifted, anchored(), { gap: true }), undefined)
assert.equal(check(5, shifted, anchored()), undefined)
assert.equal(check(2, shifted, createVodTimeline()), undefined)
const wrap = 2 ** 33 / 90000 - 2
assert.equal(check(2, mux(wrap + 4), anchored(wrap)), undefined)
const dir = process.argv[2]
if (dir) {
  // Optional local six-segment test vector. No fetch or customer media.
  const segments = Array.from({ length: 6 }, (_, i) => readFileSync(join(dir, 's000' + i + '.ts')))
  const timeline = createVodTimeline()
  for (const [i, data] of segments.entries()) {
    assert.equal(check(i + 1, data, timeline, { endList: i === 5 }), undefined)
  }
  for (const [data, expected] of [[segments[2].subarray(0, 105 * 188), 'fragTransportPESIncomplete'],
    [segments[4], 'fragTransportTimelineConflict']] as const) {
    const read = createVodTimeline()
    assert.equal(check(1, segments[0], read), undefined)
    assert.equal(check(2, segments[1], read), undefined)
    assert.equal(check(3, data, read), expected)
  }
}
console.log('PASS clear VOD TS continuity, incomplete PES, seek, wrap, tail and format exclusions' +
  (dir ? ', six source segments and two injected faults' : ''))
