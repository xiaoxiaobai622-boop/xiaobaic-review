import { execFile } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { fileExists, getStoredFileSize, getVideoProbeSource, moveFile } from './storage'
import { resolvePreviewLutPath } from './ffmpeg'
import { logError } from './logging'
import { previewMatches } from './plan-media-probe'
import { derivedPreviewPath } from './video-storage-paths'
import { isOnboardingTutorialPath, within720 } from './plan-preview'
import { onboardingTutorial } from './onboarding-tutorial-manifest'
import { tutorialPlayback } from './playback-rendition'

const exec = promisify(execFile)
type Tier = '720p' | '1080p'
type Preview = {
  id: string
  originalStoragePath: string
  originalFileSize: bigint
  sourceQualityPath: string | null
  preview720Path: string | null
  cleanPreview720Path: string | null
  preview1080Path: string | null
  cleanPreview1080Path: string | null
  preview2160Path: string | null
  cleanPreview2160Path: string | null
  status: string
  hlsPath: string | null
  width: number
  height: number
  approved: boolean
  project: { watermarkEnabled: boolean; applyPreviewLut: boolean }
}

export const previewSelection = {
  id: true, originalStoragePath: true, originalFileSize: true, sourceQualityPath: true,
  preview720Path: true, cleanPreview720Path: true, preview1080Path: true, cleanPreview1080Path: true,
  preview2160Path: true, cleanPreview2160Path: true, status: true, hlsPath: true, width: true,
  height: true, approved: true, project: { select: { watermarkEnabled: true, applyPreviewLut: true } },
} as const

const jobs = new Map<string, Promise<boolean>>()

// Only for a historical aliased preview after access checks. No change to
// the source, the upload row or the worker's normal rendition lifecycle.
async function derive(video: Preview, quality: Tier, target: string) {
  const dir = await mkdtemp(join(tmpdir(), 'review-preview-'))
  try {
    const input = await getVideoProbeSource(video.originalStoragePath)
    const dest = join(dir, 'preview.mp4')
    const short = quality === '720p' ? 720 : 1080
    const long = quality === '720p' ? 1280 : 1920
    let filter = "scale=w='min(iw,if(gte(iw,ih),"+long+","+short+"))':h='min(ih,if(gte(iw,ih),"+short+","+long+"))':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1"
    const lut = video.project.applyPreviewLut && resolvePreviewLutPath()
    if (lut) filter += ',format=yuv420p,lut3d=' + lut.replace(/\\/g, '\\\\').replace(/:/g, '\\:')
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-i', input,
      '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
      '-vf', filter, '-c:v', 'libx264', '-threads', '2', '-preset', 'superfast', '-crf', '22',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-movflags', '+faststart', dest],
    { timeout: 180000, killSignal: 'SIGKILL' })
    const probe = await exec('ffprobe', ['-v','error','-select_streams','v:0','-show_entries',
      'stream=width,height','-of','json',dest], { timeout: 10000 })
    const { width, height } = JSON.parse(probe.stdout).streams[0]
    if (quality === '720p' ? !within720(width, height) :
      Math.min(width, height) !== 1080 || Math.max(width, height) > 1920) return false
    const { size } = await stat(dest)
    await moveFile(dest, target, size, 'video/mp4')
    return await getStoredFileSize(target) === size
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function resolveTutorialPreview(video: Preview, mint: boolean): Promise<string | null> {
  if (!isOnboardingTutorialPath(video.originalStoragePath)) return null
  if (video.status !== 'READY') return null
  if (!video.approved && video.project.watermarkEnabled) return null
  const playback = onboardingTutorial ? tutorialPlayback(onboardingTutorial) : null
  if (playback) {
    if ((await getStoredFileSize(playback.path) ?? 0) > 0) return playback.path
    if (!mint) return playback.path
  }
  if (!mint || await fileExists(video.originalStoragePath)) return video.originalStoragePath
  return null
}

export async function resolvePlanPreview(video: Preview, quality: Tier, mint: boolean): Promise<string | null> {
  if (isOnboardingTutorialPath(video.originalStoragePath)) {
    const hd = quality === '1080p'
    const clean = hd ? video.cleanPreview1080Path : video.cleanPreview720Path
    const marked = hd ? video.preview1080Path : video.preview720Path
    const path = (video.approved && clean) || marked
    if (!path) return null
    const playbackPath = onboardingTutorial ? tutorialPlayback(onboardingTutorial)?.path : null
    const legacyPath = video.originalStoragePath.replace(/\.mp4$/, `-${quality}.mp4`)
    if (path === video.originalStoragePath || path === playbackPath || path === legacyPath) {
      return await resolveTutorialPreview(video, mint)
    }
  }
  const path = await selectPreview(video, quality, mint)
  return path && (!mint || await previewMatches(path, quality)) ? path : null
}

async function ensureDerived(video: Preview, quality: Tier, target: string, mint: boolean): Promise<string | null> {
  if (!mint) return target
  const peer = jobs.get(target)
  if (peer) return (await peer) ? target : null
  if ((await getStoredFileSize(target) ?? 0) > 0) return target
  if (!await fileExists(video.originalStoragePath)) return null
  let pending = jobs.get(target)
  if (!pending) {
    if (jobs.size >= 4) return null
    pending = derive(video, quality, target)
      .catch((err) => {
        logError(`[PREVIEW] Failed to derive ${quality} preview for video ${video.id}`, err)
        return false
      })
      .finally(() => jobs.delete(target))
    jobs.set(target, pending)
  }
  return (await pending) ? target : null
}

async function selectPreview(video: Preview, quality: Tier, mint: boolean): Promise<string | null> {
  const hd = quality === '1080p'
  const clean = hd ? video.cleanPreview1080Path : video.cleanPreview720Path
  const marked = hd ? video.preview1080Path : video.preview720Path
  let path = (video.approved && clean) || marked
  if (!path && !hd && video.status === 'READY' && !video.hlsPath && within720(video.width, video.height)) {
    path = video.originalStoragePath
  }
  if (!path && !hd && video.status === 'READY' && Boolean(video.hlsPath) && Boolean(video.originalStoragePath)) {
    if (!video.approved && video.project.watermarkEnabled) return null
    const target = derivedPreviewPath(video, video.project.applyPreviewLut, '720p')
    return await ensureDerived(video, '720p', target, mint)
  }
  if (!path) return null
  const alias = path === video.originalStoragePath
  if (!video.approved && video.project.watermarkEnabled && (alias || path === clean)) return null
  if (!alias && ([video.sourceQualityPath, video.preview2160Path, video.cleanPreview2160Path,
    ...(hd ? [video.preview720Path, video.cleanPreview720Path] : [video.preview1080Path, video.cleanPreview1080Path])]
    .includes(path))) return null
  if (alias) {
    if (video.status !== 'READY') return null
    const target = derivedPreviewPath(video, video.project.applyPreviewLut, quality)
    return await ensureDerived(video, quality, target, mint)
  }
  return path
}
