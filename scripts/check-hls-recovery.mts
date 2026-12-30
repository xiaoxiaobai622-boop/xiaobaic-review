import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkNativeHls } from './native-hls-cases'

// Decode failures are terminal. Unrelated network errors retain their own policy.
const source = readFileSync(resolve('src/hooks/useHlsSource.ts'), 'utf8')
const native = readFileSync(resolve('src/lib/native-hls-watch.ts'), 'utf8')
const failures: string[] = []

function check(ok: boolean, label: string, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` → ${detail}` : ''}`)
  if (!ok) failures.push(`${label}${detail ? ` — ${detail}` : ''}`)
}

function between(start: string, end: string) {
  const from = source.indexOf(start)
  if (from < 0) return ''
  const to = source.indexOf(end, from + start.length)
  return to < 0 ? source.slice(from) : source.slice(from, to)
}

const mediaErrorHandler = between('const handleMediaElementError = () => {', "listenToVideo('error'")
const hlsFatalHandler = between('hls.on(Events.ERROR', 'hls.attachMedia(media)')
const fragLoadedHandler = between('hls.on(Events.FRAG_LOADED', 'hls.on(Events.ERROR')

check(
  Boolean(mediaErrorHandler) && mediaErrorHandler.includes('restartHls()') && !mediaErrorHandler.includes('activateFallback()'),
  'H1 其他网络错误保留 HLS 路径',
  mediaErrorHandler
    ? mediaErrorHandler.includes('activateFallback()') ? '仍有直接 activateFallback' : '未发现直接降级'
    : '找不到 handleMediaElementError',
)
check(
  mediaErrorHandler.includes('if (nativeWatch) return failNative()') &&
    !source.includes('restartNativeHls') &&
    !/activateFallback|setVideoSource|restartHls|\.load\(/.test(between('const failNative', 'function startHlsJs')),
  'H2 原生 HLS 明确失败后在原位终止，禁止重装和降级',
)
check(
  source.includes('const restartHls = () =>') &&
    source.includes('sourceRestartAttempts >= 2') &&
    source.includes('if (restartTimer !== null) return'),
  'H3 hls.js 重建有 2 次预算，且同一故障只排一次重建（不会把预算瞬间耗光）',
)
check(
  source.includes('watchNativeHls(video,') &&
    source.includes("setVideoSource(currentHlsUrl, 'hls')") &&
    source.includes('const atReset = Number.isFinite(media.currentTime) && media.currentTime > 0') &&
    source.includes(': lastPlaybackPosition') &&
    source.includes('pendingSeekPosition = atReset') &&
    !/setInterval|\.load\(|\.(src|currentTime)\s*=[^=]/.test(native),
  'H4 保留原有定位保护，原生监测无轮询、无写入播放地址或位置',
)
check(
  Boolean(fragLoadedHandler) &&
    fragLoadedHandler.includes('sourceRestartAttempts = 0') &&
    fragLoadedHandler.includes('if (disposed || mediaFailed) return') &&
    !fragLoadedHandler.includes('mediaFailed = false'),
  'H5 终结错误不可被迟到分片清除',
)
const playingBlock = between("listenToVideo('playing'", 'listenToVideo(\'loadedmetadata\'')
check(
  Boolean(playingBlock) &&
    playingBlock.includes('if (mediaFailed || nativeWatch) return') &&
    playingBlock.includes('fallbackNetworkAttempts = 0'),
  'H6 原生 playing 不证明恢复，不重置故障记录，渐进源保持原有预算',
  playingBlock || '找不到 playing 监听',
)
check(
  hlsFatalHandler.includes('restartHls()') &&
    hlsFatalHandler.includes("cause: 'auth'") &&
    hlsFatalHandler.includes('terminalFailureReported') &&
    (hlsFatalHandler.match(/activateFallback\(\)/g) ?? []).length === 0,
  'H7 hls.js 网络恢复独立于媒体错误；401/403 交给播放器重签，不直接降级',
  `activateFallback 次数=${(hlsFatalHandler.match(/activateFallback\(\)/g) ?? []).length}`,
)
check(
  source.includes('if (restartTimer !== null) clearTimeout(restartTimer)') &&
    between('disposed = true', 'video.removeAttribute').includes('nativeWatch?.close()') &&
    native.includes('cancelVideoFrameCallback') && native.includes('clearTimeout(timer)'),
  'H8 卸载时清理加载定时器、原生等待与帧订阅',
)
const initialAttachBlock = between('window.addEventListener(\'online\', handleOnline)', 'return () => {')
check(
  source.includes('const canUseHlsJs = Hls.isSupported()') &&
    source.includes('const canUseNativeHls = Boolean(video.canPlayType(\'application/vnd.apple.mpegurl\'))') &&
    initialAttachBlock.indexOf('if (currentHlsUrl && canUseHlsJs)') >= 0 &&
    initialAttachBlock.indexOf('if (currentHlsUrl && canUseHlsJs)') < initialAttachBlock.indexOf('else if (currentHlsUrl && canUseNativeHls)') &&
    !source.includes('hls.swapAudioCodec()') && !source.includes('hls.recoverMediaError()') &&
    hlsFatalHandler.includes('reportMediaFailure(') && mediaErrorHandler.includes('video.error?.code === 3') &&
    source.includes('triedNativeHlsFallback'),
  'H9 优先使用 Hls.isSupported()（避免桌面 Safari 走脆弱原生 HLS）、解码错误不重挂',
)

if (failures.length > 0) {
  console.error(`\nHLS 恢复契约 ${failures.length} 项不满足：`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exit(1)
}

console.log('\nHLS 恢复契约 9 项全部通过')

checkNativeHls()

import { isPreviewManifest } from '../src/lib/plan-preview'
import { resolvePlanPreview } from '../src/lib/resolve-plan-preview'
import { tutorialPlayback } from '../src/lib/playback-rendition'
import { onboardingTutorial } from '../src/lib/onboarding-tutorial-manifest'

assert.ok(onboardingTutorial)
const original = onboardingTutorial.videoStoragePath
const verified = tutorialPlayback(onboardingTutorial)
assert.ok(verified && verified.path !== original)
assert.equal(tutorialPlayback({ ...onboardingTutorial, fileSize: 1 }), null)
const sample = {
  id: 'sample', originalStoragePath: original, originalFileSize: BigInt(onboardingTutorial.fileSize),
  width: 3840, height: 2160, approved: false, status: 'READY', sourceQualityPath: null, hlsPath: null,
  preview720Path: original, preview1080Path: original, preview2160Path: original,
  cleanPreview720Path: original, cleanPreview1080Path: original, cleanPreview2160Path: original,
  project: { watermarkEnabled: false, applyPreviewLut: true },
}
for (const tier of ['720p', '1080p'] as const) {
  const selected = await resolvePlanPreview(sample, tier, false)
  assert.equal(selected, original.slice(0, -4) + '-' + tier + '.mp4')
  assert.notEqual(selected, verified.path)
  assert.equal(await resolvePlanPreview({ ...sample, project: { ...sample.project, watermarkEnabled: true } }, tier, false), null)
}
assert.equal(await resolvePlanPreview({ ...sample, preview720Path: null }, '720p', false), null)
assert.equal(await resolvePlanPreview({ ...sample, preview720Path: 'hd.mp4', preview1080Path: 'hd.mp4' }, '720p', false), null)
assert.ok(isPreviewManifest('#EXT-X-STREAM-INF:RESOLUTION=1280x720,BANDWIDTH=1000'))
assert.ok(isPreviewManifest('#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=720x1280'))
assert.ok(!isPreviewManifest('#EXT-X-STREAM-INF:BANDWIDTH=1000'))
assert.ok(!isPreviewManifest('#EXT-X-STREAM-INF:RESOLUTION=1920x1080'))
assert.ok(!isPreviewManifest('#EXT-X-I-FRAME-STREAM-INF:RESOLUTION=3840x2160'))
console.log('PASS tutorial previews, source identity, watermark, conflict and HLS dimension guards')

import { parsePlaylist } from '../src/lib/plan-hls'
import { segmentTier } from '../src/lib/plan-media-probe'
import { execFileSync } from 'node:child_process'

const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=1280x720\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2000,RESOLUTION=1920x1080\nhigh.m3u8'
assert.deepEqual(parsePlaylist('root/index.m3u8', master, false)?.children, ['root/low.m3u8'])
assert.deepEqual(parsePlaylist('root/index.m3u8', master, true)?.children, ['root/low.m3u8', 'root/high.m3u8'])
const playlist = (uri: string) => '#EXTM3U\n#EXTINF:2,\n' + uri + '\n#EXT-X-ENDLIST'
assert.equal(parsePlaylist('a.m3u8', playlist('sample.ts'), false)?.parts[0].key, 'sample.ts')
assert.throws(() => parsePlaylist('root/a.m3u8', playlist('%2e%2e/sibling.ts'), false))
assert.throws(() => parsePlaylist('root/a.m3u8', playlist('https://example.invalid/video.ts'), false))
assert.equal(parsePlaylist('a.m3u8', playlist('original.mp4'), false), null)
assert.equal(await segmentTier(Buffer.from('unverified')), null)
for (const [size, expected] of [
  ['1280x720', '720p'], ['720x1280', '720p'], ['1600x900', null],
  ['1920x1080', '1080p'], ['1080x1920', '1080p'], ['3840x2160', null],
] as const) {
  const segment = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi',
    '-i', 'color=size=' + size, '-frames:v', '4', '-c:v', 'libx264', '-threads', '2',
    '-preset', 'ultrafast', '-f', 'mpegts', 'pipe:1'])
  assert.equal(await segmentTier(segment), expected, 'actual HLS bytes for ' + size)
}
console.log('PASS HLS master scope, actual horizontal/vertical frames, rejected unknown, 900 and 4K segments')
