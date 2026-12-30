// Local-only fixture. Do not print the URL, file path, media or sample bytes.
// This test does not need an encoder. Use a clear AVC/AAC fragmented MP4
// with default-base-is-moof, a global mfra and at least three fragments.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { playbackIndex } from '../src/lib/mp4-fragments'
import { code, u32, type ReadBytes } from '../src/lib/mp4-index'

assert(process.argv[2] && !process.argv[2].includes('://'), 'Supply a local fMP4')
const path = resolve(process.argv[2])
const file = await open(path, 'r')
try {
  const size = (await file.stat()).size
  let readBytes = 0
  const read: ReadBytes = async (start, end) => {
    assert(start >= 0 && end <= size && end > start && end - start <= 16 * 1024 * 1024)
    const data = new Uint8Array(end - start)
    const n = (await file.read(data, 0, data.length, start)).bytesRead
    assert.equal(n, data.length)
    readBytes += n
    return data
  }
  const index = await playbackIndex(size, read)
  assert('pair' in index)
  const cold = readBytes
  assert(cold < size && index.groups.length >= 3)
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,duration,codec_name', '-of', 'json', path], {encoding: 'utf8'}))
  assert.equal(probe.streams.find((s: {codec_type: string}) => s.codec_type === 'video').codec_name, 'h264')
  const duration = Math.max(...probe.streams.map((s: {duration: string}) => Number(s.duration)))
  assert(Math.abs(index.duration - duration) < 0.001)
  const end = size - u32(await read(size - 4, size))
  const output = createHash('sha256').update(index.tracks[0].init)
  let prev = 0
  for (const [i, group] of index.groups.entries()) {
    const data = await index.pair(i, read)
    assert.equal(data.length, group.bytes)
    assert.equal(code(data, 4), 'moof')
    assert.equal(code(data, u32(data) + 4), 'mdat')
    assert.equal(group.offset + group.bytes, index.groups[i + 1]?.offset ?? end)
    if (i) assert(group.time > prev)
    prev = group.time
    output.update(data)
  }
  const input = createHash('sha256')
  for (let i = 0; i < end; i += 1024 * 1024) input.update(await read(i, Math.min(end, i + 1024 * 1024)))
  const mediaHash = input.digest('hex')
  assert.equal(output.digest('hex'), mediaHash)
  const p = Math.floor(index.groups.length / 2)
  const middle = index.groups[p]
  const before = readBytes
  await index.pair(p, read)
  assert.equal(readBytes - before, middle.bytes, 'a cold seek needs one indexed group')
  const bad = (fn: (b: Buffer) => void): ReadBytes => async (a, b) => {
    const bytes = Buffer.from(await read(a, b))
    fn(bytes)
    return bytes
  }
  const refused = (e: unknown) => (e as {status?: number}).status === 409
  await assert.rejects(index.pair(p, bad(b => b.writeUInt32BE(1, b.indexOf('trun') + 12))), refused)
  await assert.rejects(index.pair(p, bad(b => b.writeUInt32BE(0, b.indexOf('tfhd') + 8))), refused)
  await assert.rejects(index.pair(p, bad(b => b.writeUInt32BE(0, u32(b)))), refused)
  await assert.rejects(index.pair(p, async (a, b) => read(a, b - 1)), refused)
  await assert.rejects(index.pair(p, async () => { throw Object.assign(new Error('refused'), {status:403}) }),
    (e: unknown) => (e as {status?: number}).status === 403)
  const noTail: ReadBytes = async (a, b) => b !== size ? read(a, b) : new Uint8Array(b - a)
  await assert.rejects(playbackIndex(size, noTail))
  console.log(JSON.stringify({ size, duration, groups: index.groups.length, coldIndexBytes: cold,
    coldSeekBytes: middle.bytes, mediaHash, mediaBytes: end, rejected: 6 }))
} finally {
  await file.close()
}
