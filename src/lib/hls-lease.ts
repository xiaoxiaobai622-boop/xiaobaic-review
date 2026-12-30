import Hls, { type HlsConfig, type Loader, type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from 'hls.js'
import { interval, responseHeader, retryWait, segmentProblem } from './hls-transfer'
import { createVodTimeline } from './hls-ts-integrity'
import { retryWindow } from './hls-retry-window'
import { reportObservedFailure } from './playback-observation'

export type StreamKind = 'hls' | 'source' | '720p' | '1080p' | '2160p'
export type RenewStream = (videoId: string, kind?: StreamKind, manualPreviewRetry?: boolean) => Promise<boolean | string>
type Lease = {
  video: HTMLVideoElement
  videoId: string
  projectId?: string
  manifest: string
  canRenew?: boolean
  renew: (signal: AbortSignal) => Promise<string | null>
  invalid: () => void
  refuse: (status: number | undefined, details: string, cause: 'auth' | 'unavailable' | 'network') => void
}
const absolute = (value: string, base = location.href) => new URL(value, base).href
const content = /^\/api\/content\/[^/]+$/

// Keep object keys, selectors (including versionId and manifest), byte ranges,
// key rotation, variant ordering, discontinuities and all timing tags fixed.
function identity(uri: string, base: string) {
  const url = new URL(uri, base)
  const relative = !/^(?:[a-z]+:|\/)/i.test(uri)
  if (relative && uri.split('/').includes('..')) return url.href
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:auth_key|x-amz-(?:algorithm|credential|date|expires|security-token|signature|signedheaders)|q-(?:sign-algorithm|ak|sign-time|key-time|header-list|url-param-list|signature))$/i.test(key)) {
      url.searchParams.delete(key)
    }
  }
  const scopedPart = url.searchParams.has('part') && /^[a-f0-9]{64}$/.test(url.searchParams.get('object') ?? '')
  if (content.test(url.pathname) && (url.searchParams.has('manifest') || scopedPart) && url.origin === location.origin) {
    url.pathname = '/api/content/'
    url.searchParams.delete('_hls_retry')
  }
  url.searchParams.sort()
  return relative ? [uri.split('?')[0], url.search, url.hash] : url.href
}

