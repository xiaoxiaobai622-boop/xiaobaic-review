// Imported by the existing worker. Only explicitly opted-in video requests
// receive a synthetic response. Never store signed URLs or media in caches.
;(() => {
  const block = 256 * 1024
  const maxPage = 2 * 1024 * 1024
  const media = 'https://media.vidx.cn'
  const sha = /^[a-f0-9]{64}$/
  const failed = (status = 409, fault) => Object.assign(new Error('Media request failed'), { status, fault })

  function validate(plan, range) {
    const { size, start, end, from, to, hashes, identity, validator, etag } = plan
    const url = new URL(plan.url)
    if (url.origin !== media || url.username || url.password || url.hash ||
        !/^\?auth_key=\d+-[a-f0-9]{24}-0-[a-f0-9]{32}$/.test(url.search) ||
        ![size, start, end, from, to].every(Number.isSafeInteger) ||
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

  async function describe(request, range, previous, signal) {
    const headers = new Headers({ 'X-Media-Plan': '1', Range: range })
    const validator = previous?.validator || request.headers.get('If-Range')
    if (validator) headers.set('If-Range', validator)
    if (previous) headers.set('X-Media-Replay', previous.identity)
    const response = await fetch(request.url, {
      headers, signal, credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
      cache: 'no-store', referrerPolicy: 'no-referrer',
    })
    if (response.status !== 200) throw failed(response.status)
    if (response.headers.get('X-Media-Plan') !== '1') throw failed()
    const plan = validate(await response.json(), range)
    if (previous && (plan.url === previous.url ||
        Object.keys(previous).some(k => k !== 'url' && JSON.stringify(previous[k]) !== JSON.stringify(plan[k])))) {
      throw failed()
    }
    return { plan, timing: response.headers.get('Server-Timing') }
  }

  async function bytes(plan, signal) {
    const { from, to, size, etag, type, hashes } = plan
    const range = 'bytes=' + from + '-' + to
    const response = await fetch(plan.url, {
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
        if (actual !== expected) throw failed()
      }
    }
    return data
  }

  async function page(request, range, notify) {
    const started = performance.now()
    const signal = request.signal
    const initial = await describe(request, range, null, signal)
    const { plan } = initial
    let data
    try {
      data = await bytes(plan, AbortSignal.any([signal, AbortSignal.timeout(10000)]))
    } catch (error) {
      if (signal.aborted) throw error
      const fault = error.fault || (error.name === 'TimeoutError' ? 'timeout' : error instanceof TypeError ? 'reset' : '')
      const status = error.status || 0
      const incident = { id: crypto.randomUUID(), fault, status, started: performance.timeOrigin + started }
      const budget = Math.min(2500, Math.floor(12500 - (performance.now() - started)))
      const wait = error.wait
      try {
        if (!fault || !plan.immutable || plan.used || budget <= 0 || (wait && wait !== '0')) throw error
        const lease = AbortSignal.any([signal, AbortSignal.timeout(budget)])
        const next = await describe(request, range, plan, lease)
        data = await bytes(next.plan, lease)
        if (error.prefix?.some((v, i) => v !== data[i])) throw failed()
        lease.throwIfAborted()
        notify({ ...incident, result: 206, renewed: true })
      } catch (final) {
        notify({ ...incident, result: final.status >= 400 ? final.status : 503, renewed: false })
        throw final
      }
    }
    return { plan, timing: initial.timing, data: data.subarray(plan.start - plan.from, plan.end - plan.from + 1) }
  }

  async function deliver(event, address) {
    const request = event.request
    const range = request.headers.get('Range')
    const client = event.clientId && await self.clients.get(event.clientId).catch(() => undefined)
    const notify = detail => {
      try {
        client?.postMessage({ kind: 'media-range-v1', attachment: address.searchParams.get('_mp4'), ...detail })
      } catch { /* Client closed during the request. */ }
    }
    try {
      const first = await page(request, range || 'bytes=0-', notify)
      const { plan, data, timing } = first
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
          const next = offset ? await page(request, 'bytes=' + offset + '-', notify) : first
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
    if (event.data === 'media-range-capability' && event.origin === self.location.origin) {
      event.ports[0]?.postMessage('media-range-v1')
    }
  })
  self.addEventListener('fetch', event => {
    const request = event.request
    const url = new URL(request.url)
    if (request.method === 'GET' && url.origin === self.location.origin &&
        /^\/api\/content\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname) &&
        url.searchParams.get('_edge') === '1' && /^[a-f0-9]{32}$/.test(url.searchParams.get('_mp4'))) {
      event.respondWith(deliver(event, url))
    }
  })
})()
