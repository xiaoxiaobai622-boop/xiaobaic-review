import { onboardingTutorial } from './onboarding-tutorial-manifest'

export function tutorialPreview(original: string, quality: '720p' | '1080p') {
  if (!onboardingTutorial || original !== onboardingTutorial.videoStoragePath) return null
  return original.replace(/\.mp4$/, `-${quality}.mp4`)
}

export function within720(width?: number | null, height?: number | null) {
  return !!width && !!height && Math.min(width, height) > 0 &&
    Math.max(width, height) <= 1280 && Math.min(width, height) <= 720
}

// Master metadata is an initial filter only. The media itself is also probed.
export function isPreviewManifest(manifest: string, allowHd = false) {
  return manifest.split(/\r?\n/).every(line => {
    if (!/^#EXT-X-(?:I-FRAME-)?STREAM-INF:/i.test(line.trim())) return true
    const match = /(?:[:,])RESOLUTION=(\d+)x(\d+)(?:,|$)/i.exec(line.trim())
    if (!match) return false
    const width = Number(match[1]), height = Number(match[2])
    return within720(width, height) || (allowHd && Math.min(width, height) === 1080 && Math.max(width, height) <= 1920)
  })
}
