import { getCdnObjectUrl } from './s3-storage'

/** Public CDN URL for assets that are safe to serve without a per-request signature. */
export function publicCdnObjectUrl(key: string): string | null {
  if (process.env.MEDIA_CDN_ENABLED !== 'true') return null
  if (!process.env.MEDIA_CDN_BASE_URL?.trim()) return null
  try {
    return getCdnObjectUrl(key)
  } catch {
    return null
  }
}
