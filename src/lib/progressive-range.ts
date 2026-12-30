import { cdnMediaUrl, checkCdnRevision, MediaDeliveryError } from './media-cdn'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { signProgressiveRange, s3ProgressiveHead } from './s3-storage'
import { BLOCK_BYTES, type PlaybackIndex } from './playback-index'
import approved from './approved-mp4.json'
import { approvedBlocks } from './mp4-proofs'
import { digest } from './playback-identity'
import type { InlineRead, inlinePlayback } from './inline-playback'
import { PlaybackMismatch } from './playback-block-stream'
import { parseDownloadRangeHeader } from './transfer-tuning'

// A browser follows a 302 only once. Keep this particular media element on
// the authorized endpoint and make each upstream request a bounded new lease.
const limit = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(value)
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}
const pageSize = limit(process.env.MP4_RANGE_KIB, 1024, 512, 2048) * 1024
const capacity = limit(process.env.MP4_RANGE_CONCURRENCY, 16, 1, 64)
const ordinaryBlocks = approvedBlocks(approved)
let inFlight = 0
const queue = new Set<() => void>()

// Directly hand off the slot to the oldest waiter. Pending requests retain
// no object buffers. No new arrival can pass an older live request.
function acquire(signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  if (inFlight < capacity) {
    inFlight++
    return Promise.resolve(false)
  }
  if (queue.size >= capacity * 4) throw new Refusal(503)
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      queue.delete(start)
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    const cancel = () => {
      cleanup()
      reject(new Refusal(signal.aborted ? 499 : 503))
    }
    const start = () => {
      cleanup()
      resolve(true)
    }
    const timer = setTimeout(cancel, 6000)
    signal.addEventListener('abort', cancel, { once: true })
    queue.add(start)
  })
}

function release() {
  const next = queue.values().next().value
  if (next) next()
  else inFlight--
}

type Snapshot = NonNullable<Awaited<ReturnType<typeof s3ProgressiveHead>>>
type Span = { start: number; end: number }
type Fault = 'auth' | 'http' | 'reset' | 'truncated' | 'timeout'
type Incident = { id: string; status: number; fault: Fault }
type Options = {
  key: string
  type: string
  source: boolean
  cdn?: boolean
  // Opt-in is set by the public tutorial route only. No header or query
  // field on a project request can turn a scoped grant into a public one.
  publicTutorial?: true
  planned?: boolean
  bind: (identity: string, immutable?: string, requireExisting?: boolean) => Promise<boolean>
  hasProof: () => Promise<boolean>
  resolve?: (read: InlineRead) => ReturnType<typeof inlinePlayback>
  authorized: () => Promise<boolean>
  record: (incident: Incident, start: number) => void
}

// Only a typed transport interruption or an explicit upstream status can
// consume the one replacement. Bad content, validators and redirects cannot.
class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly fault?: Fault,
    readonly upstream = 0,
    readonly delay = 0,
    readonly prefix?: Uint8Array,
  ) { super('Playback range refused') }
}

function compatibleType(raw: string | undefined, intended: string) {
  const mime = raw?.split(';', 1)[0]?.trim().toLowerCase()
  if (!mime) return false
  if (mime === 'application/octet-stream' || mime === 'binary/octet-stream') return true
  if (intended === 'application/json') return mime === intended
  if (intended === 'video/mp4') return ['video/mp4', 'application/mp4', 'video/x-m4v'].includes(mime)
  return intended.startsWith('video/') && mime === intended
}

function retryDelay(value?: string) {
  if (value === undefined) return 0
  if (/^\d+$/.test(value)) return Number(value) * 1000
  // Malformed instructions must not turn into permission to try immediately.
  if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return Infinity
  const t = Date.parse(value)
  return Number.isFinite(t) ? Math.max(0, t - Date.now()) : Infinity
}

const temporary = new Set([408, 500, 502, 503, 504])
const disconnected = new Set(['ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH',
  'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE'])

