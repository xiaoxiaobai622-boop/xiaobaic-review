import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { BLOCK_BYTES as block } from '../src/lib/playback-index'
import { digest, rangeIdentity } from '../src/lib/playback-identity'
import { approvedBlocks, proofSeal } from '../src/lib/mp4-proofs'
import approved from '../src/lib/approved-mp4.json'

approvedBlocks(approved)
const key = 'test/ordinary.mp4'
const size = 2 * block
const etag = '"opaque"'
const identity = rangeIdentity('test', 'private', key, 'v1', etag, size)
const good = Buffer.alloc(size, 76)
const blocks = { size, revision: digest(good), blockBytes: block,
  hashes: [digest(good.subarray(0, block)), digest(good.subarray(block))] }
const snapshot = { keyHash: digest(key), identity, blocks }
const proof = { ...snapshot, seal: proofSeal(snapshot) }
const lookup = approvedBlocks([proof])
assert.equal(lookup(key, { identity, size }), blocks)
assert.equal(lookup(key, { identity: digest('different'), size }), null)
assert.equal(lookup('other', { identity, size }), undefined)
assert.equal(approvedBlocks([])(key, { identity, size }), undefined)
assert.throws(() => approvedBlocks([proof, proof]))
assert.throws(() => approvedBlocks([{ ...proof, blocks: { ...blocks, hashes: [digest('modified'), blocks.hashes[1]] } }]))

// Real SW handler with only its Fetch API replaced. No external connections.
const origin = 'https://test.invalid'
const request = new Request(origin + '/api/content/fixture?_edge=1&_mp4=' + 'a'.repeat(32),
  { headers: { Range: 'bytes=0-' } })
const code = readFileSync('public/media-range-v1.js', 'utf8')
for (const damaged of [false, true, false]) {
  const faults: Record<string, unknown>[] = []
  let gets = 0
  let plans = 0
  let result: Promise<Response> | undefined
  let serve: (e: unknown) => void = () => assert.fail('No Range handler')
  const scope = {
    location: { origin },
    clients: { get: async () => ({ postMessage: (data: Record<string, unknown>) => faults.push(data) }) },
    addEventListener: (name: string, fn: typeof serve) => { if (name === 'fetch') serve = fn },
  }
  runInNewContext(code, {
    self: scope, crypto: globalThis.crypto, URL, Headers, Response, AbortSignal, performance, ReadableStream,
    fetch: async (address: string, init: RequestInit) => {
      // Both plan and body must come from a single, live same-origin read.
      assert.equal(address, request.url)
      assert.equal(init.redirect, 'error')
      assert.equal(new Headers(init.headers).get('X-Media-Plan'), '2')
      plans++
      const plan = {
        type: 'video/mp4', etag, validator: etag, identity, immutable: true, used: false,
        size, start: 0, from: 0, to: size - 1, end: size - 1, hashes: blocks.hashes,
      }
      gets++
      const body = Uint8Array.from(good)
      if (damaged) body[block + 16] ^= 1
      return new Response(body, { status: 206, headers: {
        'X-Media-Plan': '2', 'X-Media-Page': JSON.stringify(plan),
        'Content-Type': 'video/mp4', ETag: etag, 'Content-Length': String(size),
        'Content-Range': 'bytes 0-' + (size - 1) + '/' + size,
      } })
    },
  })
  serve({ request, clientId: 'fixture', respondWith: (value: Promise<Response>) => { result = value } })
  const response = await result
  assert.ok(response)
  assert.equal(response.status, damaged ? 409 : 206)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), damaged ? Buffer.alloc(0) : good)
  assert.equal(plans, 1)
  assert.equal(gets, 1)
  assert.equal(faults.length, damaged ? 1 : 0)
  if (damaged) {
    const { fault, status, result: refused, renewed, integrityMismatch } = faults[0]
    assert.deepEqual([fault, status, refused, renewed, integrityMismatch], ['integrity', 206, 409, false, true])
    assert.doesNotMatch(JSON.stringify(faults), /https?:|auth_key|hashes|cookie/i)
  }
}
console.log('PASS MP4 approved snapshots, intact, same-length corruption rejected before first byte, intact again')
