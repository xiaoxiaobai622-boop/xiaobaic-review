import { FILE_LIMITS } from './file-validation'

export type CollectableFile = {
  fileName: string
  fileType: string | null
  transcodeStatus: string
}

export type OverwriteTarget = {
  videoId: string
  name: string
  folderId: string | null
  folderName: string | null
}

export type OverwriteTargetOption = OverwriteTarget & {
  versionLabel: string
  nextVersion: number | null
  coverVideoId: string | null
}

export function overwriteTargetPayload({ videoId, name, folderId, folderName }: OverwriteTarget): OverwriteTarget {
  return { videoId, name, folderId, folderName }
}

type TargetVideo = {
  id: string
  name: string
  folderId?: string | null
  status: string
  version: number
  versionLabel?: string | null
  thumbnailPath?: string | null
  sourceUpload?: { id: string } | null
}

type VersionHistory = { name: string; deletedVersions: number[]; rolledBackVersions: number[] }

export function getOverwriteTargets(
  videos: TargetVideo[],
  folders: Array<{ id: string; name: string }>,
  history?: VersionHistory[],
): OverwriteTargetOption[] {
  const namesByFolder = new Map(folders.map(folder => [folder.id, folder.name]))
  const groups = new Map<string, TargetVideo>()
  const covers = new Map<string, TargetVideo>()
  const allocated = new Map(history?.map(entry => [entry.name, Math.max(0, ...entry.deletedVersions, ...entry.rolledBackVersions)]))
  for (const video of videos) {
    allocated.set(video.name, Math.max(allocated.get(video.name) ?? 0, video.version))
    if (video.status === 'ROLLED_BACK' || (video.status === 'PROCESSING' && video.sourceUpload?.id)) continue
    const cover = covers.get(video.name)
    if (video.thumbnailPath && (!cover || cover.version < video.version)) covers.set(video.name, video)
    const latest = groups.get(video.name)
    if (!latest || latest.version < video.version) groups.set(video.name, video)
  }
  return Array.from(groups.values(), (video) => ({
    videoId: video.id,
    versionLabel: video.versionLabel || `v${video.version}`,
    nextVersion: history ? (allocated.get(video.name) ?? video.version) + 1 : null,
    coverVideoId: covers.get(video.name)?.id ?? null,
    name: video.name,
    folderId: video.folderId ?? null,
    folderName: video.folderId ? namesByFolder.get(video.folderId) ?? null : null,
  })).sort((a, b) =>
    (a.folderName ?? '').localeCompare(b.folderName ?? '', undefined, { numeric: true })
    || a.name.localeCompare(b.name, undefined, { numeric: true })
  )
}

export type OverwriteMatch = {
  uploadId: string
  fileName: string
  target: OverwriteTarget
}

export type OverwriteSkipReason = 'notVideo' | 'processing' | 'noMatch' | 'ambiguous'
export type OverwritePlan = {
  matches: OverwriteMatch[]
  skipped: Array<{ uploadId: string; fileName: string; reason: OverwriteSkipReason }>
}

export function fileNameWithoutExtension(fileName: string): string {
  const lastDot = fileName.lastIndexOf('.')
  return (lastDot > 0 ? fileName.slice(0, lastDot) : fileName).trim()
}

export function isVideoUpload(upload: { fileName: string; fileType: string | null }): boolean {
  const lowerName = upload.fileName.toLowerCase()
  const extension = lowerName.includes('.') ? lowerName.slice(lowerName.lastIndexOf('.')) : ''
  return upload.fileType?.toLowerCase().startsWith('video/') || FILE_LIMITS.ALLOWED_EXTENSIONS.includes(extension)
}

function comparableTitle(title: string) {
  const exact = title.trim().normalize('NFKC')
  const folded = exact.toLowerCase()
  const compact = folded.replace(/[^\p{L}\p{M}\p{N}]/gu, '').replace(/\d+/g, digits => digits.replace(/^0+(?=\d)/, ''))
  const characters = Array.from(compact)
  const pairs = characters.slice(1).map((character, index) => characters[index] + character)
  const numbers: string[] = compact.match(/\d+/g) ?? []
  return { exact, folded, compact, pairs, numbers }
}

/** Order only manually selectable candidates. Ties preserve the caller's existing order. */
export function sortCollectionVideoTargets<T extends { name: string }>(fileName: string, targets: T[]): T[] {
  const source = comparableTitle(fileNameWithoutExtension(fileName))
  const sourcePairs = new Map<string, number>()
  for (const pair of source.pairs) sourcePairs.set(pair, (sourcePairs.get(pair) ?? 0) + 1)

  function score(name: string): number {
    const candidate = comparableTitle(name)
    if (source.exact === candidate.exact) return 5
    if (source.folded === candidate.folded) return 4
    if (!source.compact || !candidate.compact) return 0
    if (source.compact === candidate.compact) return 3

    // Do not treat a substring of a different episode number as a title match.
    const differentNumbers = source.numbers.length > 0 && candidate.numbers.length > 0
      && !candidate.numbers.some(number => source.numbers.includes(number))
    const shorter = Math.min(source.compact.length, candidate.compact.length)
    const longer = Math.max(source.compact.length, candidate.compact.length)
    if (!differentNumbers && shorter >= 2
      && (source.compact.includes(candidate.compact) || candidate.compact.includes(source.compact))) {
      return 1 + shorter / longer
    }

    const totalPairs = source.pairs.length + candidate.pairs.length
    if (!totalPairs) return 0
    const remaining = new Map(sourcePairs)
    let sharedPairs = 0
    for (const pair of candidate.pairs) {
      const count = remaining.get(pair) ?? 0
      if (count) {
        sharedPairs++
        remaining.set(pair, count - 1)
      }
    }
    return (differentNumbers ? 1 : 2) * sharedPairs / totalPairs
  }

  return targets.map(target => ({ target, score: score(target.name) }))
    .sort((a, b) => b.score - a.score)
    .map(({ target }) => target)
}

export function findMatchingVideoTargets(fileName: string, targets: OverwriteTarget[]): OverwriteTarget[] {
  const suggestedName = fileNameWithoutExtension(fileName).toLowerCase()
  return targets.filter(target => target.name.toLowerCase() === suggestedName)
}

export function buildOverwritePlan(
  uploads: Array<{ id: string } & CollectableFile>,
  targets: OverwriteTarget[],
): OverwritePlan {
  const matches: OverwriteMatch[] = []
  const skipped: OverwritePlan['skipped'] = []
  for (const upload of uploads) {
    const file = { uploadId: upload.id, fileName: upload.fileName }
    const candidates = findMatchingVideoTargets(upload.fileName, targets)
    if (!isVideoUpload(upload)) skipped.push({ ...file, reason: 'notVideo' })
    else if (upload.transcodeStatus === 'PROCESSING') skipped.push({ ...file, reason: 'processing' })
    else if (candidates.length === 0) skipped.push({ ...file, reason: 'noMatch' })
    else if (candidates.length > 1) skipped.push({ ...file, reason: 'ambiguous' })
    else matches.push({ ...file, target: overwriteTargetPayload(candidates[0]) })
  }
  return { matches, skipped }
}
