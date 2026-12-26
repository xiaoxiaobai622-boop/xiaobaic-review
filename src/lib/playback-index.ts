import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'

// This is trusted build input. Never take block digests from the requested
// object or a client. Verify the entire existing recording in the same pass.
export const BLOCK_BYTES = 256 * 1024
export type PlaybackIndex = {
  revision: string
  size: number
  blockBytes: number
  hashes: string[]
}

export async function indexPlayback(file: string, expected: { playbackBytes: number; playbackSha256: string }): Promise<PlaybackIndex> {
  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat({ bigint: true })
    const size = Number(stat.size)
    if (!stat.isFile() || !Number.isSafeInteger(size) || size <= 0 || size !== expected.playbackBytes) {
      throw new Error('Playback file size mismatch')
    }
    const full = createHash('sha256')
    const hashes: string[] = []
    const block = Buffer.allocUnsafe(BLOCK_BYTES)
    for (let start = 0; start < size; start += BLOCK_BYTES) {
      const length = Math.min(BLOCK_BYTES, size - start)
      for (let cursor = 0; cursor < length;) {
        const { bytesRead } = await handle.read(block, cursor, length - cursor, start + cursor)
        if (!bytesRead) throw new Error('Short playback file')
        cursor += bytesRead
      }
      const bytes = block.subarray(0, length)
      full.update(bytes)
      hashes.push(createHash('sha256').update(bytes).digest('hex'))
    }
    const revision = full.digest('hex')
    const after = await handle.stat({ bigint: true })
    if (stat.ctimeNs !== after.ctimeNs || stat.size !== after.size || revision !== expected.playbackSha256) {
      throw new Error('Playback file changed or does not match the approved digest')
    }
    return { revision, size, blockBytes: BLOCK_BYTES, hashes }
  } finally {
    await handle.close()
  }
}
