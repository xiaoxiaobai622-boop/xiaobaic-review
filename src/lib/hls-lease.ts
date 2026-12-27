import Hls, { type HlsConfig, type Loader, type LoaderCallbacks, type LoaderConfiguration, type LoaderContext } from 'hls.js'
import { interval, responseHeader, retryWait, segmentProblem } from './hls-transfer'
import { reportObservedFailure } from './playback-observation'

export type StreamKind = 'hls' | 'source' | '720p' | '1080p' | '2160p'
export type RenewStream = (videoId: string, kind?: StreamKind) => Promise<boolean | string>
type Lease = {
  video: HTMLVideoElement
  videoId: string
  projectId?: string
  manifest: string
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
  if (content.test(url.pathname) && url.searchParams.has('manifest') && url.origin === location.origin) {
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

  function record(issue: Failure, recovered: boolean) {
    reportObservedFailure(video, { ...issue, videoId, projectId, quality: 'hls',
      hlsErrorType: 'networkError', sourceQuality: false, recovered, fallback: false,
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
    if (!result || closed || signal.aborted) throw Error('Not authorized')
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
    const updates = new Map([[root, next.href]])
    const replacements = new Map<string, ReturnType<typeof playlistIndex>>()
    // Only the already loaded playlist tree is read. Never switch levels or
    // splice a fresh presentation into an old SourceBuffer.
    for (const [old, index] of playlists) {
      const target = updates.get(old)
      if (!target || target === old) throw Error('Playlist not renewed')
      const response = await fetch(target, { signal, cache: 'no-store', redirect: 'error' })
      if (!response.ok) throw Error('Playlist refused')
      checkOwner(target, response.headers.get('X-Playback-Video'), response.headers.get('X-Playback-Quality'), videoId)
      const updated = playlistIndex(await response.text(), target)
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
    generation++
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
        const requestGeneration = generation
        const sent = aliases.get(original) ?? original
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
            issue = auth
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
          const until = performance.now() + wait
          const attempt = () => {
            if (closed || this.cancelled) return
            if (generation !== requestGeneration || (aliases.get(original) ?? original) !== sent) {
              refuse(issue)
              return
            }
            const left = until - performance.now()
            if (left > 0) { timer = setTimeout(attempt, Math.ceil(left)); return }
            replace()
          }
          let timer = setTimeout(attempt, wait)
          const deadline = setTimeout(() => refuse(issue), 5000)
          const cancel = () => {
            clearTimeout(timer)
            clearTimeout(deadline)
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
                playlists.set(sent, playlistIndex(response.data, response.url || sent))
                if (response.data.includes('#EXT-X-TARGETDURATION:')) live = !/#EXT-X-(ENDLIST|PLAYLIST-TYPE:VOD)/.test(response.data)
              } catch {
                if (issue) refuse(issue)
                else { close(); options.invalid() }
                return
              }
            }
            const invalid = segmentProblem(context, response, network)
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
      if (renewing) void renewing.then(run)
      else run()
    }
  }
  return { loader: LeaseLoader, close, pending: () => Boolean(renewing || retrying.size) }
}