function readPage(url: string, object: Snapshot, span: Span, signal: AbortSignal, type: string): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted()
  const { start, end } = span
  const length = end - start + 1
  const address = new URL(url)
  if (address.protocol !== 'https:' && address.protocol !== 'http:') throw new Refusal(502)
  // Never forward credentials, follow redirects or expose partial bytes.
  return new Promise((resolve, reject) => {
    const get = address.protocol === 'https:' ? https : http
    let data: Uint8Array<ArrayBuffer> | undefined
    let n = 0
    const partial = () => n ? data?.subarray(0, n) : undefined
    const interrupted = () => reject(new Refusal(502, 'truncated', 206, 0, partial()))
    const req = get(address, { signal, method: 'GET', headers: {
      Range: 'bytes=' + start + '-' + end, 'If-Match': object.etag, 'Accept-Encoding': 'identity',
    } }, res => {
      clearTimeout(connect)
      const h = res.headers
      const status = res.statusCode || 502
      const refuse = (error: Refusal) => {
        reject(error)
        res.destroy()
      }
      res.on('error', err => {
        if (data && disconnected.has((err as NodeJS.ErrnoException).code || '')) interrupted()
        else reject(new Refusal(502))
      })
      if (status !== 206) {
        const fault = status === 401 || status === 403 ? 'auth' : temporary.has(status) ? 'http' : undefined
        const code = fault || [404, 412, 416, 429].includes(status) ? status : 502
        return refuse(new Refusal(code, fault, status, retryDelay(h['retry-after'])))
      }
      const aws = h['x-amz-version-id']
      const cos = h['x-cos-version-id']
      const revision = aws || cos
      if (!compatibleType(h['content-type'], type) || (aws && cos && aws !== cos) || (revision === 'null' ? undefined : revision) !== object.versionId ||
          h.etag !== object.etag || h['content-range'] !== 'bytes ' + start + '-' + end + '/' + object.size ||
          h['content-length'] !== String(length) || (h['content-encoding'] && h['content-encoding'] !== 'identity')) {
        return refuse(new Refusal(409))
      }
      // A changed/short declared range above is a conflict. A disconnect
      // during a correctly declared page below is a transport interruption.
      const page = data = new Uint8Array(length)
      res.on('data', (part: Buffer) => {
        if (n + part.byteLength > length) return refuse(new Refusal(409))
        page.set(part, n)
        n += part.byteLength
      })
      res.on('end', () => {
        if (res.complete && n === length) resolve(page)
        else interrupted()
      })
      res.on('close', () => { if (!res.complete) interrupted() })
    })
    const timeout = () => {
      reject(new Refusal(504, 'timeout', data ? 206 : 0, 0, partial()))
      req.destroy()
    }
    const connect = setTimeout(timeout, 10_000)
    req.once('close', () => clearTimeout(connect))
    req.setTimeout(10_000, timeout)
    req.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(connect)
      if (signal.aborted) return reject(signal.reason)
      if (err.code === 'ETIMEDOUT') return timeout()
      if (!disconnected.has(err.code || '')) return reject(new Refusal(502))
      if (data) interrupted()
      else reject(new Refusal(502, 'reset'))
    })
    req.end()
  })
}

// Hold the existing capacity slot. This is one bounded replay of the exact
// interval, with a shared budget across backoff, policy, HEAD and body.
// Neither an SDK retry nor a second path may follow this attempt.
async function limitedReplay<T>(
  signal: AbortSignal, started: number, initial: Refusal,
  task: (lease: AbortSignal) => Promise<T>,
) {
  const budget = Math.min(2500, Math.floor(12500 - (performance.now() - started)))
  if (budget <= 0 || initial.delay >= budget) throw initial
  const controller = new AbortController()
  const scoped = AbortSignal.any([signal, controller.signal])
  const timer = setTimeout(() => controller.abort(new Refusal(504)), budget)
  let stop: (() => void) | undefined
  try {
    const interrupted = new Promise<never>((_resolve, reject) => {
      stop = () => reject(scoped.reason)
      scoped.addEventListener('abort', stop, { once: true })
    })
    const run = async () => {
      scoped.throwIfAborted()
      if (initial.delay) {
        const until = performance.now() + initial.delay
        while (until > performance.now()) {
          await delay(Math.max(1, Math.ceil(until - performance.now())), undefined, { signal: scoped })
        }
      }
      scoped.throwIfAborted()
      return task(scoped)
    }
    return await Promise.race([run(), interrupted])
  } finally {
    clearTimeout(timer)
    if (stop) scoped.removeEventListener('abort', stop)
  }
}

