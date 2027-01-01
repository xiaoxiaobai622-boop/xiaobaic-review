import type { Prisma } from '@prisma/client'
import { getStoredFileSize } from './storage'
import { isProtectedStorageDeletion } from './storage-keys'

export type RecycleMeasurement = {
  itemId: string
  projectId: string
  teamId: string
  path: string
  bytes: string | null
}

// Older folder and collection deletes retained only the paths, after removing
// the source rows. A read measures each distinct object once, without writing.
export async function measureLegacyRecycleStorage(db: Prisma.TransactionClient, teamIds: string[] | null) {
  const items = await db.$queryRaw<Omit<RecycleMeasurement, 'bytes'>[]>`
    SELECT r.id AS "itemId", r."projectId", p."teamId", obj.path
    FROM "RecycleBinItem" r JOIN "Project" p ON p.id = r."projectId"
    CROSS JOIN LATERAL jsonb_array_elements_text(r.paths) obj(path)
    WHERE r."itemType" IN ('FOLDER', 'PROJECT_UPLOAD')
      AND (${teamIds}::text[] IS NULL OR p."teamId" = ANY(${teamIds}::text[]))
      AND jsonb_typeof(r.metadata->'storageObjects') IS DISTINCT FROM 'array'
      AND obj.path NOT LIKE 'system/%'
    ORDER BY r.id, obj.path
  `
  const sizes = new Map<string, string | null>()
  const paths = [...new Set(items.map(item => item.path))]
  for (let offset = 0; offset < paths.length; offset += 8) {
    await Promise.all(paths.slice(offset, offset + 8).map(async path => {
      const size = isProtectedStorageDeletion(path) ? null : await getStoredFileSize(path).catch(() => null)
      sizes.set(path, size !== null && Number.isSafeInteger(size) && size >= 0 ? String(size) : null)
    }))
  }
  return items.map(item => ({ ...item, bytes: sizes.get(item.path) ?? null }))
}
