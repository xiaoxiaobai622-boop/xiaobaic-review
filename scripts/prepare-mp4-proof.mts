// Offline input only. The catalogue of approved versions, local recording
// and full digest must come from trusted operator-controlled sources. Never
// enroll from CDN headers, a user-supplied form or a playback request.
import { readFile, writeFile } from 'node:fs/promises'
import { digest, rangeIdentity, shaPattern } from '../src/lib/playback-identity'
import { indexPlayback } from '../src/lib/playback-index'
import { approvedBlocks, proofSeal, type RangeProof } from '../src/lib/mp4-proofs'

async function prepare() {
  const [approval, file, output, previous, ...rest] = process.argv.slice(2)
  if (!approval || !file || !output || rest.length) {
    throw new Error('Usage: prepare-mp4-proof.mts APPROVAL.json LOCAL.mp4 NEW.json [CATALOG.json]')
  }
  const { endpoint, bucket, key, versionId, etag, size, sha256 } = JSON.parse(await readFile(approval, 'utf8'))
  if (!(endpoint === null || (typeof endpoint === 'string' && endpoint)) ||
      typeof bucket !== 'string' || !bucket || typeof key !== 'string' || !key ||
      !(versionId === null || (typeof versionId === 'string' && versionId !== 'null' && /^[^,\s]+$/.test(versionId))) ||
      typeof etag !== 'string' || !/^"[^"\s]+"$/.test(etag) ||
      !Number.isSafeInteger(size) || size < 1 || typeof sha256 !== 'string' || !shaPattern.test(sha256)) {
    throw new Error('Invalid approval')
  }
  const blocks = await indexPlayback(file, { playbackBytes: size, playbackSha256: sha256 })
  const identity = rangeIdentity(endpoint ?? undefined, bucket, key, versionId ?? undefined, etag, size)
  const proof = { keyHash: digest(key), identity, blocks }
  const rows: RangeProof[] = JSON.parse(await readFile(previous ??
    new URL('../src/lib/approved-mp4.json', import.meta.url), 'utf8'))
  rows.push({ ...proof, seal: proofSeal(proof) })
  approvedBlocks(rows)
  // Never modify the source catalogue or overwrite an existing file.
  await writeFile(output, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ ok: true, entries: rows.length, blocks: blocks.hashes.length }))
}

prepare().catch(() => {
  console.error('MP4 proof refused. Check approved snapshot, digest, catalogue and new output path.')
  process.exitCode = 2
})
