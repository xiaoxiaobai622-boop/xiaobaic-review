import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { getFilePath, getVideoProbeSource, isS3Mode } from './storage'
import { s3PlaybackSnapshot } from './s3-storage'
import { within720 } from './plan-preview'

type Tier = '720p' | '1080p'
type Size = { width: number; height: number }
function tier({ width, height }: Size): Tier | null {
  if (within720(width, height)) return '720p'
  return Math.min(width, height) === 1080 && Math.max(width, height) <= 1920 ? '1080p' : null
}

// Cache only media measurements, never the team's permission or a signed URL.
const measured = new Map<string, Tier>()
const pending = new Map<string, Promise<Tier | null>>()
const waiting: Array<() => void> = []
let active = 0

async function measure(id: string, input: Buffer | string): Promise<Tier | null> {
  if (active >= 4) {
    if (waiting.length >= 24) return null
    await new Promise<void>(resume => waiting.push(resume))
  }
  active++
  try {
    const segment = Buffer.isBuffer(input)
    const args = ['-v', 'error', '-max_alloc', '67108864', '-protocol_whitelist', segment ? 'pipe' : isS3Mode() ? 'http,https,tcp,tls' : 'file',
      '-format_whitelist', segment ? 'mpegts,mov' : 'mov', '-threads', '2', '-select_streams', 'v',
      '-show_entries', segment ? 'frame=width,height:stream=width,height' : 'stream=width,height',
      '-of', 'json', '-i', segment ? 'pipe:0' : input]
    const result = await new Promise<Tier | null>(resolve => {
      const proc = execFile('ffprobe', args, { timeout: 12000, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' },
        (error, stdout, stderr) => {
          if (error || stderr.trim()) return resolve(null)
          try {
            const { streams, frames } = JSON.parse(stdout) as { streams: Size[]; frames?: Size[] }
            const actual = streams?.length === 1 ? tier(streams[0]) : null
            if (segment && (!frames?.length || frames.some(frame => tier(frame) !== actual))) return resolve(null)
            resolve(actual)
          } catch { resolve(null) }
        })
      proc.stdin?.on('error', () => resolve(null))
      proc.stdin?.end(segment ? input : undefined)
    })
    if (result) {
      if (measured.size >= 4096) measured.delete(measured.keys().next().value!)
      measured.set(id, result)
    }
    return result
  } finally {
    active--
    waiting.shift()?.()
  }
}

function probe(id: string, input: Buffer | string): Promise<Tier | null> {
  const cached = measured.get(id)
  if (cached) return Promise.resolve(cached)
  const current = pending.get(id)
  if (current) return current
  const task = measure(id, input).finally(() => pending.delete(id))
  pending.set(id, task)
  return task
}

export function segmentTier(bytes: Buffer) {
  return probe('segment:' + createHash('sha256').update(bytes).digest('hex'), bytes)
}

export async function previewMatches(path: string, quality: Tier): Promise<boolean> {
  try {
    let revision: string | undefined
    if (isS3Mode()) {
      const object = await s3PlaybackSnapshot(path)
      if (!object || object.size <= 0) return false
      revision = object.version
    } else {
      const file = await stat(getFilePath(path), { bigint: true })
      if (!file.isFile() || !file.size) return false
      revision = [path, file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join(':')
    }
    const input = await getVideoProbeSource(path)
    if (!revision) return await measureUncached(input) === quality
    return await probe('mp4:' + revision, input) === quality
  } catch { return false }
}

async function measureUncached(input: string) {
  const key = 'volatile:' + crypto.randomUUID()
  try { return await measure(key, input) } finally { measured.delete(key) }
}
