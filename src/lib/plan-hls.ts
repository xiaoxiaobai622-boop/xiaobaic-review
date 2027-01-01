import { s3DownloadFile, s3ProgressiveHead } from './s3-storage'
import { assertPlaylistLine, playlistKey } from './cdn-playlist'
import { cdnMediaUrl, mediaCdnEnabled, MediaDeliveryError } from './media-cdn'
import { digest } from './playback-identity'
import { isS3Mode } from './storage'
import { logMessage } from './logging'
import { segmentTier } from './plan-media-probe'
import { isPreviewManifest } from './plan-preview'

type Part = { index: number; key: string; init?: string; map?: boolean }
type Playlist = { lines: string[]; parts: Part[]; children: string[] }
type Options = { root: string; hd: boolean; manifest?: string | null; part?: string | null; object?: string | null }

function partIdentity(path: string, part: Part) {
  return digest(JSON.stringify([path, part.index, part.key, part.init, !!part.map]))
}

// Only the server reads storage keys. Clients receive manifest-bound indexes,
// never an origin URL that can outlive a change of team or share permissions.
export function parsePlaylist(path: string, text: string, hd: boolean, root = path): Playlist | null {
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
    assertPlaylistLine(line)
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        if (variant !== undefined || media || init || parts.length) return null
        variant = index
      } else if (line.startsWith('#EXT-X-MAP:')) {
        const match = /^#EXT-X-MAP:URI="([^"]+)"$/.exec(line)
        if (init || !match || children.length || parts.length) return null
        init = playlistKey(root, path, match[1])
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
    const key = playlistKey(root, path, line)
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

// Manifests remain private origin data. The server is the only CDN client for
// restricted segments. Check the current object before measuring these bytes.
async function readSegment(key: string, limit: number): Promise<Buffer> {
  const signal = AbortSignal.timeout(10_000)
  const current = await s3ProgressiveHead(key, signal)
  if (!current || current.size > limit) throw new MediaDeliveryError(409, 'HLS_OBJECT_UNAVAILABLE')
  const response = await fetch(cdnMediaUrl(key, 60), {
    signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
    headers: { 'If-Match': current.etag, 'Accept-Encoding': 'identity' },
  })
  const h = response.headers
  const aws = h.get('x-amz-version-id')
  const cos = h.get('x-cos-version-id')
  const version = aws || cos
  if (!response.body || response.status !== 200 || h.has('content-range') ||
      (h.has('content-encoding') && h.get('content-encoding') !== 'identity') ||
      (aws && cos && aws !== cos) || (version && version !== 'null' ? version : undefined) !== current.versionId ||
      h.get('etag') !== current.etag || h.get('content-length') !== String(current.size)) {
    await response.body?.cancel().catch(() => {})
    throw new MediaDeliveryError(response.status === 200 ? 409 : 503, 'HLS_UPSTREAM_REFUSED')
  }
  const data = Buffer.alloc(current.size)
  let offset = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      if (offset + part.value.length > data.length) throw new MediaDeliveryError(409)
      data.set(part.value, offset)
      offset += part.value.length
    }
  } finally { await reader.cancel().catch(() => {}) }
  if (offset !== current.size) throw new MediaDeliveryError(409)
  return data
}

const reads = new Map<string, Promise<Buffer>>()
async function read(key: string, limit: number): Promise<Buffer> {
  const id = limit + ':' + key
  const current = reads.get(id)
  if (current) return current
  const task = (async () => {
    if (!/\.m3u8$/i.test(key) && mediaCdnEnabled()) return readSegment(key, limit)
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

async function playlist(path: string, hd: boolean, root = path) {
  return parsePlaylist(path, (await read(path, 1024 * 1024)).toString('utf8'), hd, root)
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

async function loadHls({ root, hd, manifest, part, object }: Options, token: string) {
  if (!isS3Mode() || !root || !/\.m3u8$/i.test(root)) return null
  try {
    const master = await playlist(root, hd)
    if (!master || (manifest && !master.children.includes(manifest))) return null
    const list = manifest ? await playlist(manifest, hd, root) : master
    if (!list || (manifest && list.children.length)) return null
    if (part != null) {
      const entry = list.parts.find(item => String(item.index) === part)
      return entry && object === partIdentity(manifest || root, entry) ? await verifiedPart(list, entry, hd) : null
    }
    if (object != null) return null
    const endpoint = '/api/content/' + encodeURIComponent(token) + '?'
    const prefix = manifest ? 'manifest=' + encodeURIComponent(manifest) + '&' : ''
    if (list.children.length) {
      for (const child of list.children) {
        if (!await firstAllowed(await playlist(child, hd, root), hd)) return null
      }
      list.lines = list.lines.map(line => list.children.includes(line) ? endpoint + 'manifest=' + encodeURIComponent(line) : line)
    } else {
      if (!await firstAllowed(list, hd)) return null
      for (const entry of list.parts) {
        const url = endpoint + prefix + 'part=' + entry.index + '&object=' + partIdentity(manifest || root, entry)
        list.lines[entry.index] = entry.map ? '#EXT-X-MAP:URI="' + url + '"' : url
      }
    }
    return { manifest: list.lines.filter(Boolean).join('\n') + '\n' }
  } catch (error) {
    // Deny malformed lists and failed probes; distinguish transport outages
    // from an entitlement refusal at the byte endpoint.
    if (error instanceof MediaDeliveryError) throw error
    throw new MediaDeliveryError(503, 'HLS_UPSTREAM_UNAVAILABLE')
  }
}

export async function canIssueHls(root: string | null, hd: boolean) {
  if (!root) return false
  try {
    const manifest = await readPlanHls({ root, hd }, '')
    if (!manifest) {
      logMessage('[HLS] canIssueHls rejected', { root, hd, reason: 'invalid_playlist_or_segment' })
      return false
    }
    return true
  } catch (error) {
    logMessage('[HLS] canIssueHls rejected', {
      root,
      hd,
      reason: error instanceof MediaDeliveryError ? error.code : error instanceof Error ? error.message : 'invalid_playlist_or_segment',
    })
    return false
  }
}
