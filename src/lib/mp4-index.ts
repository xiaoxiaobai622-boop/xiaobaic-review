// Page-side indexed MP4, for browsers that cannot use the Range worker.
// Only clear, self-contained, single-description AVC with optional AAC-LC.
// Copy the original sample descriptions and compressed samples verbatim.
// No extrapolation from average frame rate, file size or content labels.
const MiB = 1024 * 1024
const maxTable = 16 * MiB
const maxSamples = 1_200_000
export const maxFragment = 12 * MiB

export class UnsupportedIndex extends Error {}
export class FragmentedIndex extends UnsupportedIndex {
  constructor(readonly firstMoof: number) { super('Fragmented MP4') }
}
function requireIndex(ok: unknown): asserts ok {
  if (!ok) throw new UnsupportedIndex('Unsupported MP4 index')
}

type Bytes = Uint8Array
type Atom = { type: string; data: Bytes; raw: Bytes }
const view = (b: Bytes) => new DataView(b.buffer, b.byteOffset, b.byteLength)
const u32 = (b: Bytes, at = 0) => view(b).getUint32(at)
function u64(b: Bytes, at: number) {
  const n = u32(b, at) * 2 ** 32 + u32(b, at + 4)
  requireIndex(Number.isSafeInteger(n))
  return n
}
const code = (b: Bytes, at = 0) => String.fromCharCode(...b.subarray(at, at + 4))
function atoms(b: Bytes, pos = 0) {
  const items: Atom[] = []
  while (pos < b.length) {
    requireIndex(pos + 8 <= b.length && items.length < 128)
    const n = u32(b, pos)
    requireIndex(n >= 8 && pos + n <= b.length)
    items.push({ type: code(b, pos + 4), data: b.subarray(pos + 8, pos + n), raw: b.subarray(pos, pos + n) })
    pos += n
  }
  return items
}
function get(items: Atom[], name: string) {
  const found = items.filter(item => item.type === name)
  requireIndex(found.length === 1)
  return found[0]
}
function words(...n: number[]) {
  const b = new Uint8Array(n.length * 4)
  const v = view(b)
  n.forEach((x, i) => v.setUint32(i * 4, x))
  return b
}
function box(name: string, ...parts: Bytes[]) {
  const data = new Uint8Array(parts.reduce((sum, x) => sum + x.length, 8))
  view(data).setUint32(0, data.length)
  data.set(new TextEncoder().encode(name), 4)
  let pos = 8
  for (const part of parts) {
    data.set(part, pos)
    pos += part.length
  }
  return data
}
const fileType = box('ftyp', words(0x69736f36, 1, 0x69736f36, 0x6d703431))
function clock(h: Atom) {
  requireIndex(h.data[0] <= 1)
  const pos = h.data[0] ? 20 : 12
  const scale = u32(h.data, pos)
  requireIndex(scale > 0)
  const duration = h.data[0] ? u64(h.data, pos + 4) : u32(h.data, pos + 4)
  return { scale, duration }
}
function header(h: Atom) {
  const pos = (h.data[0] ? 24 : 16) + (h.type === 'tkhd' ? 4 : 0)
  const b = h.data.slice()
  b.fill(0, pos, pos + (h.data[0] ? 8 : 4))
  return box(h.type, b)
}

// Allow an optional initial empty edit followed by one normal-rate media
// edit. Offset in track ticks preserves non-zero first PTS and AAC priming.
function edit(trak: Atom[], movieScale: number, scale: number, duration: number) {
  if (!trak.some(b => b.type === 'edts')) return 0
  const b = get(atoms(get(trak, 'edts').data), 'elst').data
  const count = u32(b, 4)
  requireIndex((count === 1 || count === 2) && b[0] <= 1)
  let offset = 0
  for (let i = 0; i < count; i++) {
    const pos = 8 + i * (b[0] ? 20 : 12)
    const span = (b[0] ? u64(b, pos) : u32(b, pos)) / movieScale
    const time = b[0] ? Number(view(b).getBigInt64(pos + 8)) : view(b).getInt32(pos + 4)
    requireIndex(u32(b, pos + (b[0] ? 16 : 8)) === 65536)
    if (i + 1 < count) {
      requireIndex(time === -1 && span <= 0.25)
      offset = Math.round(span * scale)
    } else {
      requireIndex(time >= 0 && time <= scale && Math.abs(span - (duration - time) / scale) < 0.25)
      offset -= time
    }
  }
  return offset
}

