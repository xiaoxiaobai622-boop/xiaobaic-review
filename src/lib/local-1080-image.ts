import {
  local1080ImagesUrl,
  readLocal1080Config,
  sanitizeLocal1080Error,
} from './local-1080'
import { logError } from './logging'

export type Local1080ImageProfile = 'announcement' | 'avatar'

const IMAGE_REQUEST_TIMEOUT_MS = 20_000
const MAX_REMOTE_IMAGE_BYTES = 12 * 1024 * 1024

/**
 * Compress one uploaded image on the docs/1080 server instead of the Next
 * process. Returns null when the worker is not configured or the request fails;
 * callers then use their local Sharp fallback.
 */
export async function compressImageOnLocal1080(input: {
  buffer: Buffer
  contentType: string
  profile: Local1080ImageProfile
  env?: NodeJS.ProcessEnv
}): Promise<Buffer | null> {
  const config = readLocal1080Config(input.env ?? process.env)
  if (!config) return null

  const url = `${local1080ImagesUrl(config.workerUrl)}?profile=${encodeURIComponent(input.profile)}`

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.secret}`,
        'Content-Type': input.contentType,
        'Content-Length': String(input.buffer.byteLength),
      },
      body: new Uint8Array(input.buffer),
      cache: 'no-store',
      signal: AbortSignal.timeout(IMAGE_REQUEST_TIMEOUT_MS),
    })

    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(
        `image worker responded HTTP ${response.status}${detail ? `: ${sanitizeLocal1080Error(detail)}` : ''}`,
      )
    }

    const contentType = response.headers.get('content-type') || ''
    if (!contentType.toLowerCase().includes('image/webp')) {
      throw new Error(`image worker returned unexpected content type: ${contentType || 'missing'}`)
    }

    const output = Buffer.from(await response.arrayBuffer())
    if (output.byteLength === 0) throw new Error('image worker returned an empty body')
    if (output.byteLength > MAX_REMOTE_IMAGE_BYTES) throw new Error('image worker output is too large')
    return output
  } catch (error) {
    logError('[IMAGE COMPRESS] local-1080 worker failed; using local fallback:', error)
    return null
  }
}
