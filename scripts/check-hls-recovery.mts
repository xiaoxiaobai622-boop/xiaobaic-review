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
