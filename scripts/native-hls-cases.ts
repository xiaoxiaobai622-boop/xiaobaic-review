import { strict as assert } from 'node:assert'
import { mock } from 'node:test'
import { watchNativeHls, matchNativeRetry, type NativeIssue, type NativeWait } from '../src/lib/native-hls-watch'

// Deterministic event replay. No networking, real timers, browser or media required.
function fixture(start = 7.91, hasFrames = true, manualRetry?: NativeIssue) {
  const doc = Object.assign(new EventTarget(), { hidden: false, defaultView: new EventTarget() })
  const frames = new Map<number, VideoFrameRequestCallback>()
  let sequence = 0
  const media = Object.assign(new EventTarget(), {
    ownerDocument: doc, currentTime: start, readyState: 2, paused: false, seeking: false,
    intended: true as boolean | undefined, networkState: 2, preload: 'auto', isConnected: true, duration: 24, ended: false, playbackRate: 1,
    buffered: { length: 1, start: () => 0, end: () => Math.max(0, start - 0.12) },
    requestVideoFrameCallback: hasFrames ? (fn: VideoFrameRequestCallback) => {
      frames.set(++sequence, fn)
      return sequence
    } : undefined,
    cancelVideoFrameCallback: (n: number) => frames.delete(n),
  })
  const events: (NativeIssue & { recovered: boolean })[] = []
  const notices: (NativeWait | null)[] = []
  const stops: NativeIssue[] = []
  const reviews: (NativeIssue | null)[] = []
  const watcher = watchNativeHls(media as unknown as HTMLVideoElement, {
    manualRetry, intended: () => media.intended,
    report: (issue, recovered) => events.push({ ...issue, recovered }),
    review: issue => reviews.push(issue),
    terminal: issue => stops.push(issue),
    notice: n => notices.push(n),
  })
  function emit(name: string) { media.dispatchEvent(new Event(name)) }
  function show(pts: number, presentedFrames = sequence, clock = pts) {
    media.currentTime = clock
    const pending = [...frames.values()]
    frames.clear()
    for (const fn of pending) fn(Date.now(), { mediaTime: pts, presentedFrames } as VideoFrameCallbackMetadata)
  }
  return { media, events, stops, reviews, notices, emit, show, doc, frames, close: watcher.close }
}