function codec(stsd: Atom, video: boolean) {
  requireIndex(u32(stsd.data, 4) === 1)
  const desc = get(atoms(stsd.data, 8), video ? 'avc1' : 'mp4a')
  requireIndex(view(desc.data).getUint16(6) === 1)
  const children = atoms(desc.data, video ? 78 : 28)
  requireIndex(!children.some(b => b.type === 'sinf'))
  if (video) {
    const avc = get(children, 'avcC').data
    requireIndex(avc.length >= 7 && avc[0] === 1)
    return 'avc1.' + Array.from(avc.subarray(1, 4), n => n.toString(16).padStart(2, '0')).join('')
  }
  const descData = get(children, 'esds').data
  let cursor = 4
  function descriptor(tag: number) {
    requireIndex(descData[cursor++] === tag)
    let length = 0
    for (let i = 0; i < 4; i++) {
      const value = descData[cursor++]
      requireIndex(value !== undefined)
      length = length * 128 + (value & 127)
      if (!(value & 128)) { requireIndex(cursor + length <= descData.length); return length }
    }
    throw new UnsupportedIndex('Unsupported audio descriptor')
  }
  requireIndex(descriptor(3) >= 3 && !(descData[cursor + 2] & 224))
  cursor += 3
  requireIndex(descriptor(4) >= 13 && descData[cursor] === 64)
  cursor += 13
  requireIndex(descriptor(5) >= 2 && (descData[cursor] >> 3) === 2)
  return 'mp4a.40.2'
}
function rows(atom: Atom, width: number) {
  const count = u32(atom.data, 4)
  requireIndex(count && count <= maxSamples && atom.data.length === 8 + count * width)
  return count
}
function sampleTable(container: Atom, mvhd: Atom, media: [number, number]) {
  const trak = atoms(container.data)
  const tkhd = get(trak, 'tkhd')
  requireIndex(tkhd.data[0] <= 1)
  const id = u32(tkhd.data, tkhd.data[0] ? 20 : 12)
  requireIndex(id > 0)
  const mdia = atoms(get(trak, 'mdia').data)
  const mdhd = get(mdia, 'mdhd')
  const { scale, duration } = clock(mdhd)
  const offset = edit(trak, clock(mvhd).scale, scale, duration)
  const hdlr = get(mdia, 'hdlr')
  const kind = code(hdlr.data, 8)
  requireIndex(kind === 'vide' || kind === 'soun')
  const video = kind === 'vide'
  const minf = atoms(get(mdia, 'minf').data)
  const stbl = atoms(get(minf, 'stbl').data)
  const stsz = get(stbl, 'stsz').data
  const count = u32(stsz, 8)
  const fixed = u32(stsz, 4)
  requireIndex(count && count <= maxSamples && stsz.length === 12 + (fixed ? 0 : count * 4))
  const sizes = new Uint32Array(count)
  const positions = new Float64Array(count)
  const dts = new Float64Array(count + 1)
  const cts = new Int32Array(count)
  const sync = new Uint8Array(count)
  let sample = 0
  const chunks = get(stbl, stbl.some(b => b.type === 'co64') ? 'co64' : 'stco')
  const wide = chunks.type === 'co64'
  const nChunks = rows(chunks, wide ? 8 : 4)
  const stsc = get(stbl, 'stsc')
  const maps = rows(stsc, 12)
  let previousEnd = media[0]
  for (let i = 0; i < maps; i++) {
    const p = 8 + i * 12
    const first = u32(stsc.data, p)
    const per = u32(stsc.data, p + 4)
    const end = i + 1 < maps ? u32(stsc.data, p + 12) : nChunks + 1
    requireIndex((i !== 0 || first === 1) && per && end > first && end <= nChunks + 1 &&
      u32(stsc.data, p + 8) === 1 && sample + (end - first) * per <= count)
    for (let j = first - 1; j < end - 1; j++) {
      let pos = wide ? u64(chunks.data, 8 + j * 8) : u32(chunks.data, 8 + j * 4)
      requireIndex(pos >= previousEnd)
      for (let n = 0; n < per; n++) {
        const size = fixed || u32(stsz, 12 + sample * 4)
        requireIndex(size > 0 && size <= maxFragment && pos + size <= media[1])
        positions[sample] = pos
        sizes[sample++] = size
        pos += size
      }
      previousEnd = pos
    }
  }
  requireIndex(sample === count)
  function times(table: Atom, composition: boolean) {
    const n = rows(table, 8)
    let i = 0
    for (let j = 0; j < n; j++) {
      const stop = i + u32(table.data, 8 + 8 * j)
      const value = composition && table.data[0] === 1 ? view(table.data).getInt32(12 + 8 * j) : u32(table.data, 12 + 8 * j)
      requireIndex(stop > i && stop <= count && (composition ? Math.abs(value) <= 2 * scale : value > 0))
      for (; i < stop; i++) {
        if (composition) cts[i] = value
        else dts[i + 1] = dts[i] + value
      }
    }
    requireIndex(i === count)
  }
  times(get(stbl, 'stts'), false)
  if (stbl.some(a => a.type === 'ctts')) times(get(stbl, 'ctts'), true)
  requireIndex(dts[count] === duration && duration > 0 && Number.isSafeInteger(duration))
  if (video && stbl.some(a => a.type === 'stss')) {
    const stss = get(stbl, 'stss')
    const keys = rows(stss, 4)
    let last = 0
    for (let i = 0; i < keys; i++) {
      const key = u32(stss.data, 8 + 4 * i)
      requireIndex(key > last && key <= count)
      sync[key - 1] = 1
      last = key
    }
  } else sync.fill(1)
  requireIndex(sync[0])
  return { id, video, count, scale, offset, positions, sizes, dts, cts, sync, tkhd, mdhd, hdlr, minf, stbl }
}

