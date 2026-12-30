import {
  atoms, clock, code, codec, get, maxFragment, requireIndex, u32, u64, view,
  FragmentedIndex, mp4Index, UnsupportedIndex, type Atom, type Bytes, type ReadBytes,
} from './mp4-index'

// Clear, self-contained fragmented MP4. Append the original init segment and
// moof/mdat pairs byte for byte. Use the random access table, never a bit-rate
// estimate or a scan of the whole video, for an out-of-buffer seek.
type Track = { id: number; video: boolean; scale: number; codec: string; defaults: Bytes }
type Entry = { offset: number; time: number; ticks: number }
type Group = Entry & { bytes: number }
const badIndex = () => Object.assign(new Error('Inconsistent MP4 fragment'), { status: 409 })
function valid(ok: unknown): asserts ok { if (!ok) throw badIndex() }

function trackHeader(container: Atom, defaults: Atom[]) {
  const track = atoms(container.data)
  const tkhd = get(track, 'tkhd').data
  const id = u32(tkhd, tkhd[0] === 1 ? 20 : 12)
  const mdia = atoms(get(track, 'mdia').data)
  const kind = code(get(mdia, 'hdlr').data, 8)
  requireIndex(id > 0 && !track.some(x => x.type === 'edts') && (kind === 'vide' || kind === 'soun'))
  const minf = atoms(get(mdia, 'minf').data)
  const stbl = atoms(get(minf, 'stbl').data)
  const trex = defaults.filter(x => x.type === 'trex' && u32(x.data, 4) === id)
  requireIndex(trex.length === 1 && u32(trex[0].data, 8) === 1 && u32(get(stbl, 'stsz').data, 8) === 0)
  const video = kind === 'vide'
  return { id, video, scale: clock(get(mdia, 'mdhd')).scale, defaults: trex[0].data, minf, stbl }
}

function description(container: Atom, defaults: Atom[]): Track {
  const { id, video, scale, defaults: trex, minf, stbl } = trackHeader(container, defaults)
  const refs = get(atoms(get(minf, 'dinf').data), 'dref').data
  requireIndex(u32(refs, 4) === 1 && u32(get(atoms(refs, 8), 'url ').data) === 1)
  return { id, video, scale, defaults: trex, codec: codec(get(stbl, 'stsd'), video) }
}

function randomAccess(table: Atom, video: Track) {
  const b = table.data
  const wide = b[0] === 1
  const fields = u32(b, 8)
  const count = u32(b, 12)
  const width = (wide ? 16 : 8) + 3 + ((fields >> 4) & 3) + ((fields >> 2) & 3) + (fields & 3)
  valid(b[0] <= 1 && count > 0 && count <= 50000 && 16 + count * width === b.length)
  const getInt = wide ? u64 : u32
  const entries: Entry[] = []
  for (let i = 0; i < count; i++) {
    const pos = 16 + i * width
    const ticks = getInt(b, pos)
    const offset = getInt(b, pos + (wide ? 8 : 4))
    valid(!i || (offset > entries[i - 1].offset && ticks > entries[i - 1].ticks))
    entries.push({ offset, time: ticks / video.scale, ticks })
  }
  return entries
}

// A global, single-level sidx can also address self-contained random access
// fragments without a trailing mfra. Refuse hierarchical or partial tables.
function segmentIndex(index: Atom, end: number, first: number, size: number, video: Track) {
  const b = index.data
  const wide = b[0] === 1
  const scale = u32(b, 8)
  requireIndex(b[0] <= 1 && u32(b, 4) === video.id && scale === video.scale)
  const getInt = wide ? u64 : u32
  let ticks = getInt(b, 12)
  let offset = end + getInt(b, wide ? 20 : 16)
  const pos = wide ? 32 : 24
  const count = view(b).getUint16(pos - 2)
  requireIndex(count && count <= 50000 && pos + count * 12 === b.length && offset === first)
  const entries: Entry[] = []
  for (let i = 0; i < count; i++) {
    const at = pos + 12 * i
    const bytes = u32(b, at)
    const duration = u32(b, at + 4)
    requireIndex(bytes && bytes <= maxFragment && duration && (u32(b, at + 8) >>> 31))
    entries.push({ offset, time: ticks / scale, ticks })
    offset += bytes
    ticks += duration
  }
  requireIndex(offset === size)
  return entries
}

