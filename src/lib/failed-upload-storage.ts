import type { Prisma } from '@prisma/client'
import { measureFailedUpload } from './storage'
import { storageReferences } from './storage-references'

type FailedVideo = { id: string; path: string; declared: string }

// Only an isolated failed original can be reconciled. Retain the declaration
// for shared keys, incomplete evidence and storage failures. Never mutate rows.
export async function measureFailedVideos(db: Prisma.TransactionClient, teamIds: string[] | null) {
  const videos = await db.$queryRaw<FailedVideo[]>`
    SELECT v.id, v."originalStoragePath" AS path, v."originalFileSize"::text AS declared
    FROM "Video" v JOIN "Project" p ON p.id = v."projectId"
    WHERE v.status = 'ERROR' AND v."deletedAt" IS NULL AND v."originalStoragePath" <> ''
      AND (${teamIds}::text[] IS NULL OR p."teamId" = ANY(${teamIds}::text[]))
      AND v."originalStoragePath" NOT LIKE 'system/%'
  `
  if (!videos.length) return []
  const paths = videos.map(video => video.path)
  const counts = new Map<string, number>()
  for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1)
  const refs = await storageReferences(db, paths, [], { originalIds: videos.map(video => video.id) })
  const candidates = videos.filter(({ path }) => counts.get(path) === 1 &&
    !refs.some(ref => ref.directory ? path.startsWith(ref.path + '/') : path === ref.path))
  const measured: (FailedVideo & { bytes: string })[] = []
  for (let offset = 0; offset < candidates.length; offset += 8) {
    await Promise.all(candidates.slice(offset, offset + 8).map(async video => {
      const bytes = await measureFailedUpload(video.path, video.id).catch(() => undefined)
      if (bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0) {
        measured.push({ ...video, bytes: String(bytes) })
      }
    }))
  }
  return measured
}
