import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { admitPlayback, localProof } from './playback-identity'
import { s3PlaybackSnapshot } from '@/lib/s3-storage'
import { getFilePath, isS3Mode } from '@/lib/storage'
import { parseDownloadRangeHeader } from './transfer-tuning'

import type { PlaybackIndex } from './playback-index'
import { PlaybackMismatch, verifiedRange, type PlaybackSnapshot as Snapshot } from './playback-block-stream'

async function localSnapshot(key: string): Promise<Snapshot | null> {
  const file = getFilePath(key)
  const s = await stat(file, { bigint: true }).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!s) return null
  if (!s.isFile()) throw new Error('Invalid playback file')
  return {
    size: Number(s.size),
    version: localProof(key, s),
    open: async signal => createReadStream(file, { signal }),
    openRange: async (signal, range) => createReadStream(file, { signal, ...range }),
  }
}

const queue: Array<() => void> = []
let available = 2
async function limited<T>(operation: () => Promise<T>) {
  if (available) available--
  else await new Promise<void>(resume => queue.push(resume))
  try {
    return await operation()
  } finally {
    const next = queue.shift()
    if (next) next()
    else available++
  }
}

export async function playbackSnapshot(key: string, scope?: string, cos = false) {
  return isS3Mode() ? s3PlaybackSnapshot(key, scope, cos) : localSnapshot(key)
}

export async function verifiedPlayback(key: string, expected: { size: number; revision: string; blocks: PlaybackIndex },
  request: Request, head: boolean, cacheControl: string) {
  const snapshot = await playbackSnapshot(key)
  if (!snapshot) return null
  if (snapshot.size !== expected.size) throw new PlaybackMismatch('Unexpected playback size')
  if (!head) return verifiedRange(key, snapshot, expected.blocks, expected.revision, request, cacheControl, limited)
  const { size, revision } = expected
  if (!await limited(() => admitPlayback(snapshot, { bytes: size, sha256: revision }))) {
    throw new PlaybackMismatch('Unexpected playback digest')
  }
  const etag = '"' + revision + '"'
  const validator = request.headers.get('if-range')
  const header = !validator || validator === etag ? request.headers.get('range') : null
  const range = header ? parseDownloadRangeHeader(header, size) : null
  if (header && !range) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
  return new Response(null, { status: range ? 206 : 200, headers: {
    'Content-Type': 'video/mp4', 'Content-Length': String(range ? range.end - range.start + 1 : size),
    'Accept-Ranges': 'bytes', 'Cache-Control': cacheControl, ETag: etag,
    ...(range ? { 'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + size } : {}),
  } })
}