export function timingSamples(movie: Bytes, media: [number, number]) {
  const boxes = atoms(movie)
  const videos = boxes.filter(b => b.type === 'trak' &&
    code(get(atoms(get(atoms(b.data), 'mdia').data), 'hdlr').data, 8) === 'vide')
  requireIndex(videos.length === 1 && !boxes.some(b => b.type === 'mvex'))
  return sampleTable(videos[0], get(boxes, 'mvhd'), media)
}

function track(container: Atom, mvhd: Atom, media: [number, number]) {
  const { tkhd, mdhd, hdlr, minf, stbl, id, video, count, scale, offset, positions, sizes, dts, cts, sync } =
    sampleTable(container, mvhd, media)
  const dinf = get(minf, 'dinf')
  const ref = get(atoms(dinf.data), 'dref').data
  requireIndex(u32(ref, 4) === 1 && u32(get(atoms(ref, 8), 'url ').data) === 1)
  const stsd = get(stbl, 'stsd')
  const mime = (video ? 'video' : 'audio') + '/mp4; codecs="' + codec(stsd, video) + '"'
  const blank = words(0, 0)
  const empty = box('stbl', stsd.raw, box('stts', blank), box('stsc', blank), box('stsz', words(0, 0, 0)), box('stco', blank))
  const mediaInfo = box('minf', get(minf, video ? 'vmhd' : 'smhd').raw, dinf.raw, empty)
  const initTrack = box('trak', header(tkhd), box('mdia', header(mdhd), hdlr.raw, mediaInfo))
  const movie = box('moov', header(mvhd), initTrack, box('mvex', box('trex', words(0, id, 1, 0, 0, 0))))
  const init = new Uint8Array(fileType.length + movie.length)
  init.set(fileType); init.set(movie, fileType.length)
  return { id, video, mime, init, count, scale, offset, positions, sizes, dts, cts, sync }
}

export type Mp4Track = ReturnType<typeof track>
export type Mp4Group = { time: number; first: number[]; end: number[]; bytes: number }
export type ReadBytes = (start: number, end: number) => Promise<Bytes>

