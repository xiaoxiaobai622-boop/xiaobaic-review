import assert from 'node:assert/strict'
import { retryWindow } from '../src/lib/hls-retry-window'
import { reportPlaybackFailure } from '../src/lib/playback-telemetry'

// This script runs in a disposable Node process. Model only the timer and
// connectivity events, with no browser profile, CDN or shared storage.
const events = new EventTarget()
const player = new EventTarget() as HTMLVideoElement
const messages: Blob[] = []
const screen = { onLine: true, sendBeacon(url: string, body: Blob) {
  assert.equal(url, '/api/playback/failure')
  assert.equal(screen.onLine, true)
  messages.push(body)
  return true
} }
let now = 0, id = 0
const timers = new Map<number, { when: number; run: () => void }>()
for (const [key, value] of Object.entries({
  window: events, navigator: screen, performance: { now: () => now },
  setTimeout(run: () => void, ms: number) { timers.set(++id, { when: now + ms, run }); return id },
  clearTimeout(timer: number) { timers.delete(timer) },
})) Object.defineProperty(globalThis, key, { value, configurable: true })
const net = (online: boolean) => {
  screen.onLine = online
  events.dispatchEvent(new Event(online ? 'online' : 'offline'))
}
async function advance(ms: number) {
  const end = now + ms
  for (;;) {
    const next = [...timers].sort((a, b) => a[1].when - b[1].when)[0]
    if (!next || next[1].when > end) break
    timers.delete(next[0])
    now = next[1].when
    next[1].run()
    await Promise.resolve()
  }
  now = end
  await Promise.resolve()
}
for (const ms of [100, 1050, 3000, 7800, 11500]) {
  net(false)
  const seen: string[] = []
  const cancel = retryWindow(player, 150, async () => { seen.push('access') },
    () => seen.push('range'), () => { seen.push('end'); cancel() })
  await advance(ms)
  assert.deepEqual(seen, ms > 10000 ? ['end'] : [])
  net(true)
  net(true)
  await advance(200)
  assert.deepEqual(seen, ms > 10000 ? ['end'] : ['access', 'range'])
  cancel()
  assert.equal(timers.size, 0)
}
for (const action of ['pause', 'close', 'denied', 'cancel-in-flight', 'timeout', 'live']) {
  net(action === 'live')
  const seen: string[] = []
  const cancel = retryWindow(player, 150, async signal => {
    seen.push('access')
    assert.ok(!signal.aborted)
    if (action === 'denied') throw Error('revoked')
    if (action === 'cancel-in-flight') cancel()
    if (action === 'timeout') await new Promise(() => {})
  }, () => seen.push('range'), () => { seen.push('end'); cancel() })
  if (action === 'close') cancel()
  if (action === 'pause') player.dispatchEvent(new Event('pause'))
  await advance(500)
  net(true)
  await advance(50)
  if (action === 'pause') {
    assert.deepEqual(seen, [])
    player.dispatchEvent(new Event('play'))
    await advance(5)
  }
  if (action === 'timeout') await advance(5000)
  assert.deepEqual(seen, action === 'close' ? [] : action === 'live' ? ['range'] :
    action === 'cancel-in-flight' ? ['access'] : ['access', action === 'pause' ? 'range' : 'end'])
  cancel()
  assert.equal(timers.size, 0)
}
net(false)
const issue = { cause: 'network', incidentId: 'isolated', position: 3.185891, recovered: false }
reportPlaybackFailure(issue)
reportPlaybackFailure(issue)
assert.equal(messages.length, 0)
net(true)
net(true)
assert.equal(messages.length, 1)
assert.deepEqual(JSON.parse(await messages[0].text()), issue)
net(false)
for (let i = 0; i < 32; i++) reportPlaybackFailure({ ...issue, incidentId: 'event' + i })
net(true)
assert.equal(messages.length, 17)
net(false)
reportPlaybackFailure(issue)
await advance(60001)
net(true)
assert.equal(messages.length, 17)
assert.equal(timers.size, 0)
console.log('PASS one transfer, offline 100/1050/3000/7800/11500, cancellation, permission, pause, deadline, bounded report queue')
