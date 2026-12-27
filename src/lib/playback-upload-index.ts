import { PlaybackMismatch } from './playback-block-stream'
import { digest } from './playback-identity'
import { BLOCK_BYTES, type PlaybackIndex } from './playback-index'
import { downloadFile } from './storage'

export const uploadRevision = (key: string) => /\/playback\/([a-f0-9]{64})\/([a-f0-9]{64})\.mp4$/.exec(key)
export type ReadUploadReceipt = (key: string, limit: number) => AsyncIterable<Uint8Array>
export async function uploadIndex(key: string, bytes: bigint | null, read?: ReadUploadReceipt): Promise<PlaybackIndex> {
  const match = uploadRevision(key)
  if (!match || !bytes || bytes <= BigInt(0) || !Number.isSafeInteger(Number(bytes))) throw new PlaybackMismatch('Invalid source receipt')
  const blocks = Math.ceil(Number(bytes) / BLOCK_BYTES)
  const receipt = key + '.index.json'
  const stream = read ? read(receipt, 512 + blocks * 68) : await downloadFile(receipt)
  const parts: Buffer[] = []
  let length = 0
  for await (const part of stream) {
    length += part.length
    if (length > 512 + blocks * 68) throw new PlaybackMismatch('Oversized source receipt')
    parts.push(Buffer.from(part))
  }
  const raw = Buffer.concat(parts)
  if (digest(raw) !== match[1]) throw new PlaybackMismatch('Changed source receipt')
  const data = JSON.parse(raw.toString()) as PlaybackIndex
  if (data.revision !== match[2] || data.size !== Number(bytes) ||
      data.blockBytes !== BLOCK_BYTES || !Array.isArray(data.hashes) || data.hashes.length !== blocks ||
      !data.hashes.every(hash => /^[0-9a-f]{64}$/.test(hash))) throw new PlaybackMismatch('Wrong source receipt')
  return data
}
