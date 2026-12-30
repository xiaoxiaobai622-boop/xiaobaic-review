// Imported by the existing worker. Only explicitly opted-in video requests
// receive a synthetic response. Never store signed URLs or media in caches.
;(() => {
  const block = 256 * 1024
  const maxPage = 2 * 1024 * 1024
  const media = 'https://media.vidx.cn'
  const sha = /^[a-f0-9]{64}$/
  const failed = (status = 409, fault) => Object.assign(new Error('Media request failed'), { status, fault })

  function validate(plan, range, tutorial) {
    if (!plan || typeof plan !== 'object' || typeof plan.used !== 'boolean') throw failed()
    if (tutorial) {
      const url = new URL(plan.url)
      if (url.origin !== media || url.username || url.password || url.hash ||
          !/^\?auth_key=\d+-[a-f0-9]{24}-0-[a-f0-9]{32}$/.test(url.search)) throw failed()
    } else if ('url' in plan) throw failed()
    const { size, start, end, from, to, hashes, identity, validator, etag } = plan
    if (![size, start, end, from, to].every(Number.isSafeInteger) ||
        size <= 0 || start < 0 || end < start || end >= size || end - start >= maxPage ||
        !sha.test(identity) || typeof plan.immutable !== 'boolean' ||
        !/^"[^"\s]+"$/.test(etag) || !/^"[^"\s]+"$/.test(validator) ||
        !/^video\/[\w.+-]+$/.test(plan.type)) throw failed()
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
    if (!match || !(match[1] || match[2])) throw failed(416)
    const first = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
    const last = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
    if (start !== first || end > last || (end < last && end - start + 1 < 512 * 1024)) throw failed()
    if (hashes) {
      if (from !== Math.floor(start / block) * block ||
          to !== Math.min(size, Math.ceil((end + 1) / block) * block) - 1 ||
          !Array.isArray(hashes) || hashes.length !== Math.ceil((to - from + 1) / block) ||
          !hashes.every(hash => sha.test(hash))) throw failed()
    } else if (from !== start || to !== end || validator !== etag) throw failed()
    return plan
  }

  async function describe(request, range, previous, signal, pinned = false) {
    // Only the registered public tutorial can deliver a v1 CDN plan.
    // Scoped grants always return bytes on the authorized request itself.
    const address = new URL(request.url)
    const tutorial = address.pathname === '/api/help/tutorial/video'
    const headers = new Headers({ 'X-Media-Plan': tutorial ? '1' : '2', Range: range })
    const validator = previous?.validator || request.headers.get('If-Range')
    if (validator) headers.set('If-Range', validator)
    if (previous) headers.set('X-Media-Replay', previous.identity)
    if (pinned) headers.set('X-Media-Replay', 'pinned')
    const response = await fetch(request.url, {
      headers, signal, credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer',
    })
    if (response.status !== (tutorial ? 200 : 206)) {
      response.body?.cancel().catch(() => {})
      if (!tutorial && response.status === 409 && response.headers.get('X-Media-Integrity') === 'rejected') {
        throw failed(409, 'integrity')
      }
      const error = failed(response.status >= 400 ? response.status : 409)
      // A plan is a same-origin authorization exchange, not a CDN GET.
      // Do not stack a second retry on top of the origin's metadata repair.
      if (response.status === 503 && !previous && !pinned &&
          /^\/api\/content\/[A-Za-z0-9_-]{1,128}$/.test(new URL(request.url).pathname)) {
        error.fault = 'plan'
        error.wait = response.headers.get('Retry-After')
        const timing = response.headers.get('Server-Timing') || ''
        error.spent = /\bmp4(?:net|auth|renew)\b/i.test(timing)
        const first = /mp4net;desc="(http|reset|timeout|truncated)-(0|206|408|500|502|503|504)-([a-f0-9-]{36})"/.exec(timing)
        const auth = /mp4auth;desc="(401|403)-([a-f0-9-]{36})"/.exec(timing)
        if (first) error.original = { id: first[3], fault: first[1], status: Number(first[2]) }
        else if (auth) error.original = { id: auth[2], fault: 'auth', status: Number(auth[1]) }
      }
      throw error
    }
    if (!tutorial) {
      try {
        if (response.headers.get('X-Media-Plan') !== '2') throw failed()
        const raw = response.headers.get('X-Media-Page')
        if (!raw || raw.length > 4096) throw failed()
        const plan = validate(JSON.parse(raw), range, false)
        if (pinned && (!plan.immutable || !plan.used || response.headers.get('X-Media-Replay') !== 'pinned')) throw failed()
        if (previous && Object.keys(previous).some(k => JSON.stringify(previous[k]) !== JSON.stringify(plan[k]))) throw failed()
        return { plan, response, timing: response.headers.get('Server-Timing') }
      } catch (error) {
        response.body?.cancel().catch(() => {})
        throw error
      }
    }
    if (response.headers.get('X-Media-Plan') !== '1') throw failed()
    const plan = validate(await response.json(), range, true)
    if (pinned && (!plan.immutable || plan.used !== true ||
        response.headers.get('X-Media-Replay') !== 'pinned')) throw failed()
    if (tutorial) {
      const revision = address.searchParams.get('v')
      if (!sha.test(revision) || plan.validator !== '"' + revision + '"' || !plan.immutable ||
          !plan.hashes || !new URL(plan.url).pathname.endsWith('/' + revision + '.mp4')) throw failed()
    }
    if (previous && (plan.url === previous.url ||
        Object.keys(previous).some(k => k !== 'url' && JSON.stringify(previous[k]) !== JSON.stringify(plan[k])))) {
      throw failed()
    }
    return { plan, timing: response.headers.get('Server-Timing') }
  }

  async function bytes({ plan, response: scoped }, signal) {
    const { from, to, size, etag, type, hashes } = plan
    const range = 'bytes=' + from + '-' + to
    const response = scoped || await fetch(plan.url, {
      headers: { Range: range }, credentials: 'omit', mode: 'cors', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal,
    })
    const h = response.headers
    const status = response.status
    const reject = error => {
      response.body?.cancel().catch(() => {})
      throw error
    }
    if (status !== 206) {
      const fault = [401, 403].includes(status) ? 'auth' : [408, 500, 502, 503, 504].includes(status) ? 'http' : undefined
      const error = failed(status >= 400 ? status : 409, fault)
      error.wait = h.get('Retry-After')
      reject(error)
    }
    const mime = h.get('Content-Type')?.split(';')[0].trim().toLowerCase()
    const compatible = mime === type || ['application/octet-stream', 'binary/octet-stream'].includes(mime) ||
      (type === 'video/mp4' && ['video/x-m4v', 'application/mp4'].includes(mime))
    const length = to - from + 1
    if (!compatible || h.get('ETag') !== etag || h.get('Content-Range') !== 'bytes ' + from + '-' + to + '/' + size ||
        (h.has('Content-Length') && h.get('Content-Length') !== String(length)) ||
        (h.has('Content-Encoding') && h.get('Content-Encoding') !== 'identity') ||
        (h.has('Accept-Ranges') && h.get('Accept-Ranges') !== 'bytes') || !response.body) reject(failed())
    const data = new Uint8Array(length)
    const reader = response.body.getReader()
    let offset = 0
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        if (offset + part.value.length > length) throw failed()
        data.set(part.value, offset)
        offset += part.value.length
      }
    } catch (error) {
      reader.cancel().catch(() => {})
      if (error.status) throw error
      throw Object.assign(failed(206, 'truncated'), { prefix: data.subarray(0, offset) })
    }
    if (offset !== length) throw Object.assign(failed(206, 'truncated'), { prefix: data.subarray(0, offset) })
    if (hashes) {
      for (const [n, expected] of hashes.entries()) {
        const digest = await crypto.subtle.digest('SHA-256', data.subarray(n * block, (n + 1) * block))
        const actual = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, '0')).join('')
        if (actual !== expected) throw failed(409, 'integrity')
      }
    }
    return data
  }

  async function page(request, range, notify, noticed) {
    const started = performance.now()
    const signal = request.signal
    let initial
    try {
      initial = await describe(request, range, null, AbortSignal.any([signal, AbortSignal.timeout(12500)]))
    } catch (error) {
      if (error.fault === 'integrity') {
        notify({ id: crypto.randomUUID(), fault: 'integrity', status: 206, started: performance.timeOrigin + started,
          result: 409, renewed: false, integrityMismatch: true })
      }
      if (error.fault !== 'plan') throw error
      const first = error.original || { id: crypto.randomUUID(), fault: 'plan', status: 503 }
      const incident = { ...first, started: performance.timeOrigin + started }
      try { noticed?.(incident) } catch { /* Keep diagnostics off the transport path. */ }
      try {
        // A single bounded replay owns both planning and the actual bytes.
        // Redis holds the immutable pin even if the worker has since slept.
        const budget = Math.min(2500, Math.floor(12500 - (performance.now() - started)))
        const delay = error.wait == null || error.wait === '0' ? 150 :
          /^[12]$/.test(error.wait) ? Number(error.wait) * 1000 : Infinity
        if (error.spent || delay >= budget) throw error
        const lease = AbortSignal.any([signal, AbortSignal.timeout(budget)])
        lease.throwIfAborted()
        await new Promise((resolve, reject) => {
          const cancel = () => { clearTimeout(timer); reject(lease.reason) }
          const timer = setTimeout(() => {
            lease.removeEventListener('abort', cancel)
            resolve()
          }, delay)
          lease.addEventListener('abort', cancel, { once: true })
        })
        lease.throwIfAborted()
        const renewed = await describe(request, range, null, lease, true)
        const { plan, timing } = renewed
        lease.throwIfAborted()
        const data = await bytes(renewed, lease)
        lease.throwIfAborted()
        notify({ ...incident, start: plan.start, end: plan.end, result: 206, renewed: true })
        return { plan, timing, data: data.subarray(plan.start - plan.from, plan.end - plan.from + 1) }
      } catch (final) {
        const cancelled = signal.aborted && signal.reason?.name === 'AbortError'
        notify({ ...incident, result: cancelled ? 0 : final.status >= 400 ? final.status : 503,
          renewed: false, cancelled, ...(final.fault === 'integrity' && { integrityMismatch: true }) })
        throw final
      }
    }
    const { plan } = initial
    let data, metadataIssue
    // The public tutorial has no per-member control monitor. Keep the
    // original incident if a version-bound metadata read needed repair.
    if (initial.timing && new URL(request.url).pathname === '/api/help/tutorial/video') {
      const original = /mp4net;desc="(http|timeout|reset)-(0|408|500|502|503|504)-([a-f0-9-]{36})"/.exec(initial.timing)
      if (original && plan.used && initial.timing.includes('mp4renew')) {
        metadataIssue = { id: original[3], fault: original[1], status: Number(original[2]), started: performance.timeOrigin + started,
          start: plan.start, end: plan.end }
      }
    }
    try {
      data = await bytes(initial, AbortSignal.any([signal, AbortSignal.timeout(10000)]))
    } catch (error) {
      if (signal.aborted) throw error
      const fault = error.fault || (error.name === 'TimeoutError' ? 'timeout' : error instanceof TypeError ? 'reset' : '')
      // A rejected digest follows a real 206. 409 is the local refusal,
      // not the status returned by the CDN. Never replay known bad bytes.
      const status = fault === 'integrity' ? 206 : error.status || 0
      const incident = metadataIssue || { id: crypto.randomUUID(), fault, status, start: plan.start, end: plan.end, started: performance.timeOrigin + started }
      // Keep the absolute first missing byte locally. In a verified plan
      // alignment can add bytes before the requested logical range.
      if (!metadataIssue && error.prefix?.length) incident.missing = Math.max(plan.start, plan.from + error.prefix.length)
      const budget = Math.min(2500, Math.floor(12500 - (performance.now() - started)))
      // The eventual result can arrive on the other side of a user seek.
      // Preserve when the *first* failure was observed, separate from its outcome.
      if (noticed && fault && fault !== 'integrity' && !metadataIssue) {
        try { noticed({ id: incident.id, fault, status, started: incident.started }) } catch { /* Evidence is optional. */ }
      }
      const wait = error.wait
      try {
        if (!fault || fault === 'integrity' || !plan.immutable || plan.used || budget <= 0 || (wait && wait !== '0')) throw error
        const lease = AbortSignal.any([signal, AbortSignal.timeout(budget)])
        const next = await describe(request, range, plan, lease)
        data = await bytes(next, lease)
        if (error.prefix?.some((v, i) => v !== data[i])) throw failed()
        lease.throwIfAborted()
        notify({ ...incident, result: 206, renewed: true })
      } catch (final) {
        // Cancelling a repair must not invent a 503. Preserve the real
        // original fault, without turning the user's seek into a failure.
        if (signal.aborted && signal.reason?.name === 'AbortError' && fault !== 'integrity' &&
            final.fault !== 'integrity' && !metadataIssue) {
          notify({ ...incident, result: 0, renewed: false, cancelled: true })
          throw final
        }
        notify({ ...incident, result: final.status >= 400 ? final.status : 503, renewed: false,
          ...(final.fault === 'integrity' && { integrityMismatch: true }) })
        throw final
      }
    }
    if (metadataIssue) notify({ ...metadataIssue, result: 206, renewed: true })
    return { plan, timing: initial.timing, data: data.subarray(plan.start - plan.from, plan.end - plan.from + 1) }
  }

  // The browser bundle imports this same validated reader when service
  // workers are disabled. A page must never install worker event handlers.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { readMediaPage: page }
    return
  }

  // For the public tutorial only, pass the front index to the initiating
  // tab. Never pass mdat payload, media URLs, identity or auth data. This
  // local message is only used to bind recovery to the actual sample PTS.
  function timeline(address, client, plan, data) {
    if (address.pathname !== '/api/help/tutorial/video' || !client || !plan.hashes ||
        plan.start !== 0 || plan.validator !== '"' + address.searchParams.get('v') + '"') return
    try {
      const bytes = new DataView(data.buffer, data.byteOffset, data.byteLength)
      let movie = false
      for (let p = 0, n = 0; p + 8 <= Math.min(data.length, 512 * 1024) && n < 24; n++) {
        const size = bytes.getUint32(p)
        const kind = String.fromCharCode(...data.subarray(p + 4, p + 8))
        if (size < 8) return
        if (kind === 'mdat') {
          if (!movie || p + size !== plan.size) return
          const index = new Uint8Array(p + 16)
          index.set(data.subarray(0, p + 8))
          client.postMessage({ kind: 'tutorial-index-v1', attachment: address.searchParams.get('_mp4'),
            size: plan.size, index }, [index.buffer])
          return
        }
        if (!['ftyp', 'moov', 'free'].includes(kind)) return
        movie ||= kind === 'moov'
        p += size
      }
    } catch { /* Losing optional evidence cannot interrupt delivery. */ }
  }

  // A media element can estimate a different buffered time for the same
  // byte. Inspect only ISO boxes already delivered for this tab and nonce.
  // Never read extra bytes, retain mdat payload or share a signed URL.
  const tables = new Map()
  const containers = new Set(['moov','trak','edts','mdia','minf','stbl','mvex','moof','traf'])
  const numbers = new Set(['stsz','stco','co64','stsc','stts','ctts','stss','elst','trex','trun','tfhd','tfdt'])
  function cleanTable(raw) {
    // Send only sample-table fields to the initiating tab after a repair.
    // Discard other boxes (including names, tags, artwork and codecs).
    const view = new DataView(raw.buffer)
    let count = 0
    function scrub(at, end, depth) {
      while (at < end) {
        const length = view.getUint32(at)
        if (length < 8 || at + length > end || depth > 8 || ++count > 512) throw Error()
        const kind = String.fromCharCode(...raw.subarray(at + 4, at + 8))
        if (containers.has(kind)) scrub(at + 8, at + length, depth + 1)
        else if (kind === 'mvhd' || kind === 'tkhd' || kind === 'mdhd' || kind === 'hdlr') {
          const off = kind === 'hdlr' ? 8 : raw[at + 8] ? 20 : 12
          const width = kind === 'hdlr' || kind === 'tkhd' ? 4 : raw[at + 8] ? 12 : 8
          if (8 + off + width > length) throw Error()
          raw.fill(0, at + 9, at + 8 + off)
          raw.fill(0, at + 8 + off + width, at + length)
        } else if (!numbers.has(kind)) {
          view.setUint32(at + 4, 0x66726565)
          raw.fill(0, at + 8, at + length)
        }
        at += length
      }
    }
    scrub(0, raw.length, 0)
    return raw
  }

  function indexPage(client, address, { plan, data }, issue) {
    if (!client || address.pathname === '/api/help/tutorial/video' || plan.type !== 'video/mp4') return
    const key = client.id + ':' + address.searchParams.get('_mp4')
    const now = performance.now()
    for (const [id, entry] of tables) if (now - entry.used > 300000) tables.delete(id)
    let state = tables.get(key)
    try {
      if (!state && !plan.start) {
        if (tables.size >= 4) tables.delete(tables.keys().next().value)
        state = { id: plan.identity, next: 0, pairs: [] }
        tables.set(key, state)
      }
      if (!state || state.id !== plan.identity) return
      state.used = now
      // The cursor always comes from the size of the previous top-level
      // box. Never scan arbitrary bytes for 'moof' or guess missing tables.
      const at = plan.start
      const until = plan.end + 1
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      for (let n = 0; state.next >= at && state.next < until && n < 128; n++) {
        if (!state.part) {
          const p = state.next - at
          if (p + 8 > data.length) return
          const kind = String.fromCharCode(...data.subarray(p + 4, p + 8))
          const length = view.getUint32(p)
          if (length < 8 || state.next + length > plan.size) throw Error()
          if (kind !== 'moov' && kind !== 'moof') {
            if (kind === 'mdat' && state.movie) {
              if (state.moof && state.moof.offset + state.moof.raw.length === state.next) {
                const { offset, raw } = state.moof
                const header = new Uint8Array(raw.length + 8)
                header.set(raw)
                header.set(data.subarray(p, p + 8), raw.length)
                state.pairs.push({ offset, header, end: state.next + length })
                state.moof = undefined
                while (state.pairs.length > 32 ||
                    state.pairs.reduce((sum, pair) => sum + pair.header.length, 0) > 512 * 1024) {
                  state.pairs.shift()
                }
              } else if (state.next + length === plan.size && !state.pairs.length) {
                state.media = [state.next + 8, plan.size]
              }
            }
            state.next += length
            continue
          }
          if (length > (kind === 'moov' ? 4 * 1024 * 1024 : 256 * 1024)) throw Error()
          state.part = { kind, offset: state.next, raw: new Uint8Array(length) }
        }
        const { kind, offset, raw } = state.part
        const stop = Math.min(offset + raw.length, until)
        raw.set(data.subarray(state.next - at, stop - at), state.next - offset)
        state.next = stop
        if (stop !== offset + raw.length) return
        state.part = undefined
        if (kind === 'moov') state.movie = cleanTable(raw).subarray(8)
        else state.moof = { offset, raw: cleanTable(raw) }
      }
      if (!issue || !state.movie) return
      const movie = state.movie
      if (state.media) return { movie, media: state.media }
      const start = issue.missing ?? at
      const pairs = state.pairs.filter(p => p.offset < until && p.end > start)
      if (!pairs.length || pairs[0].offset > start || pairs.at(-1).end < until ||
          pairs.some((p, i) => i && p.offset !== pairs[i - 1].end)) return
      return { movie, pairs }
    } catch { tables.delete(key) }
  }

  async function deliver(event, address) {
    const request = event.request
    const range = request.headers.get('Range')
    const client = event.clientId && await self.clients.get(event.clientId).catch(() => undefined)
    const notify = detail => {
      try {
        client?.postMessage({ kind: 'media-range-v1', attachment: address.searchParams.get('_mp4'), ...detail })
      } catch {
        if (detail.tables) {
          delete detail.tables
          notify(detail)
        }
      }
    }
    async function verified(range) {
      let issue
      const result = await page(request, range, detail => {
        if (detail.renewed) issue = detail
        else notify(detail)
      }, detail => {
        if (address.pathname !== '/api/help/tutorial/video') {
          client?.postMessage({ kind: 'media-range-notice-v1', attachment: address.searchParams.get('_mp4'), ...detail })
        }
      })
      const evidence = indexPage(client, address, result, issue)
      if (issue) notify(evidence ? { ...issue, tables: evidence } : issue)
      return result
    }
    try {
      const first = await verified(range || 'bytes=0-')
      const { plan, data, timing } = first
      timeline(address, client, plan, data)
      const headers = new Headers({
        'Content-Type': plan.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
        ETag: plan.validator, 'Content-Length': String(range ? data.length : plan.size),
      })
      if (timing) headers.set('Server-Timing', timing)
      if (range) {
        headers.set('Content-Range', 'bytes ' + plan.start + '-' + plan.end + '/' + plan.size)
        return new Response(data, { status: 206, headers })
      }
      // A non-range GET is a whole representation. Pull a page at a time.
      let offset = 0
      const stream = new ReadableStream({
        async pull(controller) {
          const next = offset ? await verified('bytes=' + offset + '-') : first
          if (next.plan.identity !== plan.identity || next.plan.size !== plan.size) throw failed()
          controller.enqueue(next.data)
          offset += next.data.length
          if (offset === plan.size) controller.close()
        },
      }, { highWaterMark: 0 })
      return new Response(stream, { headers })
    } catch (error) {
      const status = error.status >= 400 && error.status < 600 ? error.status : 503
      return new Response(null, { status, headers: {
        'Cache-Control': 'no-store', 'Server-Timing': 'mp4denied;desc="' + status + '"',
      } })
    }
  }

  self.addEventListener('message', event => {
    if (event.data?.kind === 'release-video-index' && event.origin === self.location.origin &&
        event.source?.id && /^[a-f0-9]{32}$/.test(event.data.attachment)) {
      tables.delete(event.source.id + ':' + event.data.attachment)
    }
    if (event.data === 'tutorial-range-capability' && event.origin === self.location.origin) {
      event.ports[0]?.postMessage('tutorial-range-v1')
    }
    if (event.data === 'media-range-capability-v2' && event.origin === self.location.origin) {
      event.ports[0]?.postMessage('media-range-v2')
    }
    if (event.data === 'media-range-capability' && event.origin === self.location.origin) {
      event.ports[0]?.postMessage('media-range-v1')
    }
  })
  self.addEventListener('fetch', event => {
    const request = event.request
    const url = new URL(request.url)
    if (request.method === 'GET' && !request.headers.has('X-Media-Plan') && url.origin === self.location.origin &&
        (/^\/api\/content\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname) ||
          (url.pathname === '/api/help/tutorial/video' && sha.test(url.searchParams.get('v')))) &&
        url.searchParams.get('_edge') === '1' && /^[a-f0-9]{32}$/.test(url.searchParams.get('_mp4'))) {
      event.respondWith(deliver(event, url))
    }
  })
})()
