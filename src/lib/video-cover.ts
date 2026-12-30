import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, Video, VideoAsset } from '@prisma/client'
import sharp from 'sharp'
import { INCLUDE_DELETED, prisma } from './db'
import { LIVE_PROJECT } from './project-recycle-policy'
import { onboardingTutorial } from './onboarding-tutorial-manifest'
import { deleteFile, downloadFile, getStoredFileSize, uploadFile } from './storage'
import { teamProjectStorageKey } from './storage-keys'
import { referencedStoragePaths, stillReferencedPaths } from './video-storage-paths'
import { logError } from './logging'

type Target = Pick<Video, 'id' | 'projectId' | 'thumbnailPath'> & { project: { teamId: string } }
type CoverVideo = Target & Pick<Video, 'originalStoragePath'>
const MAX_INPUT = 32 * 1024 * 1024
const MAX_POSTER = 4 * 1024 * 1024
const digest = (input: string | Buffer) => createHash('sha256').update(input).digest('hex')

export function systemCover(video: Target) {
  return teamProjectStorageKey(video.project.teamId, video.projectId, 'videos', video.id, 'thumbnail.jpg')
}

// This namespace is reserved for server output. Reprocessing already preserves
// custom thumbnails in videos/assets. Uploads under that prefix use asset-*.
function prefix(video: Target) {
  return teamProjectStorageKey(video.project.teamId, video.projectId, 'videos', 'assets', video.id, 'covers') + '/'
}

function binding(asset: VideoAsset) {
  return digest(JSON.stringify([asset.id, asset.videoId, asset.storagePath, asset.fileSize.toString(),
    asset.fileType, asset.uploadCompletedAt, asset.updatedAt, asset.uploadedBy]))
}

function managed(video: Target) {
  const key = video.thumbnailPath
  if (!key?.startsWith(prefix(video))) return null
  const match = /^([a-zA-Z0-9_-]+)\/([a-f0-9]{64})\.([a-f0-9]{64})\.([a-f0-9-]{36})\.jpg$/.exec(key.slice(prefix(video).length))
  return match && { id: match[1], binding: match[2], sha: match[3] }
}

export function isSelectedCover(video: Target, asset: Pick<VideoAsset, 'id' | 'storagePath'>) {
  return video.thumbnailPath === asset.storagePath || managed(video)?.id === asset.id
}

function safeKey(key: string) {
  return !/[\\%\0]/.test(key) && !key.includes('..') && key.split('/').every(s => s && s !== '.')
}

function regular(asset: VideoAsset): boolean {
  // A public comment can be hidden, made private or detached later. A cover
  // must be suitable even on a link with view as its only permission.
  return asset.commentId === null && Boolean(asset.uploadedBy) && asset.uploadedBy !== 'client'
    && asset.uploadedBySessionId === null && asset.uploadCompletedAt !== null && asset.fileSize > BigInt(0)
    && asset.fileSize <= BigInt(MAX_INPUT) && /^image\/(?:jpe?g|png)$/i.test(asset.fileType)
    && safeKey(asset.storagePath) && !asset.storagePath.includes('/covers/')
    && !/\/client-\d+-/i.test(asset.storagePath)
}

// Copies between versions share bytes. A new row must not launder a comment
// attachment, an incomplete upload, or a different project's object.
async function validSource(video: Target, asset: VideoAsset) {
  if (asset.videoId !== video.id || !regular(asset) || !/^[a-zA-Z0-9_-]+$/.test(asset.id)) return false
  const key = asset.storagePath
  if (key.startsWith('teams/') && !key.startsWith(teamProjectStorageKey(video.project.teamId, video.projectId, 'videos', 'assets') + '/')) return false
  if (key.startsWith('system/') || key === systemCover(video)
    || referencedStoragePaths({ ...video, thumbnailPath: null }).includes(key)) return false
  const aliases = await prisma.videoAsset.findMany({
    where: { storagePath: key, id: { not: asset.id } }, include: { video: { select: { projectId: true } } },
  })
  return aliases.every(other => other.video.projectId === video.projectId && regular(other))
}