async function directory(size: number, first: number, header: Atom[], video: Track, read: ReadBytes) {
  const tail = await read(size - 16, size)
  if (code(tail, 4) === 'mfro' && u32(tail) === 16) {
    const bytes = u32(tail, 12)
    valid(bytes > 24 && bytes < size - first)
    requireIndex(bytes <= 4 * 1024 * 1024)
    const end = size - bytes
    const data = await read(end, size)
    const tables = atoms(get(atoms(data), 'mfra').data)
    const videoTable = tables.filter(x => x.type === 'tfra' && u32(x.data, 4) === video.id)
    requireIndex(videoTable.length === 1)
    return { end, entries: randomAccess(videoTable[0], video) }
  }
  let end = 0
  for (const atom of header) {
    end += atom.raw.length
    if (atom.type === 'sidx' && u32(atom.data, 4) === video.id) {
      return { end: size, entries: segmentIndex(atom, end, first, size, video) }
    }
  }
  throw new UnsupportedIndex('No global fragment directory')
}

type VisitSample = (position: number, size: number, pts: number) => void

function inspectPair(header: Bytes, group: Group, tracks: Track[], next?: Group, sample?: VisitSample) {
  const length = u32(header)
  valid(code(header, 4) === 'moof' && length >= 16 && length + 8 <= header.length &&
    code(header, length + 4) === 'mdat' && u32(header, length) === group.bytes - length)
  const pairs = atoms(header.subarray(8, length)).filter(x => x.type === 'traf')
  valid(pairs.length === tracks.length)
  const ids = new Set<number>()
  const ranges: [number, number][] = []
  let duration = 0
  for (const pair of pairs) {
    const children = atoms(pair.data)
    const tfhd = get(children, 'tfhd').data
    const flags = u32(tfhd)
    const id = u32(tfhd, 4)
    const t = tracks.find(track => track.id === id)
    valid(t && !ids.has(id))
    ids.add(id)
    // All data offsets must be relative to this moof. Check sample sizes,
    // decode times and random access before passing this pair to the browser.
    requireIndex((flags & 0x020000) && !(flags & ~0x02003a))
    let p = 8
    const take = () => { p += 4; return u32(tfhd, p - 4) }
    if (flags & 2) valid(take() === 1)
    const ticks = flags & 8 ? take() : u32(t.defaults, 12)
    const size = flags & 16 ? take() : u32(t.defaults, 16)
    const defaultFlags = flags & 32 ? take() : u32(t.defaults, 20)
    const tfdt = get(children, 'tfdt').data
    valid(tfdt[0] <= 1 && p === tfhd.length)
    let decode = tfdt[0] === 1 ? u64(tfdt, 4) : u32(tfdt, 4)
    const run = get(children, 'trun').data
    const f = u32(run) & 0xffffff
    const count = u32(run, 4)
    requireIndex(run[0] <= 1 && (f & 1) && !(f & ~0xf05) && count && count <= 4096)
    const at = view(run).getInt32(8)
    let end = at
    let i = 12
    const word = () => { i += 4; return u32(run, i - 4) }
    const firstFlags = f & 4 ? word() : defaultFlags
    for (let n = 0; n < count; n++) {
      const step = f & 0x100 ? word() : ticks
      const bytes = f & 0x200 ? word() : size
      const sampleFlags = f & 0x400 ? word() : firstFlags
      let delay = f & 0x800 ? word() : 0
      if (run[0]) delay |= 0
      valid(step && bytes && Math.abs(delay) <= 2 * t.scale)
      if (n === 0) {
        if (t.video) {
          valid(!(sampleFlags & 0x10000) && (decode === group.ticks || decode + delay === group.ticks))
        } else valid(Math.abs(decode / t.scale - group.time) < 0.5)
      }
      duration = Math.max(duration, (decode + delay + step) / t.scale)
      if (t.video && sample) sample(group.offset + end, bytes, (decode + delay) / t.scale)
      decode += step
      end += bytes
    }
    valid(i === run.length && end <= group.bytes && Number.isSafeInteger(decode))
    if (next && t.video) valid(Math.abs(decode / t.scale - next.time) <= 0.25)
    ranges.push([at, end])
  }
  ranges.sort((a, b) => a[0] - b[0])
  let start = length + 8
  for (const [a, b] of ranges) { valid(a === start); start = b }
  valid(start === group.bytes && duration > group.time && duration - group.time <= 12.5)
  return duration
}