export function checkNativeHls() {
  mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const tick = (ms: number) => mock.timers.tick(ms)
  const now = mock.method(performance, 'now', () => Date.now())
  let count = 0
  const test = (name: string, run: (f: ReturnType<typeof fixture>) => void, t = 7.91, frames = true, manual?: NativeIssue) => {
    const f = fixture(t, frames, manual)
    try {
      run(f)
      count++
    } catch (error) {
      throw new Error(name, { cause: error })
    } finally {
      f.close()
      assert.equal(f.frames.size, 0)
    }
  }
  try {
    for (const start of ['awaiting', 'preload', 'pause', 'cancelled', 'hidden', 'ready', 'metadata']) {
      test('组件尚未调用 play 的首片等待 ' + start, f => {
        f.media.readyState = 1
        f.media.paused = true
        if (start === 'preload') f.media.intended = undefined
        if (start === 'metadata') f.media.preload = 'metadata'
        f.emit('loadstart')
        f.emit('loadedmetadata')
        tick(1600)
        if (start === 'pause') f.emit('pause')
        if (start === 'cancelled') f.media.intended = false
        if (start === 'hidden') { f.doc.hidden = true; f.doc.dispatchEvent(new Event('visibilitychange')) }
        if (start === 'ready') { f.media.readyState = 2; f.emit('loadeddata') }
        f.emit('stalled')
        tick(2400)
        assert.deepEqual(f.events.map(e => e.hlsErrorDetails), start === 'awaiting' ? ['nativeHlsStartupStalled'] : [])
      }, 0)
    }
    test('首片持续无画面，仅一次提示和终止', f => {
      f.emit('play')
      tick(3999)
      assert.equal(f.events.length, 0)
      f.emit('stalled')
      tick(1)
      assert.deepEqual(f.notices, ['nativeHlsStartupStalled'])
      for (let i = 0; i < 84; i++) {
        f.emit('waiting')
        f.emit('playing')
        tick(1000)
      }
      assert.equal(f.events.length, 1)
      assert.equal(f.events[0].position, 0)
      assert.deepEqual(f.stops.map(i => i.incidentId), [f.events[0].incidentId])
    }, 0)
    test('等待后再到一帧，仍能查出停顿', f => {
      f.emit('waiting')
      tick(100)
      f.show(7.92)
      tick(4000)
      assert.equal(f.events[0]?.hlsErrorDetails, 'nativeHlsBufferStalled')
      assert.equal(f.events[0]?.position, 7.92)
    })
    test('持续出画后同一事件仅恢复一次', f => {
      f.emit('waiting')
      tick(4000)
      f.media.readyState = 4
      f.emit('playing')
      f.emit('timeupdate')
      for (let i = 0; i <= 36; i++) {
        tick(40)
        f.show(7.92 + i / 25)
        if (i < 25) assert.equal(f.events.length, 1)
      }
      tick(60000)
      assert.deepEqual(f.events.map(e => e.recovered), [false, true])
      assert.equal(f.events[0].incidentId, f.events[1].incidentId)
      assert.equal(f.stops.length, 0)
    })
    test('无帧回调不以时钟代替恢复', f => {
      f.emit('waiting')
      tick(4000)
      f.media.readyState = 4
      f.media.currentTime = 9
      f.emit('playing')
      f.emit('timeupdate')
      tick(35000)
      assert.deepEqual(f.events.map(e => e.recovered), [false])
      assert.equal(f.stops.length, 0)
    }, 7.91, false)
    for (const mode of ['pause', 'seeking', 'ended', 'pagehide', 'hidden', 'intent', 'buffered', 'tail', 'switch', 'short']) {
      test(mode, f => {
        f.emit('waiting')
        tick(1000)
        if (mode === 'pause') f.media.paused = true
        if (mode === 'seeking') f.media.seeking = true
        if (mode === 'ended') f.media.ended = true
        if (mode === 'pagehide') f.doc.defaultView.dispatchEvent(new Event('pagehide'))
        if (mode === 'hidden') { f.doc.hidden = true; f.doc.dispatchEvent(new Event('visibilitychange')) }
        if (mode === 'intent') f.media.intended = false
        if (mode === 'buffered') f.media.buffered.end = () => 20
        if (mode === 'tail') f.media.duration = 7.98
        if (mode === 'switch') f.close()
        if (mode === 'short') { f.media.readyState = 4; f.emit('playing') }
        f.emit(mode)
        tick(60000)
        assert.equal(f.events.length + f.stops.length, 0)
      })
    }
    for (const mode of ['gap', 'coalesced', 'seek', 'pause', 'background', 'loop', 'ratechange', 'no-clock']) {
      test(mode, f => {
        f.media.readyState = 4
        f.emit('play')
        // Establish the preceding 25 fps cadence before the missing segment.
        for (let n = -8; n <= 0; n++) { tick(40); f.show(7.96 + n / 25, 198 + n) }
        const stale = [...f.frames.values()][0]
        if (mode === 'seek') { f.emit('seeking'); f.emit('seeked') }
        if (mode === 'pause') { f.emit('pause'); f.emit('play') }
        if (mode === 'ratechange') { f.media.playbackRate = 2; f.emit('ratechange') }
        if (mode === 'background') {
          f.doc.defaultView.dispatchEvent(new Event('pagehide'))
          f.doc.defaultView.dispatchEvent(new Event('pageshow'))
        }
        for (let i = 1; i <= 16; i++) {
          tick(250)
          f.media.currentTime = 7.96 + i / 4
          if (mode !== 'no-clock') f.emit('timeupdate')
        }
        if (mode === 'seek') stale(Date.now(), { mediaTime: 12, presentedFrames: 199 } as VideoFrameCallbackMetadata)
        f.show(mode === 'loop' ? 0 : 12, mode === 'coalesced' ? 299 : 199)
        f.emit('ended')
        if (mode === 'gap') {
          assert.equal(f.events.length, 1)
          assert.equal(f.stops.length, 0)
          assert.equal(f.events[0].cause, 'observation')
          assert.equal(f.reviews[0]?.incidentId, f.events[0].incidentId)
          assert.equal(f.frames.size, 0)
          const e = f.events[0]
          assert.deepEqual([e.hlsErrorDetails, e.position, e.presentationEnd, e.recovered],
            ['nativeHlsPresentationGap', 7.96, 12, false])
        } else assert.equal(f.events.length, 0)
      })
    }
    for (const mode of ['aligned', 'short', 'half', 'double', '12fps', '1fps', 'sparse', 'variable',
      'insufficient', 'paused', 'jump', 'hidden', 'coalesced', 'discontinuous', 'duration',
      'loop', 'rate-change', 'live', 'tail', 'clock-sleep', 'clock-burst', 'clock-stuck', 'no-rvfc']) {
      test('连续呈现证据 · ' + mode, f => {
        const rate = mode === 'half' ? 0.5 : mode === 'double' ? 2 : 1
        const period = mode === '1fps' ? 1 : mode === '12fps' ? 1 / 12 : mode === 'sparse' ? 2.6 : 0.04
        const width = mode === 'short' ? 1.2 : 2.6
        const to = mode === 'loop' ? 0 : 12
        const from = 12 - width
        f.media.playbackRate = rate
        f.media.readyState = 4
        f.media.duration = mode === 'live' ? Infinity : mode === 'tail' ? 12 : 24
        if (mode === 'discontinuous') Object.assign(f.media, { seekable: {
          length: 2, start: (index: number) => index === 0 ? 0 : to,
          end: (index: number) => index === 0 ? from + 0.04 : 24,
        } })
        f.emit('play')
        const observations = mode === 'insufficient' ? 2 : mode === 'sparse' ? 3 : 8
        for (let n = observations; n >= 0; n--) {
          tick(Math.round((mode === 'variable' && n === 0 ? 0.8 : period) * 1000 / rate))
          const t = from - n * period - (mode === 'variable' && n > 0 ? 0.76 : 0)
          f.show(t, 236 - n)
        }
        if (mode === 'duration') f.emit('durationchange')
        if (mode === 'paused') { f.media.paused = true; f.emit('pause'); f.media.paused = false; f.emit('play') }
        if (mode === 'jump') { f.emit('seeking'); f.emit('seeked') }
        if (mode === 'hidden') { f.doc.hidden = true; f.doc.dispatchEvent(new Event('visibilitychange')) }
        if (mode === 'rate-change') { f.media.playbackRate = 2; f.emit('ratechange') }
        const wall = Math.round(1000 * width / rate)
        if (mode === 'clock-sleep') tick(wall)
        else {
          for (let elapsed = 100; elapsed <= wall; elapsed += 100) {
            tick(100)
            f.media.currentTime = mode === 'clock-stuck' ? from : from + elapsed * rate / 1000
            if (mode !== 'clock-burst' || elapsed >= wall - 100) f.emit('timeupdate')
          }
        }
        if (mode === 'hidden') { f.doc.hidden = false; f.doc.dispatchEvent(new Event('visibilitychange')) }
        f.show(to, mode === 'coalesced' ? 301 : 237)
        f.emit('ended')
        if (['aligned', 'short', 'half', 'double', '12fps'].includes(mode)) {
          assert.equal(f.events.length, 1)
          assert.equal(f.stops.length, 0)
          const e = f.events[0]
          assert.equal(e.cause, 'observation')
          assert.deepEqual([e.position, e.presentationEnd, e.hlsErrorDetails, e.recovered],
            [from, to, 'nativeHlsPresentationGap', false])
          assert.equal(e.incidentId, f.reviews[0]?.incidentId)
        } else assert.equal(f.events.length + f.stops.length, 0)
      }, 9.4, mode !== 'no-rvfc')
    }
    for (const mode of ['cut190', 'coalesced', 'low-after', 'irregular', 'multiple', 'hidden']) {
      test('原生 190 包样本 · ' + mode, f => {
        f.media.readyState = 4
        f.emit('play')
        // WKWebView. Adjacent frame counts 246..258. 11 x 40 ms then
        // 160 ms before 10.60 -> 12.00. No evidence of an HTTP status.
        for (let n = 0; n < 12; ++n) {
          const offset = mode === 'irregular' && n % 2 === 0 ? 0.019 : 0
          const extra = mode === 'multiple' && n < 5 ? -0.12 : 0
          tick(mode === 'multiple' && n === 5 ? 160 : 40)
          f.show(10 + n / 25 + offset + extra, 246 + n)
        }
        tick(160)
        f.show(10.6, 258)
        for (let n = 1; n <= 14; ++n) {
          if (mode === 'hidden' && (n === 1 || n === 11)) {
            f.doc.hidden = n === 1
            f.doc.dispatchEvent(new Event('visibilitychange'))
          }
          tick(100)
          f.media.currentTime = 10.6 + n / 10
          f.emit('timeupdate')
        }
        f.show(12, mode === 'coalesced' ? 262 : 259)
        assert.equal(f.events.length, 0)
        tick(mode === 'low-after' ? 1000 : 40)
        f.show(mode === 'low-after' ? 13 : 12.04, 260)
        assert.deepEqual(f.events.map(e => [e.cause, e.position, e.presentationEnd, e.recovered]),
          mode === 'cut190' ? [['observation', 10.6, 12, false]] : [])
        assert.equal(f.stops.length, 0)
      }, 10)
    }
    for (const mode of ['covered', 'repeat', 'seek-away', 'insufficient', 'stopped']) {
      test('2.60 秒缺口复核 · ' + mode, f => {
        f.media.readyState = 4
        f.emit('play')
        f.show(9.4, 1)
        for (let n = 1; n <= 90; ++n) {
          tick(40)
          f.media.currentTime = 9.4 + n / 25
          f.emit('timeupdate')
          if (mode === 'seek-away' && n === 2) { f.emit('seeking'); f.emit('seeked') }
          if ((mode === 'repeat' || mode === 'seek-away') && n < 65) continue
          if (mode === 'insufficient' && n >= 64) continue
          if (mode === 'stopped' && n === 50) f.close()
          f.show(9.4 + n / 25, mode === 'repeat' ? n - 63 : n + 1)
          if (n < 65) assert.equal(f.events.length, 0)
        }
        assert.deepEqual(f.events.map(e => [e.incidentId, e.recovered]), mode === 'covered' ? [['aligned', true]] : [])
        assert.equal(f.stops.length, 0)
        assert.deepEqual(f.reviews.map(e => e?.incidentId ?? null),
          mode === 'covered' ? ['aligned', null] : ['aligned'])
        if (mode === 'covered') assert.ok((f.events[0]?.verifiedThrough ?? 0) >= 12)
      }, 9.4, true, { incidentId: 'aligned', position: 9.4, presentationEnd: 12,
        cause: 'observation', hlsErrorDetails: 'nativeHlsPresentationGap' })
    }
    for (const mode of ['完整重看', '跳过缺口', '中途定位', '短暂出画', '无帧有进度', '再次缺画']) {
      const retry: NativeIssue = { incidentId: 'before', position: 7.96, cause: 'observation',
        hlsErrorDetails: 'nativeHlsPresentationGap', presentationEnd: 12 }
      test('手动重试 · ' + mode, f => {
        f.media.readyState = 4
        f.emit('play')
        f.emit('seeking')
        f.emit('seeked')
        for (let i = 0; i < 140; i++) {
          tick(40)
          if (mode === '中途定位' && i === 8) { f.emit('seeking'); f.emit('seeked') }
          const pts = (mode === '跳过缺口' ? 12 : 7.96) + i / 25
          f.media.currentTime = pts
          f.emit('timeupdate')
          if (mode === '无帧有进度' || (mode === '短暂出画' && i >= 40) ||
              (mode === '再次缺画' && i > 0 && i < 101)) continue
          f.show(pts)
          if (i < 101) assert.equal(f.events.filter(e => e.recovered).length, 0)
        }
        assert.deepEqual(f.events.filter(e => e.recovered).map(e => e.incidentId),
          mode === '完整重看' ? ['before'] : [])
      }, 7.96, true, retry)
    }
    for (const mode of ['before-seeked', 'before-seeking', 'after-seeked', 'fixed', 'coalesced', 'stale', 'second-seek', 'hidden']) {
      test('重试原生 HLS 时首帧早于 seeked · ' + mode, f => {
        f.media.readyState = 4
        f.emit('play')
        f.media.currentTime = 9.4
        if (mode === 'before-seeking') f.show(9.4, 3)
        f.media.seeking = true
        f.emit('seeking')
        tick(18)
        if (mode !== 'after-seeked' && mode !== 'before-seeking') {
          f.show(mode === 'stale' ? 0 : 9.4, 3, 9.4)
        }
        tick(2)
        f.media.seeking = false
        f.emit('seeked')
        if (mode === 'after-seeked') f.show(9.4, 3)
        if (mode === 'second-seek') { f.emit('seeking'); f.emit('seeked') }
        if (mode === 'hidden') { f.doc.hidden = true; f.doc.dispatchEvent(new Event('visibilitychange')) }
        for (let n = 1; n <= 96; n++) {
          tick(40)
          f.media.currentTime = 9.4 + n / 25
          f.emit('timeupdate')
          if (mode !== 'fixed' && n < 65) continue
          f.show(9.4 + n / 25, mode === 'fixed' || mode === 'coalesced' ? n + 3 : n - 61)
          if (n < 65) assert.equal(f.events.length, 0)
        }
        assert.deepEqual(f.events.map(e => [e.incidentId, e.recovered]), mode === 'fixed' ? [['original', true]] : [])
        assert.equal(f.stops.length, 0)
        assert.deepEqual(f.reviews.map(e => e?.incidentId ?? null),
          mode === 'fixed' ? ['original', null] : ['original'])
      }, 9.4, true, { incidentId: 'original', cause: 'observation', position: 9.4, presentationEnd: 12, hlsErrorDetails: 'nativeHlsPresentationGap' })
    }
    // The browser exposes identical clocks and frame metadata for an
    // intentional hold, a partial TS and a missing segment. No frame-only
    // test can label one of these a damaged object or stop the stream.
    for (const mode of ['authored-hold', 'partial', 'later-stall', 'two-holds', 'next-video']) {
      test('完整长帧与短片均不干预 · ' + mode, f => {
        f.media.readyState = 4
        f.emit('play')
        let count = 0
        let at = 9.04
        const advance = (n: number) => {
          for (let i = 0; i < n; i++) {
            at += 0.04
            tick(40)
            f.media.currentTime = at
            f.emit('timeupdate')
          }
          f.show(at, ++count)
        }
        for (let i = 0; i < 9; i++) advance(1)
        advance(65)
        assert.equal(f.reviews.length, 0)
        advance(1)
        assert.equal(f.reviews[0]?.incidentId, f.events[0]?.incidentId)
        assert.equal(f.events[0]?.cause, 'observation')
        assert.equal(f.stops.length, 0)
        assert.equal(f.frames.size, 1)
        if (mode === 'next-video') f.close()
        for (let i = 0; i < 60; ++i) advance(1)
        if (mode === 'two-holds') advance(80)
        assert.equal(f.events.length, 1)
        assert.equal(f.media.paused, false)
        if (mode === 'later-stall') {
          f.media.readyState = 2
          f.emit('waiting')
          tick(4000)
          assert.equal(f.events[1]?.hlsErrorDetails, 'nativeHlsBufferStalled')
          assert.notEqual(f.events[1]?.incidentId, f.events[0]?.incidentId)
          tick(26000)
          assert.equal(f.stops[0]?.incidentId, f.events[1]?.incidentId)
        } else {
          f.emit('ended')
          assert.equal(f.stops.length, 0)
          assert.equal(f.events[0].recovered, false)
          assert.equal(f.reviews.length, 1)
        }
      })
    }
    for (const mode of ['slow-section', 'seek', 'hidden', 'new-duration', 'rate', 'paused', 'coalesced']) {
      test('间隔后未证实原帧率 · ' + mode, f => {
        f.media.readyState = 4
        f.emit('play')
        for (let i = 0; i <= 10; ++i) { tick(40); f.show(7.6 + i / 25, 100 + i) }
        for (let i = 1; i <= 5; i++) { tick(200); f.media.currentTime = 8 + i / 5; f.emit('timeupdate') }
        f.show(9, 111)
        if (mode === 'hidden') { f.doc.hidden = true; f.doc.dispatchEvent(new Event('visibilitychange')) }
        if (mode === 'seek') { f.emit('seeking'); f.emit('seeked') }
        if (mode === 'new-duration') f.emit('durationchange')
        if (mode === 'rate') f.emit('ratechange')
        if (mode === 'paused') f.emit('pause')
        tick(mode === 'slow-section' ? 1000 : 40)
        f.show(mode === 'slow-section' ? 10 : 9.04, mode === 'coalesced' ? 113 : 112)
        f.emit('ended')
        assert.equal(f.events.length + f.stops.length + f.reviews.length, 0)
      })
    }
    const auth: NativeIssue = { incidentId: 'list-403', cause: 'auth', position: 0, mediaErrorCode: 4,
      probeStatus: 403, hlsErrorDetails: 'nativeHlsMediaError' }
    const scope = { manifest: '/api/content/current', videoId: 'film', projectId: 'local', quality: '720p', version: 3 }
    const saved = { scope, issue: auth }
    assert.equal(matchNativeRetry(saved, auth, { ...scope }), auth)
    assert.equal(matchNativeRetry(undefined, auth, scope), undefined)
    assert.equal(matchNativeRetry(saved, undefined, scope), undefined)
    assert.equal(matchNativeRetry(saved, { ...auth }, scope), undefined)
    for (const changed of [
      { videoId: 'second' }, { projectId: 'other' }, { version: 4 }, { version: undefined },
      { quality: '1080p' }, { quality: 'source' }, { quality: undefined }, { manifest: '/api/content/another' },
    ]) assert.equal(matchNativeRetry(saved, auth, { ...scope, ...changed }), undefined)
    for (const mode of ['continuous', 'failed', 'no-frame', 'one-frame', 'stale', 'clock', 'other', 'hidden', 'paused', 'closed']) {
      test('原生清单手动重试 · ' + mode, f => {
        f.media.readyState = 4
        f.emit('play')
        f.emit('playing')
        assert.equal(f.events.length, 0)
        if (mode === 'failed') { f.close(); return }
        for (let n = 0; n < 65; n++) {
          tick(40)
          if (n === 4) {
            if (mode === 'stale') { f.emit('seeking'); f.emit('seeked') }
            if (mode === 'paused') { f.media.paused = true; f.emit('pause') }
            if (mode === 'closed') f.close()
            if (mode === 'hidden') { f.doc.hidden = true; f.doc.dispatchEvent(new Event('visibilitychange')) }
          }
          const pts = (mode === 'other' ? 14 : 0) + n / 25
          f.media.currentTime = mode === 'clock' ? 0 : pts
          f.emit('timeupdate')
          if (mode === 'no-frame' || (mode === 'one-frame' && n > 0)) continue
          f.show(pts, n + 1, f.media.currentTime)
          if (n < 25) assert.equal(f.events.length, 0)
        }
        f.emit('ended')
        assert.deepEqual(f.events.map(e => [e.incidentId, e.cause, e.probeStatus, e.mediaErrorCode, e.recovered]),
          mode === 'continuous' ? [['list-403', 'auth', 403, 4, true]] : [])
        if (f.events.length) assert(!('manifest' in f.events[0]) && !('scope' in f.events[0]))
      }, 0, true, auth)
    }
    const startup: NativeIssue = { incidentId: 'startup', position: 0, cause: 'unavailable',
      hlsErrorDetails: 'nativeHlsStartupStalled' }
    for (const mode of ['继续出画', '跳到下一片', '只有时钟']) {
      test('起播重试首帧回调迟到 · ' + mode, f => {
        f.media.readyState = 4
        f.emit('play')
        for (const pts of [0, 0.04, 0.08]) { tick(40); f.show(pts) }
        tick(317)
        f.show(0.12, 5, 0.420506)
        assert.equal(f.events.length, 0)
        for (let i = 0; i < 38; i++) {
          tick(40)
          const pts = (mode === '跳到下一片' ? 4.44 : 0.44) + i / 25
          f.media.currentTime = pts
          f.emit('timeupdate')
          if (mode !== '只有时钟') f.show(pts, 7 + i)
          if (i < 25) assert.equal(f.events.length, 0)
        }
        assert.deepEqual(f.events.map(e => e.incidentId), mode === '继续出画' ? ['startup'] : [])
      }, 0, true, startup)
    }
    test('跳过受影响位置不能报恢复', f => {
      f.emit('waiting')
      tick(4000)
      f.emit('seeking')
      f.media.readyState = 4
      f.emit('seeked')
      for (let i = 0; i < 40; i++) { tick(40); f.show(13 + i / 25) }
      assert.deepEqual(f.events.map(e => e.recovered), [false])
    })
    console.log('PASS 原生 HLS 事件回放 ' + count + ' 组')
  } finally {
    now.mock.restore()
    mock.timers.reset()
  }
}
