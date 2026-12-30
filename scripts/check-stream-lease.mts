import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { s3GetPresignedStreamUrl } from '../src/lib/s3-storage'
import { playlistIndex } from '../src/lib/hls-lease'

// No storage calls. Lock time to catch reuse even within one signing second.
process.env.MEDIA_CDN_ENABLED = 'true'
process.env.MEDIA_CDN_AUTH_KEY = randomBytes(32).toString('hex')
process.env.MEDIA_CDN_BASE_URL = 'https://cdn.invalid'
const clock = Date.now
const now = clock()
Date.now = () => now
const sign = (refresh: boolean) => s3GetPresignedStreamUrl('fixture/part.ts', 14400, 'video/mp2t', undefined, refresh)
const a = await sign(false)
assert.equal(await sign(false), a)
const b = await sign(true)
assert.notEqual(a, b)
assert.equal(new URL(a).pathname, new URL(b).pathname)
assert.equal(await sign(false), b)
assert.notEqual(await sign(true), b)
for (const lifetime of [900, 14400]) {
  let seconds = Math.floor(now / 1000)
  Date.now = () => seconds * 1000
  const object = 'fixture/' + lifetime + '.mp4'
  const shared = () => s3GetPresignedStreamUrl(object, lifetime, 'video/mp4')
  const direct = () => s3GetPresignedStreamUrl(object, lifetime, 'video/mp4', undefined, 'redirect')
  const remaining = (url: string) => Number(new URL(url).searchParams.get('auth_key')!.split('-')[0]) - seconds
  const reused = await shared()
  seconds += lifetime - 61
  assert.equal(await shared(), reused)
  assert.equal(remaining(reused), 61)
  const first = await direct()
  const second = await direct()
  assert.notEqual(first, second)
  assert.notEqual(first, reused)
  assert.equal(remaining(first), lifetime)
  assert.equal(remaining(second), lifetime)
  assert.equal(new URL(first).pathname, new URL(reused).pathname)
  assert.equal(await shared(), reused)
  console.log('PASS redirect lifetime', lifetime, 'shared remaining', remaining(reused), 'fresh remaining', remaining(first))
}
Date.now = clock
const index = (url: string, duration = 4) => playlistIndex(
  '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5\n#EXTINF:' + duration + ',\n' + url + '\n#EXT-X-ENDLIST',
  'https://site.invalid/index.m3u8',
)
assert.equal(index(a).layout, index(b).layout)
assert.notEqual(index(a).layout, index(b.replace('part.ts', 'wrong.ts')).layout)
assert.notEqual(index(a).layout, index(b, 3).layout)
assert.notEqual(index(a).layout, index(b + '&versionId=different').layout)
assert.notEqual(index(a).layout, index(b.replace('cdn.', 'other.')).layout)
assert.throws(() => playlistIndex('<html>', 'https://site.invalid/'))
// A refreshed, application-scoped HLS grant may replace its token only.
// An equal part number alone is not proof that it still names the same object.
const oldLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
try {
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://site.invalid/') })
  const scoped = (grant: string, id = 'a', part = '4') =>
    'https://site.invalid/api/content/' + grant + '?part=' + part + '&object=' + id.repeat(64)
  assert.equal(index(scoped('old')).layout, index(scoped('new')).layout)
  assert.notEqual(index(scoped('old')).layout, index(scoped('new', 'b')).layout)
  assert.notEqual(index(scoped('old')).layout, index(scoped('new', 'a', '7')).layout)
  assert.notEqual(index(scoped('old')).layout, index(scoped('new').replace('site.', 'other.')).layout)
  assert.notEqual(index('/api/content/old?part=4').layout, index('/api/content/new?part=4').layout)
} finally {
  if (oldLocation) Object.defineProperty(globalThis, 'location', oldLocation)
  else Reflect.deleteProperty(globalThis, 'location')
}
console.log('PASS scoped segment identity on renewal, part, object and origin changes')
console.log('PASS same-second forced CDN signature rotation, cached control, object, timeline, version and origin checks')
