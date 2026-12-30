// Pure loopback-free protocol checks. All fetches use the in-memory fixture.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readMediaPage } from '../public/media-range-v1.js'
import type { PageIncident } from '../src/lib/cdn-mp4'

const body = Buffer.alloc(512 * 1024, 17)
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const revision = sha(body)
const tag = '"fixture"'
const url = 'https://local.invalid/api/help/tutorial/video?_edge=1&_mp4=' + '0'.repeat(32) + '&v=' + revision
const range = 'bytes=0-' + (body.length - 1)
const req = new Request(url, {headers: { Range: range }})
const original = globalThis.fetch
let checks = 0
try {
  for (const mode of ['healthy', 'short', 'temporary', 'permanent', 'forbidden', 'mutated', 'prefix', 'wrong-key',
    'no-proof', 'no-revision', 'wrong-tag', 'bad-range', 'bad-type', 'expired', 'gone', 'head-used']) {
    const marks: PageIncident[] = []
    let plans = 0, reads = 0
    globalThis.fetch = async (input, init) => {
      const address = new URL(String(input))
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('Range'), range)
      assert.equal(init?.redirect, 'error')
      if (address.origin === 'https://local.invalid') {
        assert.equal(String(input),url)
        assert.equal(headers.get('X-Media-Plan'),'1')
        if (++plans > 1) {
          assert.equal(headers.get('If-Range'), '"' + revision + '"')
          assert.equal(headers.get('X-Media-Replay'), revision)
        }
        if (mode === 'gone' || (mode === 'forbidden' && plans > 1)) return new Response(null, {status:403})
        const key = mode === 'wrong-key' ? 'b'.repeat(64) : revision
        const signature = '123-' + 'a'.repeat(24) + '-0-' + String(plans).padStart(32,'0')
        return Response.json({
          size:body.length, start:0, end:body.length-1, from:0, to:body.length-1, etag:tag,
          validator:mode === 'no-proof' ? tag : '"' + revision + '"',
          identity:revision, immutable:mode !== 'no-revision', used:mode === 'head-used',
          type:'video/mp4', hashes:mode === 'no-proof' ? undefined : [sha(body.subarray(0,262144)),sha(body.subarray(262144))],
          url:'https://media.vidx.cn/path/' + key + '.mp4?auth_key=' + signature,
        }, {headers:{'X-Media-Plan':'1'}})
      }
      assert.equal(address.origin,'https://media.vidx.cn')
      assert.equal(init?.credentials,'omit')
      assert.equal(init?.referrerPolicy,'no-referrer')
      reads++
      if (mode === 'permanent' || mode === 'head-used' || mode === 'forbidden' ||
          (reads === 1 && mode === 'temporary')) return new Response(null,{status:503})
      if (mode === 'expired' && reads === 1) return new Response(null,{status:403})
      const partial = reads === 1 && (mode === 'prefix' || mode === 'short')
      const data = Buffer.from(partial ? body.subarray(0,12345) : body)
      if (mode === 'mutated' || (mode === 'prefix' && partial)) data[10] ^= 1
      return new Response(data,{status:206,headers:{
        'Content-Type':mode === 'bad-type' ? 'text/html' : 'video/mp4',
        'Content-Range':mode === 'bad-range' ? 'bytes 0-1/2' : 'bytes 0-524287/524288',
        ETag:mode === 'wrong-tag' ? '"other"' : tag,
      }})
    }
    const operation = readMediaPage(req, range, (event: PageIncident) => marks.push(event))
    if (['healthy','short','temporary','expired'].includes(mode)) {
      const r = await operation
      assert.equal(sha(r.data),revision)
      assert.equal(marks.length,mode === 'healthy' ? 0 : 1)
      if (marks.length) assert(marks[0].renewed && marks[0].result === 206 && marks[0].start === 0 && marks[0].end === 524287)
    } else {
      await assert.rejects(operation)
      assert(!marks.some(m => m.renewed))
    }
    assert(plans <= 2 && reads <= 2 && marks.length <= 1)
    if (['wrong-key','no-proof','no-revision','gone'].includes(mode)) assert.equal(reads,0)
    if (['bad-range','bad-type','wrong-tag','head-used','mutated','forbidden'].includes(mode)) assert.equal(reads,1)
    assert(!/auth_key|https?:/i.test(JSON.stringify(marks)))
    checks++
  }
  console.log('PASS', checks, 'isolated public range and revision cases')
} finally { globalThis.fetch = original }
