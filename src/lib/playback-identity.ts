import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'

export const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export const shaPattern = /^[a-f0-9]{64}$/
// Keep the existing Range identity byte-for-byte identical. Offline receipts
// refer to this exact storage snapshot, never to a browser-supplied key.
export function rangeIdentity(endpoint: string | undefined, bucket: string, key: string,
  versionId: string | undefined, etag: string, size: number) {
  return digest(JSON.stringify([endpoint, bucket, key, versionId, etag, size]))
}
export type Identity = { bytes: number; sha256: string }
export type Evidence = { mode: 'version' | 'cos' | 'checksum' | 'local'; proof: string }
export function needsAvcReview(codec?: string | null, width?: number | null, height?: number | null) {
  return (!codec || /^(h[.]?264|avc|avc1|avc3)$/i.test(codec.trim())) &&
    (Math.max(width || 0, height || 0) >= 3840 || Math.min(width || 0, height || 0) >= 2160)
}


export function localProof(key: string, s: { dev: bigint; ino: bigint; ctimeNs: bigint; mtimeNs: bigint; size: bigint }) {
  return digest([key, s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join(':'))
}


type Snapshot = { size: number; open(signal: AbortSignal): Promise<Readable> }

async function consume(snapshot: Snapshot, controller: AbortController,
  accept: (chunk: Uint8Array) => void) {
  const { signal } = controller
  let stream: Readable | undefined
  let timer: NodeJS.Timeout
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Playback input stalled')
      reject(error)
      controller.abort(error)
      stream?.destroy()
    }, 10_000)
  })
  async function readDigest() {
    const input = await snapshot.open(signal)
    stream = input
    try {
      signal.throwIfAborted()
      let read = 0
      for await (const chunk of input) {
        signal.throwIfAborted()
        if (!(chunk instanceof Uint8Array)) throw new Error('Invalid playback input')
        if (!chunk.byteLength) continue
        read += chunk.byteLength
        if (read > snapshot.size) throw new Error('Playback object changed')
        accept(chunk)
        timer.refresh()
      }
      signal.throwIfAborted()
      if (read !== snapshot.size) throw new Error('Incomplete playback object')
    } finally {
      input.destroy()
    }
  }
  try {
    // Even a storage adapter that ignores cancellation cannot keep an
    // admission pending. A late open is closed by readDigest's finally.
    return await Promise.race([readDigest(), idle])
  } finally {
    clearTimeout(timer!)
  }
}

export async function admitPlayback(snapshot: Snapshot, expected: Identity) {
  if (snapshot.size !== expected.bytes) return false
  const hash = createHash('sha256')
  await consume(snapshot, new AbortController(), chunk => hash.update(chunk))
  return hash.digest('hex') === expected.sha256
}
