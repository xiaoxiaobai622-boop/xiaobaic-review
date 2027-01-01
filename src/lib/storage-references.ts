import type { Prisma } from '@prisma/client'
import { isProtectedStorageDeletion } from './storage-keys'
import { listStoredKeys } from './storage'

type References = { path: string; directory: boolean }
type Exclusions = { originalIds?: string[]; videoIds?: string[]; photoIds?: string[]; itemId?: string }

// Include tombstones, pending transfers and detached recycle entries. Resolve
// ownership at execution time, including during retries of older task payloads.
export async function storageReferences(
  db: Prisma.TransactionClient, paths: string[], directories: string[], exclude: Exclusions = {},
) {
  const videoIds = exclude.videoIds ?? []
  const photoIds = exclude.photoIds ?? []
  const itemId = exclude.itemId ?? ''
  return db.$queryRaw<References[]>`
    WITH refs AS (
      SELECT unnest(ARRAY[CASE WHEN NOT (v.id = ANY(${exclude.originalIds ?? []}::text[])) THEN v."originalStoragePath" END, v."preview720Path", v."preview1080Path",
        v."preview2160Path", v."cleanPreview720Path", v."cleanPreview1080Path", v."cleanPreview2160Path",
        v."thumbnailPath", v."sourceQualityPath", v."hlsPath"]) AS path, false AS directory
      FROM "Video" v WHERE NOT (v.id = ANY(${videoIds}::text[]))
      UNION ALL
      SELECT regexp_replace(v."hlsPath", '/[^/]+$', ''), true
      FROM "Video" v WHERE v."hlsPath" LIKE '%/%' AND NOT (v.id = ANY(${videoIds}::text[]))
      UNION ALL
      SELECT "storagePath", false FROM "VideoAsset" WHERE NOT ("videoId" = ANY(${videoIds}::text[]))
      UNION ALL
      SELECT unnest(ARRAY["storagePath", "thumbnailPath"]), false FROM "ProjectUpload"
      UNION ALL
      SELECT unnest(ARRAY["storagePath", "thumbnailPath", "previewPath"]), false
      FROM "Photo" WHERE NOT (id = ANY(${photoIds}::text[]))
      UNION ALL
      SELECT "storagePath", false FROM "PhotoAsset" WHERE NOT ("photoId" = ANY(${photoIds}::text[]))
      UNION ALL
      SELECT jsonb_array_elements_text("paths"), false FROM "RecycleBinItem" WHERE id <> ${itemId}
      UNION ALL
      SELECT obj->>'path', false FROM "RecycleBinItem" r
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.metadata->'storageObjects') = 'array'
        THEN r.metadata->'storageObjects' ELSE '[]'::jsonb END) obj
      WHERE r.id <> ${itemId}
      UNION ALL
      SELECT jsonb_array_elements_text("directories"), true FROM "RecycleBinItem" WHERE id <> ${itemId}
    )
    SELECT DISTINCT path, directory FROM refs
    WHERE path <> '' AND (
      path = ANY(${paths}::text[]) OR EXISTS (
        SELECT 1 FROM unnest(${directories}::text[]) d WHERE starts_with(path, d || '/')
          OR (directory AND (path = d OR starts_with(d, path || '/')))
      ) OR (directory AND EXISTS (
        SELECT 1 FROM unnest(${paths}::text[]) k WHERE starts_with(k, path || '/')
      ))
    )
  `
}

export async function removeUnreferencedStorage(
  db: Prisma.TransactionClient,
  paths: string[],
  directories: string[],
  removeFile: (path: string) => Promise<void>,
  removeDirectory: (path: string) => Promise<void>,
  exclude: Exclusions = {},
) {
  const roots = [...new Set(directories.map(value => value.replace(/\/+$/, '')))]
    .filter(value => !isProtectedStorageDeletion(value))
  const keys = new Set(paths.filter(value => !isProtectedStorageDeletion(value)))
  if (!roots.length && !keys.size) return
  const refs = await storageReferences(db, [...keys], roots, exclude)
  const retained = new Set(refs.filter(ref => !ref.directory).map(ref => ref.path))
  const packages = refs.filter(ref => ref.directory).map(ref => ref.path)
  const protectedKey = (key: string) => retained.has(key) || packages.some(dir => key.startsWith(dir + '/'))
  for (const root of roots) {
    // A shared manifest protects all segments. Never recursively remove a
    // directory containing a surviving file, even when the task predates it.
    if (packages.some(dir => root === dir || root.startsWith(dir + '/'))) continue
    if (refs.some(ref => ref.path.startsWith(root + '/'))) {
      for (const key of await listStoredKeys(root)) {
        if (key.startsWith(root + '/')) keys.add(key)
      }
    } else {
      await removeDirectory(root)
      for (const key of keys) if (key.startsWith(root + '/')) keys.delete(key)
    }
  }
  for (const key of keys) if (!protectedKey(key)) await removeFile(key)
}