function buildIndex(moov: Bytes, media: [number, number]) {
  const items = atoms(moov)
  const mvhd = get(items, 'mvhd')
  const clockInfo = clock(mvhd)
  const duration = clockInfo.duration / clockInfo.scale
  const containers = items.filter(b => b.type === 'trak')
  requireIndex(!items.some(b => b.type === 'mvex') && duration > 0 && containers.length <= 2)
  const tracks = containers.map(b => track(b, mvhd, media)).sort((a, b) => +b.video - +a.video)
  const [video, audio] = tracks
  requireIndex(video?.video && (!audio || (!audio.video && audio.id !== video.id)))
  const groups: Mp4Group[] = []
  const time = (t: Mp4Track, i: number) => (t.dts[i] + t.cts[i] + t.offset) / t.scale
  for (const t of tracks) {
    requireIndex(Math.abs(time(t, 0)) <= 0.25 && Math.abs(time(t, t.count - 1) - duration) < 1)
  }
  let start = 0, aStart = 0
  while (start < video.count) {
    const at = time(video, start)
    let end = start + 1
    while (end < video.count && (!video.sync[end] || time(video, end) < at + 1.5)) end++
    const to = end === video.count ? duration : time(video, end)
    requireIndex(to > at && to - at <= 12 && groups.length < 50000)
    const group = { time: at, first: [start], end: [end], bytes: 0 }
    if (audio) {
      let aEnd = aStart
      while (aEnd < audio.count && (end === video.count || time(audio, aEnd) < to)) aEnd++
      requireIndex(aEnd > aStart)
      group.first.push(aStart)
      group.end.push(aEnd)
      aStart = aEnd
    }
    for (const [i, t] of tracks.entries()) {
      requireIndex(group.end[i] - group.first[i] < 4096)
      for (let j = group.first[i]; j < group.end[i]; j++) group.bytes += t.sizes[j]
    }
    requireIndex(group.bytes <= maxFragment)
    groups.push(group)
    start = end
  }
  return { tracks, groups, duration }
}

export async function mp4Index(size: number, read: ReadBytes) {
  let moov: Bytes | undefined
  let media: [number, number] | undefined
  let offset = 0, count = 0
  while (offset < size) {
    requireIndex(++count <= 24 && offset + 8 <= size)
    const b = await read(offset, Math.min(size, offset + 16))
    const type = code(b, 4)
    const width = u32(b) === 1 ? 16 : 8
    const length = width === 16 ? u64(b, 8) : u32(b) || size - offset
    requireIndex(length >= width && offset + length <= size)
    if (type === 'moov') {
      requireIndex(!moov && length <= maxTable)
      moov = await read(offset + width, offset + length)
    }
    if (type === 'mdat') {
      requireIndex(!media)
      media = [offset + width, offset + length]
    }
    if (type === 'moof') throw new FragmentedIndex(offset)
    offset += length
  }
  requireIndex(media && moov)
  try { return buildIndex(moov, media) } catch (e) {
    if (e instanceof RangeError) throw new UnsupportedIndex('Truncated table')
    throw e
  }
}

// Each group starts at an existing random access point. Keep the same decode
// order, sample durations, composition offsets, start time and sync flags.
export async function mp4Fragment(t: Mp4Track, first: number, end: number, sequence: number, read: ReadBytes) {
  const entries = new Uint8Array((end - first) * 16)
  const v = view(entries)
  let size = 0
  for (let n = first; n < end; n++) {
    const i = (n - first) * 16
    v.setUint32(i, t.dts[n + 1] - t.dts[n])
    v.setUint32(i + 4, t.sizes[n])
    v.setUint32(i + 8, t.sync[n] ? 0x02000000 : 0x01010000)
    v.setInt32(i + 12, t.cts[n])
    size += t.sizes[n]
  }
  const at = t.dts[first]
  const tfdt = box('tfdt', words(0x01000000, Math.floor(at / 2 ** 32), at))
  const tfhd = box('tfhd', words(0x020000, t.id))
  const make = (offset: number) => box('moof', box('mfhd', words(0, sequence)),
    box('traf', tfhd, tfdt, box('trun', words(0x01000f01, end - first, offset), entries)))
  const header = make(make(0).length + 8)
  const out = new Uint8Array(header.length + 8 + size)
  out.set(header)
  out.set(words(size + 8, 0x6d646174), header.length)
  let dest = header.length + 8
  for (let n = first; n < end;) {
    const begin = t.positions[n]
    let pos = begin + t.sizes[n++]
    while (n < end && t.positions[n] === pos) pos += t.sizes[n++]
    out.set(await read(begin, pos), dest)
    dest += pos - begin
  }
  return out
}

// The fragmented reader uses the same bounds, codecs and local track rules.
export { atoms, clock, code, codec, get, requireIndex, u32, u64, view }
export type { Atom, Bytes }
