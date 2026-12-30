import { s3DownloadFile } from './s3-storage'
import { isS3Mode } from './storage'
import { segmentTier } from './plan-media-probe'
import { isPreviewManifest } from './plan-preview'

type Part = { index: number; key: string; init?: string; map?: boolean }
type Playlist = { lines: string[]; parts: Part[]; children: string[] }
type Options = { root: string; hd: boolean; manifest?: string | null; part?: string | null }

function resolveKey(parent: string, uri: string) {
  const decoded = decodeURIComponent(uri.trim()).split(/[?#]/, 1)[0]
  if (!decoded || /[\u0000-\u001f\\:]/.test(decoded) || decoded.startsWith('//')) throw new Error('Invalid URI')
  const base = parent.slice(0, parent.lastIndexOf('/') + 1)
  const key = decoded.startsWith('/') ? decoded.slice(1) : base + decoded.replace(/^\.\//, '')
  if (!key.startsWith(base) || key.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Invalid key')
  return key
}

// Only the server reads storage keys. Clients receive manifest-bound indexes,
// never an origin URL that can outlive a change of team or share permissions.
export function parsePlaylist(path: string, text: string, hd: boolean): Playlist | null {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim())
  if (lines[0] !== '#EXTM3U') return null
  const parts: Part[] = []
  const children: string[] = []
  let variant: number | undefined
  let init: string | undefined
  let media = false
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index]
    if (!line) continue
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        if (variant !== undefined || media || init || parts.length) return null
        variant = index
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const match = /^#EXT-X-MAP:URI="([^"]+)"$/.exec(line)
        if (init || !match || children.length || parts.length) return null
        init = resolveKey(path, match[1])
        if (!/\.(mp4|m4s)$/i.test(init)) return null
        parts.push({ key: init, index, map: true })
      } else if (/URI\s*=|^#EXT-X-(KEY|BYTERANGE|PART|I-FRAMES-ONLY|SKIP|DEFINE):?/i.test(line)) {
        return null
      } else if (line.startsWith('#EXTINF:')) {
        if (variant !== undefined || children.length || media) return null
        media = true
      }
      continue
    }
    const key = resolveKey(path, line)
    if (variant !== undefined) {
      if (!/\.m3u8$/i.test(key) || children.length >= 8 || key === path) return null
      if (isPreviewManifest(lines[variant], hd)) {
        children.push(key)
        lines[index] = key
      } else {
        lines[index] = lines[variant] = ''
      }
      variant = undefined
    } else {
      if (!media || !(init ? /\.m4s$/i : /\.ts$/i).test(key)) return null
      parts.push({ index, key, init })
      media = false
    }
  }
  if (media || variant !== undefined || (!children.length && !parts.some(part => !part.map))) return null
  return { lines, parts, children }
}

const reads = new Map<string, Promise<Buffer>>()
async function read(key: string, limit: number): Promise<Buffer> {
  const id = limit + ':' + key
  const current = reads.get(id)
  if (current) return current
  const task = (async () => {
    const stream = await s3DownloadFile(key)
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      size += chunk.length
      if (size > limit) throw new Error('Oversize HLS object')
      chunks.push(chunk)
    }
    if (!size) throw new Error('Empty HLS object')
    return Buffer.concat(chunks)
  })().finally(() => reads.delete(id))
  reads.set(id, task)
  return task
}

async function playlist(path: string, hd: boolean) {
  return parsePlaylist(path, (await read(path, 1024 * 1024)).toString('utf8'), hd)
}

async function verifiedPart(list: Playlist, part: Part, hd: boolean) {
  const media = part.map ? list.parts.find(item => !item.map) : part
  if (!media) return null
  const [data, init] = await Promise.all([
    read(media.key, 24 * 1024 * 1024),
    media.init ? read(media.init, 1024 * 1024) : null,
  ])
  if (init && (init.includes('mdat') || !init.includes('moov') || !data.includes('moof'))) return null
  if (!init && (data[0] !== 0x47 || data[188] !== 0x47)) return null
  const tier = await segmentTier(init ? Buffer.concat([init, data]) : data)
  if (!tier || (tier === '1080p' && !hd)) return null
  return { bytes: part.map ? init! : data, mime: init ? 'video/mp4' : 'video/mp2t' }
}

async function firstAllowed(list: Playlist | null, hd: boolean) {
  const first = list?.parts.find(part => !part.map)
  return Boolean(list && first && await verifiedPart(list, first, hd))
}

// Bound in-memory media independently of the number of requests. Do not
// prefetch every segment of a long upload to decide whether it may start.
let activeReads = 0
const queue: Array<() => void> = []
export async function readPlanHls(options: Options, token: string) {
  if (activeReads >= 4) {
    if (queue.length >= 64) return null
    await new Promise<void>(resume => queue.push(resume))
  }
  activeReads++
  try {
    return await loadHls(options, token)
  } finally {
    activeReads--
    queue.shift()?.()
  }
}

async function loadHls({ root, hd, manifest, part }: Options, token: string) {
  if (!isS3Mode() || !root || !/\.m3u8$/i.test(root)) return null
  try {
    const master = await playlist(root, hd)
    if (!master || (manifest && !master.children.includes(manifest))) return null
    const list = manifest ? await playlist(manifest, hd) : master
    if (!list || (manifest && list.children.length)) return null
    if (part != null) {
      const entry = list.parts.find(item => String(item.index) === part)
      return entry ? await verifiedPart(list, entry, hd) : null
    }
    const endpoint = '/api/content/' + encodeURIComponent(token) + '?'
    const prefix = manifest ? 'manifest=' + encodeURIComponent(manifest) + '&' : ''
    if (list.children.length) {
      for (const child of list.children) {
        if (!await firstAllowed(await playlist(child, hd), hd)) return null
      }
      list.lines = list.lines.map(line => list.children.includes(line) ? endpoint + 'manifest=' + encodeURIComponent(line) : line)
    } else {
      if (!await firstAllowed(list, hd)) return null
      for (const entry of list.parts) {
        const url = endpoint + prefix + 'part=' + entry.index
        list.lines[entry.index] = entry.map ? '#EXT-X-MAP:URI="' + url + '"' : url
      }
    }
    return { manifest: list.lines.filter(Boolean).join('\n') + '\n' }
  } catch { return null }
}

export async function canIssueHls(root: string | null, hd: boolean) {
  return !!root && Boolean(await readPlanHls({ root, hd }, ''))
}
