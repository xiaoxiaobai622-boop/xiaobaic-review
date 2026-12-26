import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import { downloadFile } from '@/lib/storage'
import { BLOCK_BYTES, type PlaybackIndex } from './playback-index'
import { parseDownloadRangeHeader } from './transfer-tuning'

type Range = { start: number; end: number }
export type PlaybackSnapshot = {
  size: number
  version?: string
  versionId?: string
  open(signal: AbortSignal): Promise<Readable>
  openRange?(signal: AbortSignal, range: Range): Promise<Readable>
}

export class PlaybackMismatch extends Error {}
type Block = Uint8Array
const cache = new Map<string, Block>()
const pending = new Map<string, Promise<Block>>()
const cacheLimit = 8 * 1024 * 1024 / BLOCK_BYTES

// Read only aligned blocks. One contiguous transfer per uncached range.
// A block is private until fully received and matched against the build index.
async function* blocks(snapshot: PlaybackSnapshot, key: string, index: PlaybackIndex,
  first: number, last: number, abort: AbortController, progress: () => void) {
  const range = { start: first * BLOCK_BYTES, end: Math.min(snapshot.size, (last + 1) * BLOCK_BYTES) - 1 }
  const { signal } = abort
  let input: Readable | undefined
  const stop = () => input?.destroy()
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    // Older storage adapters expose a full snapshot and a separate Range API.
    // Expected digests are always checked, even for unversioned storage.
    input = snapshot.openRange ? await snapshot.openRange(signal, range)
      : range.start ? await downloadFile(key, range) : await snapshot.open(signal)
    signal.throwIfAborted()
    let n = first
    let count = 0
    let buffer = new Uint8Array(Math.min(BLOCK_BYTES, snapshot.size - range.start))
    // End the range before releasing the last verification slot, even if
    // the downstream consumer has not yet started reading its response.
    let final: Block | undefined
    const bounded = snapshot.openRange !== undefined || range.start > 0 || range.end + 1 === snapshot.size
    consume: for await (const part of input) {
      signal.throwIfAborted()
      if (!(part instanceof Uint8Array)) throw new Error('Invalid playback data')
      if (final && part.length) throw new Error('Excess playback bytes')
      if (part.length) progress()
      for (let offset = 0; offset < part.length;) {
        const take = Math.min(buffer.length - count, part.length - offset)
        buffer.set(part.subarray(offset, offset + take), count)
        count += take
        offset += take
        if (count !== buffer.length) continue
        if (createHash('sha256').update(buffer).digest('hex') !== index.hashes[n]) {
          throw new PlaybackMismatch('Playback block mismatch at ' + n)
        }
        if (n === last) {
          final = buffer
          if (!bounded) break consume
          if (offset !== part.length) throw new Error('Excess playback bytes')
          break
        }
        yield buffer
        signal.throwIfAborted()
        n++
        buffer = new Uint8Array(Math.min(BLOCK_BYTES, snapshot.size - n * BLOCK_BYTES))
        count = 0
      }
    }
    if (!final) throw new Error('Short playback range')
    yield final
  } finally {
    signal.removeEventListener('abort', stop)
    input?.destroy()
  }
}

export async function verifiedRange(
  key: string, snapshot: PlaybackSnapshot, index: PlaybackIndex, revision: string, request: Request,
  cacheControl: string, limited: <T>(operation: () => Promise<T>) => Promise<T>,
) {
  const size = snapshot.size
  if (index.revision !== revision || index.size !== size || index.blockBytes !== BLOCK_BYTES ||
      !Array.isArray(index.hashes) || index.hashes.length !== Math.ceil(size / BLOCK_BYTES)) {
    throw new Error('Invalid playback block index')
  }
  const etag = '"' + revision + '"'
  const validator = request.headers.get('if-range')
  const header = !validator || validator === etag ? request.headers.get('range') : null
  const range = header ? parseDownloadRangeHeader(header, size) : { start: 0, end: size - 1 }
  if (!range) return new Response(null, { status: 416, headers: {
    'Content-Range': 'bytes */' + size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store',
  } })
  const { start, end } = range
  const first = Math.floor(start / BLOCK_BYTES)
  const last = Math.floor(end / BLOCK_BYTES)
  const abort = new AbortController()
  let source: AsyncGenerator<Block> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const progress = () => timer?.refresh()
  const close = () => {
    request.signal?.removeEventListener('abort', close)
    abort.abort()
    void source?.return(undefined).catch(() => {})
  }
  const read = async (n: number) => {
    abort.signal.throwIfAborted()
    const id = JSON.stringify([key, snapshot.version, revision, n, index.hashes[n]])
    // Once an origin stream is open, keep consuming it in order. Never skip
    // its bytes because another request has filled a later cache entry.
    if (!source) {
      const hit = cache.get(id)
      if (hit) {
        cache.delete(id)
        cache.set(id, hit)
        return hit
      }
      const peer = pending.get(id)
      if (peer) return peer
    }
    const share = !source
    const next = limited(async () => {
      abort.signal.throwIfAborted()
      source ??= blocks(snapshot, key, index, n, last, abort, progress)
      try {
        const result = await Promise.race([source.next(), new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            abort.abort()
            reject(new Error('Playback block timeout'))
          }, 10000)
        })])
        if (result.done) throw new Error('Missing playback block')
        if (snapshot.version) {
          cache.set(id, result.value)
          if (cache.size > cacheLimit) cache.delete(cache.keys().next().value!)
        }
        return result.value
      } finally {
        clearTimeout(timer)
        timer = undefined
      }
    })
    if (share && !pending.has(id)) pending.set(id, next)
    try { return await next }
    finally { if (pending.get(id) === next) pending.delete(id) }
  }
  // Detect a bad first block before emitting a successful status or ETag.
  // Later failures error the stream before any part of that block is sent.
  try {
    request.signal?.throwIfAborted()
    const initial = await read(first)
    // A cancelled waiter must not take down the first block for its peers.
    request.signal?.throwIfAborted()
    request.signal?.addEventListener('abort', close, { once: true })
    let n = first
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          abort.signal.throwIfAborted()
          const block = n === first ? initial : await read(n)
          const offset = n * BLOCK_BYTES
          controller.enqueue(block.slice(Math.max(0, start - offset), Math.min(block.length, end + 1 - offset)))
          if (++n > last) { controller.close(); close() }
        } catch (error) {
          close()
          controller.error(error)
        }
      },
      cancel: close,
    }, { highWaterMark: 0 })
    return new Response(body, { status: header ? 206 : 200, headers: {
      'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1),
      'Cache-Control': cacheControl, ETag: etag, 'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'strict-origin-when-cross-origin',
      ...(header ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + size } : {}),
    } })
  } catch (error) {
    close()
    throw error
  }
}
