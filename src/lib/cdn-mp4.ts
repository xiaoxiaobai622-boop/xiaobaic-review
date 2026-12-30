import type { BufferIssue } from './mp4-buffer-error'
import { videoImpact, type ConfirmRange } from './mp4-impact'
import { playbackIndex } from './mp4-fragments'
import { readMediaPage } from '../../public/media-range-v1.js'
import { mp4Fragment, UnsupportedIndex, type ReadBytes } from './mp4-index'

export type PageIncident = {
  id: string
  fault: string
  integrityMismatch?: boolean
  started: number
  start?: number
  end?: number
  missing?: number
  cancelled?: boolean
  status: number
  result: number
  renewed: boolean
}
export type RangeNotice = Pick<PageIncident, 'id' | 'status' | 'fault' | 'started'>
type Plan = {
  identity: string
  size: number
  validator: string
  etag: string
  type: string
  start: number
  end: number
  immutable: boolean
  url?: string
}
type Hooks = {
  ready: () => Promise<void>
  noticed?: (detail: RangeNotice) => void
  fault: (detail: PageIncident) => ConfirmRange | void
  refused: (status: number, source?: MediaSource, issue?: BufferIssue) => void
  native: () => void
  indexed?: (index: Index) => void
}
type Index = Awaited<ReturnType<typeof playbackIndex>>
const conflict = () => Object.assign(new Error('Media identity mismatch'), { status: 409 })

// Only one in-flight page. Cache a few *verified* ranges of the currently
// authorized object in the attachment. No browser storage or URL persistence.
function openFile(address: string, hooks: Hooks) {
  const url = new URL(address)
  url.searchParams.set('_edge', '1')
  let size = 0, bound = '', validator = ''
  const blocks: { start: number; data: Uint8Array }[] = []
  let bytes = 0
  // Keep only unresolved incidents, not media. Initial index reads and
  // later prefetch both run before an append proves what the page contained.
  const pending = new Map<ConfirmRange, NonNullable<ReturnType<typeof videoImpact>>>()
  async function page(at: number, signal: AbortSignal) {
    // An audio packet can start just before the video that caused this
    // fetch. Align to the smallest server page and avoid requesting bytes
    // that a still-cached neighbour already covers.
    const stride = 512 * 1024
    let start = Math.floor(at / stride) * stride
    let end = size
    for (const block of blocks) {
      const stop = block.start + block.data.length
      if (stop <= at) start = Math.max(start, stop)
      if (block.start > at) end = Math.min(end, block.start)
    }
    await hooks.ready()
    signal.throwIfAborted()
    const headers = new Headers()
    if (validator) headers.set('If-Range', validator)
    const req = new Request(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(16000)]), headers })
    const { plan, data }: { plan: Plan; data: Uint8Array } =
      await readMediaPage(req, 'bytes=' + start + '-' + (end && end < size ? end - 1 : ''), (detail: PageIncident) => {
        if (signal.aborted && !detail.cancelled) return
        const confirm = hooks.fault(detail)
        if (confirm && pending.size < 16) {
          const impact = videoImpact(detail)
          if (impact) pending.set(confirm, impact)
        }
      }, hooks.noticed)
    signal.throwIfAborted()
    // The server binds project, permission, rendition, path and revision.
    // Independently refuse any cross-page change, including ETag-only files.
    const key = JSON.stringify([plan.identity, plan.validator, plan.etag, plan.type, plan.immutable,
      // Private v2 pages carry no storage address. Their server identity
      // already includes the full key, version, ETag, bucket and size.
      plan.url ? new URL(plan.url).pathname : url.pathname, plan.size])
    if ((bound && key !== bound) || plan.start !== start || plan.end < at ||
        data.length !== plan.end - start + 1) throw conflict()
    size = plan.size
    validator = plan.validator
    bound = key
    const block = { start, data }
    blocks.push(block)
    bytes += data.buffer.byteLength
    while (bytes > 16 * 1024 * 1024 && blocks.length > 1) bytes -= blocks.shift()!.data.buffer.byteLength
    return block
  }
  const reader = (signal: AbortSignal): ReadBytes => async (start, end) => {
    if (start < 0 || end > size || start >= end || end - start > 16 * 1024 * 1024) throw conflict()
    const result = new Uint8Array(end - start)
    let at = start
    while (at < end) {
      signal.throwIfAborted()
      const entry = blocks.find(b => at >= b.start && at < b.start + b.data.length) ?? await page(at, signal)
      const part = entry.data.subarray(at - entry.start, end - entry.start)
      if (!part.length) throw conflict()
      result.set(part, at - start)
      at += part.length
    }
    return result
  }
  return {
    async index(signal: AbortSignal) {
      await page(0, signal)
      return playbackIndex(size, reader(signal))
    },
    reader,
    sample(position: number, size: number, pts: number) {
      for (const impact of pending.values()) impact.add(position, size, pts)
    },
    appended(index: Index, pos: number) {
      for (const [confirm, impact] of pending) {
        if ('pair' in index) {
          // A page often includes several moof/mdat pairs. Collect their
          // trun positions and times through the final intersecting pair.
          const next = index.groups[pos + 1]
          if (next && next.offset <= impact.end) continue
        } else impact.table(index.tracks[0])
        pending.delete(confirm)
        const proof = impact.finish()
        if (proof) confirm(proof)
      }
    },
    discard() { pending.clear() },
    clear() { pending.clear(); blocks.length = bytes = 0 },
  }
}

