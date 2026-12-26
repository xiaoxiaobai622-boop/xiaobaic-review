import { posix } from 'node:path'
import registry from './playback-renditions.json'
import type { PlaybackIndex } from './playback-index'

export type ValidatedRendition = Omit<typeof registry[number], 'blocks'> & { blocks?: PlaybackIndex }

export function tutorialPlayback(media: { videoStoragePath: string; sha256: string; fileSize: number }) {
  const entry = registry.find(e => e.original === media.videoStoragePath &&
    e.sha256 === media.sha256 && e.bytes === media.fileSize)
  if (!entry) return null
  return { path: siblingPlayback(entry.original, entry.playbackSha256), revision: entry.playbackSha256,
    size: entry.playbackBytes, blocks: entry.blocks }
}

export function siblingPlayback(key: string, revision: string) {
  if (!/^[a-f0-9]{64}$/.test(revision) || key.startsWith('/') || key.includes('\\') ||
      key.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Invalid playback key')
  return posix.join(posix.dirname(key), 'playback', revision + '.mp4')
}
