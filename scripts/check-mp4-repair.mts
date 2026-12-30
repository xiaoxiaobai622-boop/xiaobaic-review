// Independent packet oracle for a locally approved, non-encrypted ISO MP4.
// Never print the source, URI, file bytes or any headers from the input.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { playbackIndex } from '../src/lib/mp4-fragments'
import { presentedSample, videoImpact } from '../src/lib/mp4-impact'

const [fileName, from = '5242880', through = '5767167', prefix = '195789'] = process.argv.slice(2)
assert(fileName && !fileName.includes('://'), 'Supply a local fixture MP4')
const start = Number(from), end = Number(through)
const path = resolve(fileName)
const handle = await open(path, 'r')
try {
  const size = (await handle.stat()).size
  const read = async (a: number, b: number) => {
    assert(a >= 0 && a < b && b <= size && b - a <= 16 * 1024 * 1024)
    const bytes = new Uint8Array(b - a)
    assert.equal((await handle.read(bytes, 0, bytes.length, a)).bytesRead, bytes.length)
    return bytes
  }
  const index = await playbackIndex(size, read)
  type Packet = { pos: string; pts_time: string; size: string }
  const probe: { packets: Packet[] } = JSON.parse(execFileSync('ffprobe', ['-loglevel', 'error',
    '-select_streams', 'v:0', '-show_packets', '-show_entries', 'packet=pos,size,pts_time',
    '-of', 'json', path], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
  const cases = []
  for (const missing of [start, start + Number(prefix)]) {
    const span = videoImpact({ start, end, missing })
    assert(span)
    if ('pair' in index) {
      for (const [i, group] of index.groups.entries()) {
        if (group.offset > end) break
        if (group.offset + group.bytes > missing) await index.pair(i, read, span.add)
      }
    } else span.table(index.tracks[0])
    const expected = probe.packets.filter(p => Number(p.pos) <= end && Number(p.pos) + Number(p.size) > missing)
      .map(p => Number(p.pts_time)).sort((a, b) => a - b)
    const proof = span.finish()
    assert(proof && expected.length)
    assert.equal(proof.samples.size, expected.length)
    for (const t of expected) assert(presentedSample(proof, t))
    assert(Math.abs(proof.last - expected[expected.length - 1]) <= 1e-6)
    assert(!presentedSample(proof, expected[0] - 0.013))
    cases.push({ missing, ptsCount: expected.length, first: expected[0], last: expected.at(-1) })
  }
  const split = videoImpact({ start: 10, end: 15 })!
  split.add(4, 6, 1)  // last byte strictly before the received page
  split.add(4, 7, 2)  // one byte on this page
  split.add(15, 2, 3)
  split.add(16, 8, 4)
  assert.deepEqual([...split.finish()!.samples], [2000000, 3000000])
  assert(!videoImpact({ start: 9, end: 9, missing: 10 }))
  assert(!videoImpact({ start: 9, end: 6 }))
  assert(!videoImpact({ start, end })?.finish())
  console.log(JSON.stringify({ fragmented: 'pair' in index, start, end, cases }))
} finally {
  await handle.close()
}
