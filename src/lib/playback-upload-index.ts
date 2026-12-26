import { digest } from './playback-identity'
import { BLOCK_BYTES, type PlaybackIndex } from './playback-index'
import { downloadFile } from './storage'

export const uploadRevision = (key: string) => /\/playback\/([a-f0-9]{64})\/([a-f0-9]{64})\.mp4$/.exec(key)
export async function uploadIndex(key: string, bytes: bigint | null): Promise<PlaybackIndex> {
  const match = uploadRevision(key)
  if (!match || !bytes || bytes <= BigInt(0) || !Number.isSafeInteger(Number(bytes))) throw new Error('Invalid source receipt')
  const blocks = Math.ceil(Number(bytes) / BLOCK_BYTES)
  const stream = await downloadFile(key + '.index.json')
  const parts: Buffer[] = []
  let length = 0
  for await (const part of stream) {
    length += part.length
    if (length > 512 + blocks * 68) throw new Error('Oversized source receipt')
    parts.push(Buffer.from(part))
  }
  const raw = Buffer.concat(parts)
  if (digest(raw) !== match[1]) throw new Error('Changed source receipt')
  const data = JSON.parse(raw.toString()) as PlaybackIndex
  if (data.revision !== match[2] || data.size !== Number(bytes) ||
      data.blockBytes !== BLOCK_BYTES || data.hashes.length !== blocks) throw new Error('Wrong source receipt')
  return data
}
