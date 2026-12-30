import type { LoaderContext, LoaderResponse } from 'hls.js'
import type { createVodTimeline } from './hls-ts-integrity'

// Only consume a complete response. The default hls.js XHR loader offers
// the payload to onProgress before invoking onSuccess, even on a short 206.
export function responseHeader(network: unknown, key: string) {
  if (typeof XMLHttpRequest !== 'undefined' && network instanceof XMLHttpRequest) return network.getResponseHeader(key)
  if (typeof Response !== 'undefined' && network instanceof Response) return network.headers.get(key)
  return null
}

type Fragment = {
  start: number
  duration: number
  type: string
  encrypted?: boolean
  sn?: number | string
}

export function interval(ctx: LoaderContext): [number, number] | undefined {
  const frag = (ctx as LoaderContext & { frag?: Fragment }).frag
  if (frag?.type === 'main' && Number.isFinite(frag.start) && frag.duration > 0 && typeof frag.sn !== 'string') {
    return [frag.start, frag.start + frag.duration]
  }
}

export function segmentProblem(
  ctx: LoaderContext, response: LoaderResponse, network: unknown,
  timeline?: ReturnType<typeof createVodTimeline>,
) {
  if (ctx.type !== 'media-fragment') return
  const data = response.data
  if (!(data instanceof ArrayBuffer) || !data.byteLength) return 'fragEmpty'
  const type = responseHeader(network, 'content-type') || ''
  if (/^(?:text\/html|application\/(?:json|xml|problem\+json)|image\/)/i.test(type)) return 'fragContentType'
  const size = responseHeader(network, 'content-length')
  const compressed = responseHeader(network, 'content-encoding')
  if (size && (!compressed || compressed === 'identity') && Number(size) !== data.byteLength) return 'fragLengthConflict'
  const contentRange = responseHeader(network, 'content-range')
  if (ctx.rangeEnd !== undefined && ctx.rangeEnd > 0) {
    const begin = ctx.rangeStart ?? 0
    if (response.code !== 206 || data.byteLength !== ctx.rangeEnd - begin) return 'fragRangeConflict'
    if (contentRange) {
      const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(contentRange)
      if (!m || +m[1] !== begin || +m[2] !== ctx.rangeEnd - 1 ||
          (m[3] !== '*' && +m[3] < ctx.rangeEnd)) return 'fragRangeConflict'
    }
    return
  }
  if (response.code === 206 || contentRange) return 'fragUnexpectedRange'
  const { frag, part } = ctx as LoaderContext & { frag?: Fragment; part?: unknown }
  // Only whole, clear transport streams have this packet contract. Leave
  // encrypted samples, byteranges, partial segments and fMP4 to their parsers.
  if (!part && !frag?.encrypted && frag?.sn !== 'initSegment' &&
      (/^video\/mp2t\b/i.test(type) || /\.ts$/i.test(new URL(ctx.url).pathname))) {
    const view = new Uint8Array(data)
    let offset = 0
    while (offset + 10 <= view.length && view[offset] === 73 && view[offset + 1] === 68 && view[offset + 2] === 51) {
      // A leading ID3 tag has a sync-safe, 28-bit payload size.
      let length = 0
      for (let n = 6; n < 10; n++) length = length * 128 + (view[offset + n] & 127)
      offset += 10 + length + (view[offset + 5] & 16 ? 10 : 0)
    }
    if (offset >= view.length || (view.length - offset) % 188 !== 0) return 'fragTransportLength'
    for (let i = offset; i < view.length; i += 188) if (view[i] !== 0x47) return 'fragTransportSync'
    if (frag && timeline) return timeline(view, offset, frag)
  }
}

export function retryWait(status: number, network: unknown, live: boolean) {
  if (![0, 408, 500, 502, 503, 504].includes(status) && !(live && status === 404)) return
  const value = responseHeader(network, 'retry-after')
  if (value === null) return 150
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 :
    /^[A-Z][a-z]{2}, .+ GMT$/.test(value) ? Date.parse(value) - Date.now() : NaN
  if (Number.isFinite(delay) && delay <= 3000) return Math.max(150, Math.ceil(delay))
}