class BufferOperationError extends Error {
  constructor(readonly issue: BufferIssue) { super('MP4 buffer rejected') }
}

function update(buffer: SourceBuffer, signal: AbortSignal, start: () => void, stage: BufferIssue['stage'] = 'mp4-append') {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const stop = () => {
      buffer.removeEventListener('error', fail)
      buffer.removeEventListener('abort', fail)
      buffer.removeEventListener('updateend', finish)
      signal.removeEventListener('abort', fail)
    }
    const fail = (event?: Event) => {
      stop()
      if (signal.aborted) { reject(signal.reason); return }
      const bufferSignal = event?.type === 'error' ? 'error' : event?.type === 'abort' ? 'abort' : 'exception'
      reject(new BufferOperationError({ stage, bufferSignal }))
    }
    const finish = () => { stop(); resolve() }
    buffer.addEventListener('error', fail)
    buffer.addEventListener('abort', fail)
    buffer.addEventListener('updateend', finish)
    signal.addEventListener('abort', fail, { once: true })
    try { start() } catch { fail() }
  })
}

// VOD, one MediaSource for the lifetime of the user's selection. Only an
// explicit seek can move the read cursor away from the sequential groups.
export function attachCdnMp4(video: HTMLVideoElement, address: string, hooks: Hooks) {
  const owner = new AbortController()
  const { signal } = owner
  const file = openFile(address, hooks)
  let media: MediaSource | undefined
  let object: string | undefined
  let read: AbortController | undefined
  let failed = false
  const close = () => {
    owner.abort()
    read?.abort()
    file.clear()
    if (object) URL.revokeObjectURL(object)
    object = undefined
  }
  const fail = (error: unknown) => {
    if (failed || signal.aborted) return
    failed = true
    const code = Number((error as { status?: number })?.status)
    hooks.refused(Number.isInteger(code) && code >= 400 && code < 600 ? code : 0, media,
      error instanceof BufferOperationError ? error.issue : undefined)
    close()
  }
  async function start(index: Index, source: MediaSource) {
    if (signal.aborted) return
    const { groups, tracks, duration } = index
    source.duration = duration
    const buffers = tracks.map(t => {
      const buffer = source.addSourceBuffer(t.mime)
      buffer.timestampOffset = t.offset / t.scale
      return buffer
    })
    await Promise.all(buffers.map((b, i) => update(b, signal, () => b.appendBuffer(tracks[i].init))))
    let pos = 0, first = 0, sequence = 0, retained = 0
    let busy = false, pending = false, seek = false
    const evict = async (start: number, end: number) => {
      if (end <= start) return
      await Promise.all(buffers.map(b => update(b, signal, () => b.remove(start, end), 'mp4-remove')))
    }
    const run = async () => {
      while (!signal.aborted && !video.error) {
        const at = video.currentTime
        if (seek) {
          seek = false
          let to = 0
          while (to + 1 < groups.length && groups[to + 1].time <= at) to++
          if (to < first || to >= pos || !buffers.every(b => contains(b.buffered, at))) {
            if (pos > first) await evict(0, duration + 1)
            // The first AAC packet of a multiplexed fragment can lag
            // its video sync sample. Preroll when seeking near that edge.
            if ('pair' in index && to > 0 && at - groups[to].time < 0.5) to--
            pos = first = to
            retained = 0
          }
          if (seek) continue
        }
        if (pos >= groups.length) {
          if (source.readyState === 'open') source.endOfStream()
          return
        }
        const group = groups[pos]
        if (pos > first && (video.paused || group.time > at + 14)) return
        // Evict complete old GOPs only. Keep the group covering the clock
        // and the preceding one for frame stepping and small backward seeks.
        let next = first
        while (next + 2 < pos && groups[next + 2].time <= at &&
            (groups[next + 1].time < at - 12 || retained + group.bytes > 36 * 1024 * 1024)) {
          retained -= groups[next++].bytes
        }
        if (next !== first) {
          await evict(0, groups[next].time)
          first = next
          if (seek) continue
        }
        if (retained + group.bytes > 48 * 1024 * 1024) return
        read = new AbortController()
        const local = read
        const bytes = file.reader(AbortSignal.any([signal, local.signal]))
        const chunks: Uint8Array<ArrayBuffer>[] = []
        try {
          if ('pair' in index) {
            chunks.push(await index.pair(pos, bytes, file.sample))
          } else {
            const packet = index.groups[pos]
            for (const [i, t] of index.tracks.entries()) {
              chunks.push(await mp4Fragment(t, packet.first[i], packet.end[i], sequence + 1, bytes))
            }
          }
        } catch (error) {
          if (local.signal.aborted && seek) continue
          throw error
        } finally { read = undefined }
        if (seek) continue
        await Promise.all(buffers.map((b, i) => update(b, signal, () => b.appendBuffer(chunks[i]))))
        if (!seek && !signal.aborted) file.appended(index, pos)
        retained += group.bytes
        pos++
        sequence++
      }
    }
    function pump() {
      if (signal.aborted || failed) return
      if (busy) { pending = true; return }
      busy = true
      pending = false
      void run().catch(fail).finally(() => {
        busy = false
        if (pending) pump()
      })
    }
    video.addEventListener('seeking', () => {
      seek = true
      file.discard()
      read?.abort()
      pump()
    }, { signal })
    for (const type of ['play', 'timeupdate', 'waiting', 'seeked']) video.addEventListener(type, pump, { signal })
    pump()
  }
  void file.index(signal).then(index => {
    if (signal.aborted) return
    if (!index.tracks.every(t => MediaSource.isTypeSupported(t.mime))) throw new UnsupportedIndex()
    hooks.indexed?.(index)
    const source = new MediaSource()
    media = source
    source.addEventListener('sourceopen', () => { void start(index, source).catch(fail) }, { once: true, signal })
    object = URL.createObjectURL(source)
    video.src = object
  }).catch(error => {
    // This capability decision is allowed only before the first src. A
    // refused grant, malformed plan, failed Range or decoder error is final.
    if (!signal.aborted && !object && error instanceof UnsupportedIndex) {
      close()
      hooks.native()
    } else fail(error)
  })
  return close
}

function contains(ranges: TimeRanges, t: number) {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= t && t < ranges.end(i)) return true
  }
  return false
}