// SDK metadata requests use a separate maxAttempts=1 client. Only typed
// transport failures are eligible. A denied HeadObject is not an expired
// presigned media URL, and can never authorize a second signed read.
async function metadata(key: string, signal: AbortSignal): Promise<Snapshot> {
  signal.throwIfAborted()
  let result: Snapshot | null
  try {
    result = await s3ProgressiveHead(key, signal)
  } catch (error) {
    signal.throwIfAborted()
    const detail = (error as Error)?.cause as {
      code?: string; name?: string; $metadata?: { httpStatusCode?: number }
      $response?: { headers?: Record<string, string> }
    } | undefined
    const status = detail?.$metadata?.httpStatusCode
    if (status && temporary.has(status)) {
      throw new Refusal(status, 'http', status, retryDelay(detail?.$response?.headers?.['retry-after']))
    }
    if (status) throw new Refusal([401, 403, 404, 412, 416, 429].includes(status) ? status : 502)
    if (detail?.code && disconnected.has(detail.code)) throw new Refusal(502, 'reset')
    if (detail?.name === 'AbortError' || detail?.name === 'TimeoutError' || detail?.code === 'ETIMEDOUT') {
      throw new Refusal(504, 'timeout')
    }
    // Conflicting metadata or missing validators do not justify another GET.
    throw new Refusal(503)
  }
  if (!result) throw new Refusal(404)
  return result
}

// A single request owns a single incident and replay budget. This covers
// admission HEADs, the immutable upload receipt and all pages of the body.
function transfer(
  options: Options, signal: AbortSignal, headers: Headers, initialStart: number, replay = false,
) {
  let failed = replay
  let retriedHead = false
  let replaced = false
  const { authorized } = options
  const ttl = options.source ? 900 : 14400
  async function retry<T>(
    error: unknown, offset: number, started: number, eligible: () => Promise<boolean>,
    task: (lease: AbortSignal, first: Refusal) => Promise<T>,
  ): Promise<T> {
    if (!(error instanceof Refusal) || !error.fault || signal.aborted || failed) throw error
    failed = true
    const incident = { id: randomUUID(), status: error.upstream, fault: error.fault }
    options.record(incident, offset)
    const mark = error.fault === 'auth' ? 'mp4auth;desc="' : 'mp4net;desc="' + error.fault + '-'
    headers.set('Server-Timing', mark + incident.status + '-' + incident.id + '"')
    if (!await eligible()) throw error
    const result = await limitedReplay(signal, started, error, async lease => {
      if (!await authorized()) throw new Refusal(403)
      lease.throwIfAborted()
      const value = await task(lease, error)
      lease.throwIfAborted()
      if (!await authorized()) throw new Refusal(403)
      lease.throwIfAborted()
      return value
    })
    replaced = true
    return result
  }

  async function head(key: string, offset: number) {
    try {
      return await metadata(key, signal)
    } catch (error) {
      return retry(error, offset, initialStart, options.hasProof, async lease => {
        retriedHead = true
        const detected = await metadata(key, lease)
        if (!detected.versionId) throw new Refusal(409)
        return detected
      })
    }
  }

  async function fetchPage(key: string, object: Snapshot, span: Span, type: string,
    offset: number, started = initialStart, indexed = false) {
    signal.throwIfAborted()
    const { etag, versionId } = object
    // Origin signatures stay on this side of the live authorization gate.
    // Receipts are private metadata, never objects to read via the CDN.
    async function address(lease: AbortSignal, fresh: boolean) {
      if (!options.cdn || type === 'application/json') {
        return signProgressiveRange(key, ttl, versionId, etag, span, fresh)
      }
      const signed = cdnMediaUrl(key, 60)
      if (!indexed) await checkCdnRevision(signed, object, lease, fresh || replay)
      return signed
    }
    const url = await address(signal, false)
    try {
      return await readPage(url, object, span, signal, type)
    } catch (error) {
      return retry(error, offset, started, async () => !!versionId, async (lease, first) => {
        const current = await metadata(key, lease)
        if (current.identity !== object.identity) throw new Refusal(409)
        lease.throwIfAborted()
        const fresh = await address(lease, true)
        if (fresh === url) throw first
        const bytes = await readPage(fresh, object, span, lease, type)
        if (first.prefix && Buffer.compare(first.prefix, bytes.subarray(0, first.prefix.length)) !== 0) {
          throw new Refusal(409)
        }
        return bytes
      })
    }
  }
  return { head, fetchPage, get retriedHead() { return retriedHead }, get replaced() { return replaced } }
}

function aligned(span: Span, size: number) {
  return {
    start: Math.floor(span.start / BLOCK_BYTES) * BLOCK_BYTES,
    end: Math.min(size, Math.ceil((span.end + 1) / BLOCK_BYTES) * BLOCK_BYTES) - 1,
  }
}

function checkedPage(bytes: Uint8Array<ArrayBuffer>, blocks: PlaybackIndex, offset: number) {
  // No prefix (including good earlier blocks) is exposed until the entire
  // bounded page has been received and compared to the trusted index.
  for (let n = 0; n < bytes.length; n += BLOCK_BYTES) {
    if (digest(bytes.subarray(n, n + BLOCK_BYTES)) !== blocks.hashes[(offset + n) / BLOCK_BYTES]) {
      throw new Refusal(409)
    }
  }
}

