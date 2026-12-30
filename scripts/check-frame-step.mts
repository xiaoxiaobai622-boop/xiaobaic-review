import assert from 'node:assert/strict'
import { FrameStepClock, stepTarget } from '../src/lib/frame-step'

const duration = 142.75
let moves = 0
const us = (x: number) => Math.round(x * 1e6) / 1e6
function trial(pts: number, start: number, fps: number, forward: boolean, n: number) {
  const h = new FrameStepClock()
  const track = { paused: false, buffered: { length: 0, start: () => 0, end: () => duration } }
  h.present(pts, start, fps, false, track)
  track.paused = true
  let t = start
  let which = 0
  for (let i = 0; i < n * 2; i++) {
    const dir = i < n ? forward : !forward
    const prev = us(pts + which / fps)
    t = h.step(t, fps, duration, dir, false)
    which += dir ? 1 : -1
    const expected = us(pts + which / fps)
    assert(t >= expected && t < expected + 1 / fps, [t, expected, fps, prev].join(' '))
    if (i % 2) assert(h.present(expected, t, fps, true, track)) // callback first
    h.seek(t, fps, track)
    assert(!h.present(prev, t, fps, false, track)) // queued old PTS after seeked
    assert(h.present(expected, t, fps, false, track))
    assert(!h.present(prev, t, fps, false, track))
    assert.equal(h.shown, expected)
    moves++
  }
  assert.equal(h.shown, pts)
  h.reset()
  assert.equal(h.shown, null)
}
trial(122.125, 122.101631, 24, true, 8)
trial(122.083333, 122.077353, 24, false, 1)
for (const fps of [24, 25, 30, 24000 / 1001, 30000 / 1001]) {
  for (const phase of [0, 0.08, 0.021333, 0.083333]) {
    const pts = us(phase + Math.floor(8 * fps) / fps)
    for (const lag of [-0.76, -0.01, 0, 0.75]) {
      for (const dir of [true, false]) trial(pts, pts + lag / fps, fps, dir, 8)
    }
    const h = new FrameStepClock()
    h.present(pts, pts, fps, false)
    let t = pts
    for (let i = 1; i <= 20; i++) {
      t = h.step(t, fps, duration, true, i > 1)
      assert(t >= pts + i / fps && t < pts + (i + 1) / fps)
      assert.equal(h.shown, null)
    }
  }
}
assert.equal(stepTarget(0, 0, 24, duration, false), 0)
assert(stepTarget(duration, duration - 1 / 24, 24, duration, true) < duration)
console.log('PASS', moves, 'adjacent frame targets, reverse pairs, 400 pending steps and endpoints')
