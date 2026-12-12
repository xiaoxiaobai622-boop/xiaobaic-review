export const SYSTEM_SHARED_STORAGE_PREFIX = 'system/'

export function isSystemSharedStorageKey(key: string | null | undefined): boolean {
  return typeof key === 'string' && key.startsWith(SYSTEM_SHARED_STORAGE_PREFIX)
}

/** Match the filesystem adapter's canonical path as well as the literal object key. */
export function isProtectedStorageDeletion(key: string): boolean {
  let normalized = key
  try {
    normalized = decodeURIComponent(decodeURIComponent(normalized))
  } catch {
    // A literal '%' can occur in an S3 key.
  }
  normalized = normalized.replaceAll(String.fromCharCode(92), '/').replace(/\.\./g, '').replace(/^(?:\/|\.\/)+/, '')
  return isSystemSharedStorageKey(key) || isSystemSharedStorageKey(normalized) || normalized === 'system' || normalized === '.' || normalized === ''
}

/**
 * Build a storage key that is directly attributable to a team.
 * IDs are supplied by the server after authorization; callers must not use
 * client-provided team or project values for access control.
 */
export function teamProjectStorageKey(
  teamId: string,
  projectId: string,
  ...parts: string[]
): string {
  const clean = (value: string) => value.replace(/^\/+|\/+$/g, '')
  return ['teams', clean(teamId), 'projects', clean(projectId), ...parts.map(clean)]
    .filter(Boolean)
    .join('/')
}