// Only for correlating a service-worker repair with the frames it replaced.
// No mdat payload, signed URL or codec data is needed for this calculation.
export function visitFragmentSamples(movie: Bytes, pairs: { offset: number; header: Bytes }[], sample: VisitSample) {
  const boxes = atoms(movie)
  const defaults = atoms(get(boxes, 'mvex').data)
  const tracks = boxes.filter(x => x.type === 'trak').map(x => ({ ...trackHeader(x, defaults), codec: '' }))
  const video = tracks.find(t => t.video)
  valid(video && tracks.length <= 2 && tracks.filter(t => t.video).length === 1)
  for (const { header, offset } of pairs) {
    const size = u32(header)
    valid(size + 8 === header.length && Number.isSafeInteger(offset) && offset >= 0)
    const bytes = size + u32(header, size)
    const traf = atoms(header.subarray(8, size)).find(t => t.type === 'traf' &&
      u32(get(atoms(t.data), 'tfhd').data, 4) === video.id)
    valid(traf && bytes <= maxFragment)
    const tfdt = get(atoms(traf.data), 'tfdt').data
    const ticks = tfdt[0] === 1 ? u64(tfdt, 4) : u32(tfdt, 4)
    inspectPair(header, { offset, time: ticks / video.scale, ticks, bytes }, tracks, undefined, sample)
  }
}

async function fragmented(size: number, first: number, read: ReadBytes) {
  requireIndex(first > 8 && first <= 4 * 1024 * 1024)
  const header = atoms(await read(0, first))
  const moov = get(header, 'moov')
  const ftyp = get(header, 'ftyp')
  const init = new Uint8Array(ftyp.raw.length + moov.raw.length)
  init.set(ftyp.raw); init.set(moov.raw, ftyp.raw.length)
  const movie = atoms(moov.data)
  const defaults = atoms(get(movie, 'mvex').data)
  const tracks = movie.filter(x => x.type === 'trak').map(x => description(x, defaults))
    .sort((a, b) => +b.video - +a.video)
  const video = tracks[0]
  requireIndex(tracks.length <= 2 && video?.video && !tracks[1]?.video)
  const { entries, end } = await directory(size, first, header, video, read)
  valid(entries[0].offset === first && entries[0].time <= 0.25)
  const groups = entries.map((item, i) => {
    const next = entries[i + 1]
    const bytes = (next?.offset ?? end) - item.offset
    valid(bytes >= 24)
    requireIndex(bytes <= maxFragment && (!next || next.time - item.time <= 12))
    return { ...item, bytes }
  })
  const last = groups.at(-1)!
  const head = await read(last.offset, last.offset + 8)
  const length = u32(head)
  valid(length >= 16 && length + 8 <= last.bytes)
  requireIndex(length <= 1024 * 1024)
  const duration = inspectPair(await read(last.offset, last.offset + length + 8), last, tracks)
  const mime = 'video/mp4; codecs="' + tracks.map(t => t.codec).join(',') + '"'
  return {
    duration, groups, tracks: [{ mime, init, offset: 0, scale: video.scale }],
    async pair(index: number, reader: ReadBytes, sample?: VisitSample) {
      const group = groups[index]
      const data = await reader(group.offset, group.offset + group.bytes)
      valid(data.length === group.bytes)
      try { inspectPair(data, group, tracks, groups[index + 1], sample) } catch { throw badIndex() }
      valid(data.buffer instanceof ArrayBuffer)
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    },
  }
}

export async function playbackIndex(size: number, read: ReadBytes) {
  try { return await mp4Index(size, read) } catch (error) {
    if (!(error instanceof FragmentedIndex)) throw error
    try { return await fragmented(size, error.firstMoof, read) } catch (e) {
      if (e instanceof RangeError) throw badIndex()
      throw e
    }
  }
}
