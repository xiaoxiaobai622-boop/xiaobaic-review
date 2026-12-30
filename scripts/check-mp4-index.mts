// Run only on an authorized local test fixture. Verify every rewrapped
// sample independently against ffprobe, without playing, decoding or copying
// the source to disk. Do not print the file name or packet data.
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { mp4Fragment, mp4Index, UnsupportedIndex } from '../src/lib/mp4-index'

assert(process.argv[2], 'Supply a local MP4 fixture')
const file = resolve(process.argv[2])
const input = await open(file, 'r')
try {
  const stat = await input.stat()
  assert(stat.isFile())
  const read = async (start: number, end: number) => {
    assert(start >= 0 && end <= stat.size && end > start && end - start <= 16 * 1024 * 1024)
    const data = new Uint8Array(end - start)
    const { bytesRead } = await input.read(data, 0, data.byteLength, start)
    assert.equal(bytesRead, data.byteLength)
    return data
  }
  const { tracks, groups, duration } = await mp4Index(stat.size, read)
  assert(groups.length > 0)
  await assert.rejects(mp4Index(stat.size - 1, read), UnsupportedIndex)
  for (const [i, track] of tracks.entries()) {
    const probe = spawn('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', track.video ? 'v:0' : 'a:0',
      '-show_packets', '-show_entries', 'packet=pts,dts,size,pos,flags,data_hash', '-show_data_hash', 'sha256',
      '-of', 'compact=p=0:nk=0', file], { stdio: ['ignore', 'pipe', 'ignore'] })
    const exited = new Promise<number | null>((done, reject) => {
      probe.once('error', reject)
      probe.once('close', done)
    })
    const lines = createInterface({ input: probe.stdout })[Symbol.asyncIterator]()
    let n = 0
    try {
      for (const [j, group] of groups.entries()) {
        assert.equal(group.first[i], n)
        const start = track.positions[n]
        const last = group.end[i] - 1
        const end = track.positions[last] + track.sizes[last]
        const data = end - start <= 16 * 1024 * 1024 ? await read(start, end) : null
        const part = await mp4Fragment(track, n, last + 1, j + 1, data ?
          async (a, b) => data.subarray(a - start, b - start) : read)
        const v = new DataView(part.buffer)
        const trun = Buffer.from(part.buffer).indexOf('trun')
        const base = Buffer.from(part.buffer).indexOf('tfdt')
        assert(trun >= 4 && base >= 4)
        assert.equal(Number(v.getBigUint64(base + 8)), track.dts[n])
        assert.equal(v.getUint32(trun + 8), last - n + 1)
        let pos = v.getUint32(trun + 12)
        let dts = track.dts[n] + track.offset
        assert.equal(pos, v.getUint32(0) + 8)
        for (; n <= last; n++) {
          let row = await lines.next()
          while (!row.done && !row.value.includes('dts=')) row = await lines.next()
          assert(!row.done)
          const fields = Object.fromEntries(row.value.split('|').map((s: string) => s.split('=')))
          if (!fields.data_hash) {
            const following = await lines.next()
            assert(!following.done)
            fields.data_hash = following.value.split('data_hash=')[1]
          }
          const entry = trun + 16 + (n - group.first[i]) * 16
          const len = v.getUint32(entry + 4)
          assert.equal(dts, +fields.dts, 'DTS ' + n)
          assert.equal(dts + v.getInt32(entry + 12), +fields.pts, 'PTS ' + n)
          assert.equal(track.positions[n], +fields.pos)
          assert.equal(len, +fields.size)
          assert.equal((v.getUint32(entry + 8) & 65536) === 0, fields.flags.includes('K'))
          const hash = createHash('sha256').update(part.subarray(pos, pos + len)).digest('hex')
          assert.equal('SHA256:' + hash, fields.data_hash)
          dts += v.getUint32(entry)
          pos += len
        }
        assert.equal(pos, part.byteLength)
      }
      assert.equal(n, track.count)
      assert((await lines.next()).done)
      assert.equal(await exited, 0)
      console.log(JSON.stringify({ mime: track.mime, groups: groups.length, duration, offset: track.offset,
        scale: track.scale, verifiedSamples: n, originalBytes: stat.size }))
    } finally { if (probe.exitCode === null) probe.kill() }
  }
} finally { await input.close() }
