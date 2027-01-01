import type { Prisma, PrismaClient, Video, VideoAsset } from '@prisma/client'
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { storageReferences } from './storage-references'

/**
 * A stored object can be named by more than one row: a promoted 收录 upload keeps
 * its file as the video's original, and a video in the recycle bin can still be
 * restored. So "may this object go?" is only answerable when the last row that
 * names it is being destroyed, never when one of them is merely deleted. These
 * columns are the single list of places a path can live.
 */
const VIDEO_PATH_COLUMNS = [
  'originalStoragePath',
  'preview2160Path',
  'preview1080Path',
  'preview720Path',
  'hlsPath',
  'sourceQualityPath',
  'cleanPreview2160Path',
  'cleanPreview1080Path',
  'cleanPreview720Path',
  'thumbnailPath',
] as const

type VideoPathColumn = (typeof VIDEO_PATH_COLUMNS)[number]

/** Everything a row points at, co-owners included — reclaim is decided later. */
export function referencedStoragePaths(
  video: Partial<Pick<Video, VideoPathColumn>>,
  assets: Pick<VideoAsset, 'storagePath'>[] = [],
): string[] {
  const columns = VIDEO_PATH_COLUMNS.map((column) => video[column])
    .filter((path): path is string => Boolean(path))
  return [...new Set([...columns, ...assets.map((asset) => asset.storagePath)])]
}

/**
 * The subset of `paths` that at least one other row still names. Tombstoned videos
 * count, because restoring one without its original would hand back a broken entry;
 * `excludingVideoIds` are the rows the caller is destroying right now.
 */
export async function stillReferencedPaths(
  db: PrismaClient | Prisma.TransactionClient,
  paths: string[],
  excludingVideoIds: string[] = [],
): Promise<Set<string>> {
  if (!paths.length) return new Set<string>()
  const refs = await storageReferences(db, paths, [], { videoIds: excludingVideoIds })
  return new Set(paths.filter(path => refs.some(ref => ref.directory ? path.startsWith(ref.path + '/') : path === ref.path)))
}

export function derivedPreviewPath(
  video: Pick<Video, 'id' | 'originalStoragePath' | 'originalFileSize'>, lut: boolean, quality: '720p' | '1080p',
) {
  const path = video.originalStoragePath
  const rev = createHash('sha256').update(JSON.stringify([video.id, path, String(video.originalFileSize), lut, quality])).digest('hex')
  return posix.join(posix.dirname(path), 'playback', 'preview-' + rev + '.mp4')
}

export function derivedPreviewPaths(video: Pick<Video, 'id' | 'originalStoragePath' | 'originalFileSize'>) {
  return [true, false].flatMap(lut => [derivedPreviewPath(video, lut, '720p'), derivedPreviewPath(video, lut, '1080p')])
}

export function parentDirectory(path: string | null | undefined): string | null {
  if (!path?.includes('/')) return null
  return path.split('/').slice(0, -1).join('/')
}
