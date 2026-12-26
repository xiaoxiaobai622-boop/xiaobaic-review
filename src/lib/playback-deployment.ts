// Offline enrollment / preflight only. Never invoked by a playback request.
import { createReadStream } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { admitPlayback } from './playback-identity'
import { localProof, type Evidence, type Identity } from './playback-identity'
import { indexPlayback, type PlaybackIndex } from './playback-index'
import { getFilePath, isS3Mode } from './storage'
import { createPlaybackObject, playbackChecksumScope, s3PlaybackSnapshot } from './s3-storage'

export class ReleaseError extends Error {}
export function requireRelease(value: unknown, reason: string): asserts value {
  if (!value) throw new ReleaseError(reason)
}
export function releaseFailure(error: unknown) {
  console.error(JSON.stringify({ blocked: true, reason: error instanceof ReleaseError ?
    error.message : 'UNVERIFIED_STORAGE_OR_INPUT' }))
  process.exitCode = 2
}

export async function storageProof(key: string, item: Identity, mode: Evidence['mode'], readback: boolean): Promise<Evidence> {
  requireRelease(Number.isSafeInteger(item.bytes) && item.bytes > 0 && /^[0-9a-f]{64}$/.test(item.sha256), 'INVALID_IDENTITY')
  requireRelease(isS3Mode() ? ['version','cos','checksum'].includes(mode) :
    (mode === 'local' && process.env.STORAGE_PROVIDER === 'local' && !!process.env.STORAGE_ROOT), 'INVALID_STORE_MODE')
  if (mode === 'local') {
    const file = getFilePath(key)
    const snapshot = async () => {
      const s = await stat(file, {bigint: true}).catch(e => {
        if (e.code === 'ENOENT') return null
        throw e
      })
      requireRelease(s, 'MISSING_OBJECT')
      requireRelease(s.isFile() && s.size === BigInt(item.bytes) && await realpath(file) === file, 'LOCAL_SNAPSHOT_MISMATCH')
      return localProof(key, s)
    }
    const proof = await snapshot()
    if (readback) {
      requireRelease(await admitPlayback({ size:item.bytes, open:async signal => createReadStream(file,{signal}) }, item), 'DIGEST_MISMATCH')
      requireRelease(await snapshot() === proof, 'OBJECT_CHANGED')
    }
    return { mode, proof }
  }
  const scope = playbackChecksumScope(key)
  const head = async () => {
    const current = await s3PlaybackSnapshot(key, mode === 'checksum' ? scope : undefined, mode === 'cos')
    requireRelease(current, 'MISSING_OBJECT')
    requireRelease(current.size === item.bytes, 'SIZE_MISMATCH')
    if (mode === 'checksum') requireRelease(current.fullSha256 === item.sha256, 'CHECKSUM_MISMATCH')
    else requireRelease(current.immutable, 'IMMUTABLE_VERSION_REQUIRED')
    return current
  }
  const first = await head()
  if (readback) {
    requireRelease(await admitPlayback({size:item.bytes, open:signal => first.open(signal, !!first.immutable)}, item), 'DIGEST_MISMATCH')
    const last = await head()
    requireRelease(last.version === first.version && last.immutable === first.immutable, 'OBJECT_CHANGED')
  }
  return { mode, proof:mode === 'checksum' ? scope : first.immutable! }
}

export async function verifyIndex(file: string, index: PlaybackIndex) {
  const actual = await indexPlayback(file, { playbackBytes:index.size, playbackSha256:index.revision })
  requireRelease(actual.blockBytes === index.blockBytes && actual.hashes.length === index.hashes.length &&
    actual.hashes.every((h,i) => index.hashes[i] === h), 'BLOCK_INDEX_MISMATCH')
}

// Copy to a private file, validate that exact snapshot, then commit with
// link(2) or an authorized atomic create-only PUT. Never delete on failure.
export async function ensureCopy(key: string, index: PlaybackIndex, mode: Evidence['mode'], candidate?: string) {
  requireRelease(key.endsWith('/playback/' + index.revision + '.mp4') &&
    !key.startsWith('/') && !key.split('/').some(p => !p || p === '.' || p === '..'), 'UNSAFE_OUTPUT')
  const read = () => storageProof(key, {bytes:index.size, sha256:index.revision}, mode, true)
  try {
    return { created:false, evidence:await read() }
  } catch (error) {
    if (!candidate || !(error instanceof ReleaseError) || error.message !== 'MISSING_OBJECT') throw error
  }
  const directory = isS3Mode() ? tmpdir() : dirname(getFilePath(key))
  if (!isS3Mode()) {
    await mkdir(directory,{recursive:true})
    requireRelease(await realpath(directory) === directory, 'UNSAFE_OUTPUT_PATH')
  }
  const scratch = await mkdtemp(join(directory, '.create-'))
  const temp = join(scratch, 'verified.mp4')
  let created = false
  try {
    await copyFile(candidate, temp)
    await verifyIndex(temp, index)
    try {
      if (isS3Mode()) {
        requireRelease(process.env.PLAYBACK_ATOMIC_CREATE === 'if-none-match', 'ATOMIC_CREATE_NOT_CONFIRMED')
        const stream = createReadStream(temp)
        try { await createPlaybackObject(key, stream, index.size) } finally { stream.destroy() }
      } else await link(temp, getFilePath(key))
      created = true
    } catch (error) {
      const e = error as {code?: string; $metadata?:{httpStatusCode?:number}}
      if (e.code !== 'EEXIST' && e.$metadata?.httpStatusCode !== 412) throw error
    }
  } finally {
    await rm(scratch,{recursive:true,force:true})
  }
  return { created, evidence:await read() }
}