export async function progressiveRange(request: Request, options: Options): Promise<Response> {
  const requestStart = performance.now()
  const { authorized } = options
  const headers = new Headers({
    'Cache-Control': 'private, no-store, no-transform',
    'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
    'X-Accel-Buffering': 'no',
  })
  const abort = new AbortController()
  const signal = AbortSignal.any([request.signal, abort.signal])
  const fail = (status: number) => {
    headers.delete('Content-Length')
    headers.delete('Content-Type')
    if (status !== 416) headers.delete('Content-Range')
    headers.set('X-Playback-Error', 'MP4_RANGE_' + status)
    headers.append('Server-Timing', 'mp4denied;desc="' + status + '"')
    return new Response(null, { status, headers })
  }
  let active = false
  try {
    const waited = await acquire(signal)
    active = true
    signal.throwIfAborted()
    if (waited && !await authorized()) return fail(403)
    const replay = options.planned || options.publicTutorial ? request.headers.get('X-Media-Replay') : null
    // A 503 before the plan arrives leaves the browser without its digest.
    // This mode can only consume an existing, immutable per-attachment pin.
    // Re-read authorization and compare both digests in bind() below. It
    // must never create a pin or enable an extra HEAD/body retry.
    const pinned = replay === 'pinned'
    if (pinned && !await options.hasProof()) return fail(409)
    if (!pinned && replay !== null && !/^[a-f0-9]{64}$/.test(replay)) return fail(409)
    const channel = transfer(options, signal, headers, requestStart, replay !== null)
    const requested = request.headers.get('range')
    const target = Number(/^bytes=(\d+)-/.exec(requested ?? '')?.[1])
    const offset = Number.isSafeInteger(target) ? target : 0
    let inspected: Snapshot | undefined
    const rendition = await options.resolve?.({
      inspect: async () => {
        inspected = await channel.head(options.key, offset)
        return inspected.size
      },
      async *receipt(key, limit) {
        const receipt = await channel.head(key, offset)
        if (receipt.size > limit) throw new Refusal(409)
        for (let start = 0; start < receipt.size; start += pageSize) {
          const end = Math.min(start + pageSize, receipt.size) - 1
          yield await channel.fetchPage(key, receipt, { start, end }, 'application/json', offset)
        }
      },
    })
    const key = rendition?.path ?? options.key
    const type = rendition ? 'video/mp4' : options.type
    const object = await channel.head(key, offset)
    signal.throwIfAborted()
    if (inspected && key === options.key && object.identity !== inspected.identity) throw new Refusal(409)
    const { size, versionId } = object
    const blocks = rendition ? rendition.blocks : ordinaryBlocks(key, object)
    if (blocks === null) throw new Refusal(409)
    if (rendition && (!blocks || size !== rendition.size || blocks.size !== size ||
        blocks.revision !== rendition.revision || blocks.blockBytes !== BLOCK_BYTES ||
        blocks.hashes.length !== Math.ceil(size / BLOCK_BYTES))) throw new Refusal(409)
    const etag = rendition ? '"' + rendition.revision + '"' : object.etag
    const validator = request.headers.get('if-range')
    if (validator && validator !== etag) return fail(412)
    const span = requested === null ? { start: 0, end: size - 1 } : parseDownloadRangeHeader(requested, size)
    if (!span) {
      headers.set('Content-Range', 'bytes */' + size)
      return fail(416)
    }
    if (replay && (!versionId || (!pinned && replay !== object.identity))) return fail(409)
    const identity = rendition ? 'verified:' + rendition.revision : object.identity
    if (!await options.bind(identity, versionId ? object.identity : undefined, channel.retriedHead || replay !== null)) return fail(409)
    const { start } = span
    const end = requested ? Math.min(span.end, start + pageSize - 1) : span.end
    if (options.publicTutorial) {
      const address = new URL(request.url)
      if (!rendition || !blocks || !versionId || !options.cdn || options.planned || options.source ||
          !requested || request.method !== 'GET' || request.headers.get('X-Media-Plan') !== '1' ||
          address.pathname !== '/api/help/tutorial/video' || address.searchParams.get('v') !== rendition.revision ||
          key !== options.key || !key.endsWith('/' + rendition.revision + '.mp4')) return fail(409)
      const extent = aligned({ start, end }, size)
      const url = cdnMediaUrl(key, 60)
      if (!await authorized()) return fail(403)
      signal.throwIfAborted()
      if (channel.replaced) headers.append('Server-Timing', 'mp4renew')
      headers.set('Referrer-Policy', 'no-referrer')
      headers.set('X-Media-Plan', '1')
      if (pinned) headers.set('X-Media-Replay', 'pinned')
      return Response.json({
        url, type, size, start, end, from: extent.start, to: extent.end,
        identity: object.identity, immutable: !!versionId, etag: object.etag, validator: etag,
        hashes: blocks?.hashes.slice(extent.start / BLOCK_BYTES, 1 + Math.floor(extent.end / BLOCK_BYTES)),
        used: pinned || channel.replaced,
      }, { headers })
    }
    if (options.planned) {
      if (!options.cdn || !requested || request.method !== 'GET') return fail(416)
      const extent = blocks ? aligned({ start, end }, size) : { start, end }
      // One bounded response supplies the reader with both the proof and
      // its aligned bytes. It contains no second URL or storage credential.
      const bytes = await channel.fetchPage(key, object, extent, type, start, requestStart, !!rendition)
      if (blocks) {
        // Even when the server rejects the upstream bytes before they can
        // reach the reader, preserve its integrity incident without a URL.
        try { checkedPage(bytes, blocks, extent.start) } catch (error) {
          headers.set('X-Media-Integrity', 'rejected')
          throw error
        }
      }
      if (!await authorized()) return fail(403)
      signal.throwIfAborted()
      if (channel.replaced) headers.append('Server-Timing', 'mp4renew')
      headers.set('Referrer-Policy', 'no-referrer')
      headers.set('X-Media-Plan', '2')
      if (pinned) headers.set('X-Media-Replay', 'pinned')
      headers.set('X-Media-Page', JSON.stringify({
        type, size, start, end, from: extent.start, to: extent.end,
        identity: object.identity, immutable: !!versionId, etag: object.etag, validator: etag,
        hashes: blocks?.hashes.slice(extent.start / BLOCK_BYTES, 1 + Math.floor(extent.end / BLOCK_BYTES)),
        used: pinned || channel.replaced,
      }))
      headers.set('Content-Range', 'bytes ' + extent.start + '-' + extent.end + '/' + size)
      headers.set('Content-Length', String(bytes.byteLength))
      headers.set('Content-Type', type)
      headers.set('ETag', object.etag)
      return new Response(bytes, { status: 206, headers })
    }
    if (requested) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    headers.set('Content-Length', String(end - start + 1))
    headers.set('Content-Type', type)
    headers.set('ETag', etag)
    const init = { status: requested ? 206 : 200, headers }
    if (request.method === 'HEAD') return new Response(null, init)

    const read = async (offset: number) => {
      const started = offset === start ? requestStart : performance.now()
      const page = { start: offset, end: Math.min(end, offset + pageSize - 1) }
      const extent = blocks ? aligned(page, size) : page
      const bytes = await channel.fetchPage(key, object, extent, type, offset, started, !!rendition)
      signal.throwIfAborted()
      if (blocks) checkedPage(bytes, blocks, extent.start)
      return bytes.subarray(offset - extent.start, page.end + 1 - extent.start)
    }

    const first = await read(start)
    if (!await authorized()) return fail(403)
    signal.throwIfAborted()
    if (channel.replaced) {
      headers.append('Server-Timing', 'mp4renew')
    }
    if (first.byteLength === end - start + 1) return new Response(first, init)
    // Non-range GETs have to be 200. Pull subsequent pages one at a time,
    // including fresh permission checks. Do not buffer an entire movie.
    let next = start
    let initial: Uint8Array<ArrayBuffer> | undefined = first
    return new Response(new ReadableStream({
      async pull(controller) {
        if (initial) {
          next += initial.byteLength
          controller.enqueue(initial)
          initial = undefined
          return
        }
        await acquire(signal)
        try {
          if (!await authorized()) throw new Refusal(403)
          const data = await read(next)
          if (!await authorized()) throw new Refusal(403)
          next += data.byteLength
          controller.enqueue(data)
          if (next > end) controller.close()
        } finally { release() }
      },
      cancel() { abort.abort() },
    }, { highWaterMark: 0 }), init)
  } catch (error) {
    if (error instanceof Refusal && error.delay > 0 && Number.isSafeInteger(error.delay)) {
      headers.set('Retry-After', String(Math.ceil(error.delay / 1000)))
    }
    return fail(signal.aborted ? 499 : error instanceof Refusal || error instanceof MediaDeliveryError ? error.status :
      error instanceof PlaybackMismatch ? 409 : 503)
  } finally { if (active) release() }
}