async function readBytes(key: string, limit: number) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of await downloadFile(key)) {
    size += chunk.length
    if (size > limit) throw new Error('Oversize thumbnail input')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function render(asset: VideoAsset) {
  const bytes = await readBytes(asset.storagePath, Number(asset.fileSize))
  if (bytes.length !== Number(asset.fileSize)) return null
  const image = sharp(bytes, { limitInputPixels: 64_000_000, failOn: 'warning' })
  const meta = await image.metadata()
  const expected = asset.fileType.toLowerCase() === 'image/png' ? 'png' : 'jpeg'
  if (meta.format !== expected || (meta.pages ?? 1) !== 1) return null
  // Orientation is applied before resizing. Do not retain EXIF, profiles,
  // embedded thumbnails or names from the input.
  const preview = image.rotate().resize({ width: 640, height: 360, fit: 'inside', withoutEnlargement: true })
  const jpeg = await preview.clone().jpeg({ quality: 80 }).toBuffer()
  if (!jpeg.equals(bytes)) return jpeg
  const fallback = await preview.jpeg({ quality: 72, progressive: true }).toBuffer()
  return fallback.equals(bytes) ? null : fallback
}

export async function prepareVideoCover(video: Target, asset: VideoAsset) {
  if (!await validSource(video, asset)) return null
  const bytes = await render(asset).catch(() => null)
  if (!bytes) return null
  const key = prefix(video) + asset.id + '/' + [binding(asset), digest(bytes), randomUUID(), 'jpg'].join('.')
  await uploadFile(key, bytes, bytes.length, 'image/jpeg')
  return key
}

// Never remove an original, a historical path, or shared content when a
// selection changes. Each write has its own server-generated object name.
export async function releaseVideoCover(video: Target) {
  const key = video.thumbnailPath
  if (!key || !safeKey(key) || !managed(video)) return
  try {
    const referenced = await stillReferencedPaths(prisma, [key])
    if (!referenced.has(key)) await deleteFile(key)
  } catch (error) {
    logError('Deferred removal of unused video cover', error)
  }
}

// Older independent posters may live outside the current team key layout.
// Never infer a poster from a path in an upload directory or from an alias
// of a photo, attachment, project file or original. Decode, bound and re-encode.
async function standalonePoster(key: string) {
  if (!/^[a-z0-9_-]+\.jpe?g$/i.test(key)) return null
  const occupied = await Promise.all([
    prisma.videoAsset.findFirst({ where: { storagePath: key }, select: { id: true } }),
    prisma.projectUpload.findFirst({ where: { storagePath: key }, select: { id: true } }),
    prisma.photo.findFirst({ where: { storagePath: key, deletedAt: INCLUDE_DELETED }, select: { id: true } }),
    prisma.photoAsset.findFirst({ where: { storagePath: key }, select: { id: true } }),
    prisma.video.findFirst({ where: { originalStoragePath: key, deletedAt: INCLUDE_DELETED }, select: { id: true } }),
  ])
  if (occupied.some(Boolean)) return null
  const image = sharp(await readBytes(key, MAX_POSTER), { limitInputPixels: 1280 * 720 })
  const meta = await image.metadata()
  if (meta.format !== 'jpeg' || !meta.width || !meta.height || meta.width > 1280 || meta.height > 720) return null
  return image.rotate().jpeg({ quality: 80, progressive: true }).toBuffer()
}

// Compare the same source snapshot before publishing a pointer or returning
// a rendered image. Long object reads must not outlive an edit to the binding.
export function currentCoverSelection(video: Target, asset: VideoAsset | null): Prisma.VideoWhereInput {
  return {
    id: video.id, projectId: video.projectId, deletedAt: null, status: { not: 'ROLLED_BACK' },
    thumbnailPath: video.thumbnailPath,
    project: { teamId: video.project.teamId, ...LIVE_PROJECT },
    ...(asset ? { assets: { some: {
      id: asset.id, updatedAt: asset.updatedAt, storagePath: asset.storagePath,
      commentId: null, uploadCompletedAt: asset.uploadCompletedAt,
      uploadedBy: asset.uploadedBy, uploadedBySessionId: null,
    } } } : {}),
  }
}

// Only the worker's own system paths use the normal file-streaming branch.
// A thumbnail token names a video, never a storage key. Re-resolve it even for
// previously issued URLs and Range requests. No cover work on MP4/HLS requests.
export async function readVideoCover(video: CoverVideo): Promise<Buffer | string | null> {
  const key = video.thumbnailPath
  if (!key || !safeKey(key) || referencedStoragePaths({ ...video, thumbnailPath: null }).includes(key)) return null
  const ref = managed(video)
  const system = key === systemCover(video) ||
    (key === onboardingTutorial?.thumbnailStoragePath && video.originalStoragePath === onboardingTutorial.videoStoragePath)
  if (system) {
    // Worker keys are reserved. Only query the indexed video here rather
    // than scanning attachments across all teams on every gallery request.
    const alias = await prisma.videoAsset.findFirst({ where: { videoId: video.id, storagePath: key }, select: { id: true } })
    return alias ? null : key
  }
  const asset = await prisma.videoAsset.findFirst({
    where: { videoId: video.id, ...(ref ? { id: ref.id } : { storagePath: key }) },
  })
  if (!asset) {
    if (ref || key.includes('/')) return null
    return standalonePoster(key).catch(() => null)
  }
  if (!await validSource(video, asset)) return null
  let bytes: Buffer | null
  if (ref) {
    if (binding(asset) !== ref.binding || await getStoredFileSize(asset.storagePath) !== Number(asset.fileSize)) return null
    bytes = await readBytes(key, MAX_POSTER)
    if (digest(bytes) !== ref.sha) return null
  } else {
    // A historical selection points directly at the source. Render a copy
    // in memory without ever writing to the row or source object on a GET.
    bytes = await render(asset)
  }
  if (!bytes) return null
  const selected = await prisma.video.findFirst({ where: currentCoverSelection(video, asset), select: { id: true } })
  return selected ? bytes : null
}