export function playlistIndex(text: string, base: string) {
  const urls: string[] = []
  function slot(uri: string) {
    urls.push(absolute(uri, base))
    return JSON.stringify(identity(uri, base))
  }
  const lines = text.trim().split(/\r?\n/)
  if (lines[0] !== '#EXTM3U') throw Error('Invalid HLS response')
  const layout = lines.map(line => !line || line.startsWith('#')
    ? line.replace(/URI=(["'])(.*?)\1/gi, (_, quote, uri) => 'URI=' + slot(uri))
    : slot(line.trim()))
  return { layout: JSON.stringify(layout), urls }
}

function checkOwner(url: string, owner: string | null, quality: string | null, videoId: string) {
  if ((quality || content.test(new URL(url).pathname)) && quality !== 'hls') throw Error('Different rendition')
  if ((owner || content.test(new URL(url).pathname)) && owner !== videoId) throw Error('Different video')
}

// Only a verified same-origin VOD playlist may supply a relative lifetime.
// Charge the entire request, including transit and a possible suspended tab.
// Neither wall clock changes nor sleep on a paused monotonic clock can buy time.
function clocks() { return { wall: Date.now(), mono: performance.now() } }
type Deadline = ReturnType<typeof clocks> & { life: number }
function expiry(raw: string | null, body: string, sent: ReturnType<typeof clocks>): Deadline | undefined {
  if (!raw || !/^(0|[1-9]\d{0,7})$/.test(raw) || Number(raw) > 14_400_000 ||
      !/(?:^|\n)#EXT-X-ENDLIST\s*(?:\n|$)/.test(body)) return
  return { ...sent, life: Number(raw) }
}
function left(d: Deadline) {
  return d.life - Math.max(0, Date.now() - d.wall, performance.now() - d.mono)
}
class LeaseRefusal extends Error {
  constructor(readonly status: number, readonly causeName: 'auth' | 'network' | 'unavailable') { super('Lease refused') }
}

// One instance per attached MediaSource. A refusal is intercepted before the
// HLS error controller retries the old URL or destroys buffered data.
export function hlsLease(options: Lease) {
  const { video, videoId, projectId } = options
  let root = absolute(options.manifest)
  const playlists = new Map<string, ReturnType<typeof playlistIndex>>()
  const aliases = new Map<string, string>()
  let generation = 0
  let closed = false
  let renewing: Promise<void> | null = null
  let controller: AbortController | null = null
  let frame: number | undefined
  type Cause = 'auth' | 'unavailable' | 'network'
  type Failure = {
    incidentId: string
    cause: Cause
    httpStatus?: number
    hlsErrorDetails: string
    fragmentStart?: number
    fragmentEnd?: number
  }
  type Observation = {
    issue: Failure
    start: number
    end: number
    first: number
    pts: number
    previous: number
    wall: number
    count: number
  }
  const proofs = new Set<Observation>()
  const pendingPlaylist = new Set<Failure>()
  const retrying = new Set<() => void>()
  let lastRenewal = -Infinity
  let auth: Failure | undefined
  let live = false
  let timeline: ReturnType<typeof createVodTimeline> | undefined
  let deadline: Deadline | undefined

  function record(issue: Failure, recovered: boolean) {
    reportObservedFailure(video, { ...issue, videoId, projectId, quality: 'hls',
      hlsErrorType: issue.hlsErrorDetails.startsWith('fragTransport') ? 'transportIntegrity' : 'networkError',
      sourceQuality: false, recovered, fallback: false,
      position: video.currentTime })
  }

  function begin(ctx: LoaderContext, cause: Cause, status: number, details: string): Failure {
    const target = interval(ctx)
    const issue = { incidentId: globalThis.crypto?.randomUUID?.() ?? String(Date.now()),
      cause, httpStatus: status || undefined, hlsErrorDetails: details,
      fragmentStart: target?.[0], fragmentEnd: target?.[1] }
    record(issue, false)
    return issue
  }

  function close() {
    if (closed) return
    closed = true
    controller?.abort()
    if (frame !== undefined) video.cancelVideoFrameCallback(frame)
    for (const cancel of retrying) cancel()
    proofs.clear()
    pendingPlaylist.clear()
  }

  function refuse(issue?: Failure) {
    if (closed || !issue) return
    close()
    options.refuse(issue.httpStatus, issue.hlsErrorDetails, issue.cause)
  }

  function observe(now: number, meta: VideoFrameCallbackMetadata) {
    frame = undefined
    if (closed || video.error) return
    const t = meta.mediaTime
    for (const p of proofs) {
      const valid = !video.paused && !video.seeking && Math.abs(video.currentTime - t) < 0.25 && t >= p.start && t < p.end
      if (!valid || t <= p.previous || t - p.previous > 0.4 * Math.max(1, video.playbackRate) || now - p.wall > 500) p.count = 0
      if (!valid) continue
      if (!p.count++) { p.pts = t; p.first = now }
      p.previous = t
      p.wall = now
      if (p.count >= 6 && t - p.pts >= 1 && now - p.first >= 900) {
        record(p.issue, true)
        proofs.delete(p)
      }
    }
    if (proofs.size) frame = video.requestVideoFrameCallback(observe)
  }

  // Only this loader can make its own failed fragment eligible. A manifest
  // has no samples, so it needs the first valid main fragment it led to.
  function delivered(issue: Failure | undefined, ctx: LoaderContext) {
    if (!video.requestVideoFrameCallback) return
    const target = ctx.type === 'media-fragment' ? interval(ctx) : undefined
    if (!target) {
      if (issue && ctx.type !== 'media-fragment' && pendingPlaylist.size < 8) pendingPlaylist.add(issue)
      return
    }
    if (issue) pendingPlaylist.add(issue)
    for (const item of pendingPlaylist) {
      const start = Math.max(target[0], item.fragmentStart ?? target[0])
      const end = Math.min(target[1], item.fragmentEnd ?? target[1])
      if (start < end && proofs.size < 16) {
        proofs.add({ issue: item, start, end, first: 0, pts: 0, previous: -1, wall: 0, count: 0 })
      }
    }
    pendingPlaylist.clear()
    if (proofs.size && frame === undefined) frame = video.requestVideoFrameCallback(observe)
  }

  async function refresh(signal: AbortSignal) {
    const result = await options.renew(signal)
    if (!result || closed || signal.aborted) throw new LeaseRefusal(0, 'auth')
    const next = new URL(result, location.href)
    if (next.origin !== new URL(root).origin || next.href === root || next.username || next.password) {
      throw Error('Unchanged or unrelated authorization')
    }
    const previous = new URL(root)
    if (content.test(previous.pathname)) {
      if (!content.test(next.pathname) || next.pathname === previous.pathname ||
          next.searchParams.get('manifest') !== previous.searchParams.get('manifest')) throw Error('Invalid content token')
      next.searchParams.set('_hls_retry', '1')
    }
    let renewedDeadline: Deadline | undefined
    const updates = new Map([[root, next.href]])
    const replacements = new Map<string, ReturnType<typeof playlistIndex>>()
    // Only the already loaded playlist tree is read. Never switch levels or
    // splice a fresh presentation into an old SourceBuffer.
    for (const [old, index] of playlists) {
      const target = updates.get(old)
      if (!target || target === old) throw Error('Playlist not renewed')
      const sent = clocks()
      const response = await fetch(target, { signal, cache: 'no-store', redirect: 'error' })
      if (response.status !== 200) {
        const code = response.status
        throw new LeaseRefusal(code, code === 401 || code === 403 ? 'auth'
          : code >= 500 || code === 408 ? 'network' : 'unavailable')
      }
      checkOwner(target, response.headers.get('X-Playback-Video'), response.headers.get('X-Playback-Quality'), videoId)
      const body = await response.text()
      const updated = playlistIndex(body, target)
      const url = new URL(target)
      if (url.origin === location.origin && content.test(url.pathname)) {
        const end = expiry(response.headers.get('X-Playback-Segment-Ms'), body, sent)
        if (end && (!renewedDeadline || left(end) < left(renewedDeadline))) renewedDeadline = end
      }
      if (updated.layout !== index.layout) throw Error('Playlist changed')
      index.urls.forEach((before, i) => updates.set(before, updated.urls[i]))
      replacements.set(target, updated)
    }
    if (closed || signal.aborted) return
    for (const [key, value] of aliases) aliases.set(key, updates.get(value) ?? value)
    for (const [key, value] of updates) aliases.set(key, value)
    playlists.clear()
    for (const [key, value] of replacements) playlists.set(key, value)
    root = next.href
    deadline = renewedDeadline
    generation++
  }

  // Offline recovery cannot trust a previously issued CDN URL alone. Read
  // only the owning media playlist through the live content grant. Require the
  // same rendition, timeline, segment URI (except signature) and range.
  async function resumeFragment(sent: string, signal: AbortSignal) {
    for (const [owner, index] of playlists) {
      const slot = index.urls.indexOf(sent)
      if (slot < 0) continue
      const target = new URL(owner)
      if (target.origin !== location.origin || !content.test(target.pathname)) break
      target.searchParams.set('_hls_format', '2')
      target.searchParams.set('_hls_retry', '1')
      const response = await fetch(target, {
        signal, credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      })
      if (response.status !== 200) throw Error('Playlist refused')
      checkOwner(target.href, response.headers.get('X-Playback-Video'), response.headers.get('X-Playback-Quality'), videoId)
      const current = playlistIndex(await response.text(), target.href)
      if (current.layout !== index.layout || !current.urls[slot]) throw Error('Playlist changed')
      return current.urls[slot]
    }
    throw Error('Unverified offline segment')
  }

  // No periodic polling or speculative media requests. The first pending
  // read near expiry and any parallel audio/video reads share one exchange.
  function prepare(ctx: LoaderContext) {
    if (closed || renewing || live || options.canRenew === false || !deadline || left(deadline) > 60_000) return
    const fail = (error: unknown) => {
      if (closed) return
      const cause = error instanceof LeaseRefusal ? error.causeName :
        error instanceof TypeError ? 'network' : 'unavailable'
      const status = error instanceof LeaseRefusal ? error.status : 0
      refuse(begin(ctx, cause, status, 'manifestLeaseRefreshError'))
    }
    if (performance.now() - lastRenewal < 30_000) { fail(new Error('Stale lease')); return }
    lastRenewal = performance.now()
    auth = undefined
    controller = new AbortController()
    const timer = setTimeout(() => fail(new LeaseRefusal(0, 'network')), 8000)
    renewing = refresh(controller.signal).then(() => {
      if (deadline && left(deadline) <= 60_000) throw Error('Stale lease')
    }).catch(fail).finally(() => {
      clearTimeout(timer)
      renewing = null
    })
  }

  function authorize(ctx: LoaderContext, status: number, details: string) {
    if (renewing) return
    const issue = begin(ctx, 'auth', status, details)
    auth = issue
    if (performance.now() - lastRenewal < 30_000) { refuse(issue); return }
    lastRenewal = performance.now()
    controller = new AbortController()
    const timer = setTimeout(() => refuse(issue), 8000)
    renewing = refresh(controller.signal).catch(() => refuse(issue)).finally(() => {
      clearTimeout(timer)
      renewing = null
    })
  }

  class LeaseLoader implements Loader<LoaderContext> {
    private inner: Loader<LoaderContext>
    private cancelled = false
    private cancelRetry?: () => void
    context: LoaderContext | null = null
    stats: Loader<LoaderContext>['stats']

    constructor(private config: HlsConfig) {
      this.inner = new Hls.DefaultConfig.loader(config)
      this.stats = this.inner.stats
    }

    destroy() { this.cancelled = true; this.cancelRetry?.(); this.inner.destroy() }
    abort() { this.cancelled = true; this.cancelRetry?.(); this.inner.abort() }
    getCacheAge() { return this.inner.getCacheAge?.() ?? null }
    getResponseHeader(key: string) { return this.inner.getResponseHeader?.(key) ?? null }

    load(ctx: LoaderContext, policy: LoaderConfiguration, cb: LoaderCallbacks<LoaderContext>) {
      this.context = ctx
      const original = absolute(ctx.url)
      const playlist = ['manifest', 'level', 'audioTrack', 'subtitleTrack'].includes(ctx.type)
      const fragment = ctx.type === 'media-fragment'
      const details = fragment ? 'fragLoadError' : ctx.type + 'LoadError'
      let issue: Failure | undefined
      let resumed: string | undefined
      let replacement = false
      const replace = () => {
        if (closed || this.cancelled || replacement) return
        replacement = true
        this.inner.destroy()
        this.inner = new Hls.DefaultConfig.loader(this.config)
        // The fragment retains the original stats reference.
        this.inner.stats = Object.assign(this.stats, this.inner.stats)
        run()
      }
      const run = () => {
        if (closed || this.cancelled) return
        const sentAt = playlist ? clocks() : undefined
        const requestGeneration = generation
        const sent = resumed ?? aliases.get(original) ?? original
        const request = new URL(sent)
        const localPlaylist = playlist && request.origin === location.origin && content.test(request.pathname)
        if (localPlaylist) request.searchParams.set('_hls_format', '2')
        ctx.url = request.href
        let settled = false
        const failed = (status: number, network: unknown, timeout = false) => {
          if (closed || this.cancelled || settled) return
          settled = true
          const reason = timeout ? (fragment ? 'fragLoadTimeOut' : ctx.type + 'LoadTimeOut') : details
          if (replacement) {
            this.cancelRetry?.()
            refuse(issue ?? begin(ctx, 'unavailable', status, reason))
            return
          }
          if (status === 401 || status === 403) {
            if (!aliases.has(sent) || aliases.get(sent) === sent) authorize(ctx, status, reason)
            if (closed) return
            issue = auth ?? begin(ctx, 'auth', status, reason)
            void Promise.resolve(renewing).then(() => {
              if (closed || this.cancelled) return
              if (!aliases.get(original) || aliases.get(original) === sent) { refuse(issue); return }
              replace()
            })
            return
          }

          const wait = retryWait(status, network, live && fragment)
          const temporary = status === 0 || status === 408 || status >= 500
          issue = begin(ctx, temporary ? 'network' : 'unavailable', status, reason)
          if (wait === undefined) { refuse(issue); return }
          // Failures are owned by this request. Neither the inner XHR nor
          // the outer hls.js error controller receives another retry budget.
          const stop = retryWindow(video, wait, async signal => {
            if (fragment) resumed = await resumeFragment(sent, signal)
          }, () => {
            if (closed || this.cancelled) return
            if (generation !== requestGeneration || (aliases.get(original) ?? original) !== sent) {
              refuse(issue)
              return
            }
            replace()
          }, () => refuse(issue))
          const cancel = () => {
            stop()
            retrying.delete(cancel)
            this.cancelRetry = undefined
          }
          this.cancelRetry = cancel
          retrying.add(cancel)
        }
        this.inner.load(ctx, {
          ...policy, maxRetry: 0,
          loadPolicy: { ...policy.loadPolicy, errorRetry: null, timeoutRetry: null },
        }, {
          ...cb,
          // hls.js XHR invokes progress with the complete body before
          // success. Validate first, then release it to the demuxer once.
          onProgress: undefined,
          onSuccess: (response, stats, context, network) => {
            if (closed || this.cancelled || settled) return
            settled = true
            this.cancelRetry?.()
            if (playlist) {
              try {
                const owner = responseHeader(network, 'X-Playback-Video')
                const quality = responseHeader(network, 'X-Playback-Quality')
                const legacy = localPlaylist && !generation && !replacement &&
                  owner === null && quality === null && response.url === request.href &&
                  /^(?:application|audio)\/(?:vnd\.apple\.mpegurl|x-mpegurl|mpegurl)(?:;|$)/i.test(responseHeader(network, 'Content-Type') ?? '')
                if (!legacy) checkOwner(sent, owner, quality, videoId)
                if (typeof response.data !== 'string') throw Error('Missing playlist')
                if ((context.type === 'manifest' || context.type === 'level') &&
                    response.data.includes('#EXT-X-TARGETDURATION:')) {
                  timeline = /(?:^|\n)#EXT-X-ENDLIST\s*(?:\n|$)/.test(response.data) &&
                    !/#EXT-X-(?:PART:|SKIP:|PLAYLIST-TYPE:EVENT|I-FRAMES-ONLY)/.test(response.data)
                    ? createVodTimeline() : undefined
                }
                playlists.set(sent, playlistIndex(response.data, response.url || sent))
                if (!legacy && localPlaylist && sentAt && response.url === request.href) {
                  const end = expiry(responseHeader(network, 'X-Playback-Segment-Ms'), response.data, sentAt)
                  if (end && (!deadline || left(end) < left(deadline))) deadline = end
                }
                if (response.data.includes('#EXT-X-TARGETDURATION:')) live = !/#EXT-X-(ENDLIST|PLAYLIST-TYPE:VOD)/.test(response.data)
              } catch {
                if (issue) refuse(issue)
                else { close(); options.invalid() }
                return
              }
            }
            const invalid = segmentProblem(context, response, network, timeline)
            if (invalid) { refuse(issue ?? begin(ctx, 'unavailable', response.code || 0, invalid)); return }
            if (generation === requestGeneration && !renewing) delivered(issue, context)
            if (typeof response.data === 'string' || response.data instanceof ArrayBuffer) {
              cb.onProgress?.(stats, context, response.data, network)
            }
            if (!closed && !this.cancelled) cb.onSuccess(response, stats, context, network)
          },
          onTimeout: (_stats, _context, network) => failed(0, network, true),
          onError: (error, _context, network) => failed(error.code, network),
        })
      }
      if (!playlist) prepare(ctx)
      if (renewing) {
        const old = aliases.get(original) ?? original
        const nearExpiry = !playlist && deadline && left(deadline) <= 60_000
        void renewing.then(() => {
          if (closed || this.cancelled) return
          if (nearExpiry && (aliases.get(original) ?? original) === old) {
            refuse(begin(ctx, 'unavailable', 0, 'manifestLeaseUnchanged'))
            return
          }
          run()
        })
      } else run()
    }
  }
  return { loader: LeaseLoader, close, pending: () => Boolean(renewing || retrying.size) }
}
