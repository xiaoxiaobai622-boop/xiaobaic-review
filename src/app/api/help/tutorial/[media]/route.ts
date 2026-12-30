import { mediaCdnEnabled, MediaDeliveryError } from '@/lib/media-cdn'
import { progressiveRange } from '@/lib/progressive-range'
import { redirectVideo } from '@/lib/media-redirect'
import { verifiedPlayback } from '@/lib/verified-playback'
import { tutorialPlayback } from '@/lib/playback-rendition'
import { Readable } from 'node:stream'
import type { NextRequest } from 'next/server'
import { onboardingTutorial } from '@/lib/onboarding-tutorial-manifest'
import { downloadFile, getStoredFileSize } from '@/lib/storage'
import { parseDownloadRangeHeader } from '@/lib/transfer-tuning'
import { logError } from '@/lib/logging'

type Context = { params: Promise<{ media: string }> }

async function serve(request: NextRequest, { params }: Context, head: boolean) {
  const { media } = await params
  if (!onboardingTutorial || (media !== 'video' && media !== 'poster')) return new Response(null, { status: 404 })
  const unavailable = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
  try {
    if (media === 'video') {
      const playback = tutorialPlayback(onboardingTutorial)
      if (!playback) return unavailable(503)
      const revision = request.nextUrl?.searchParams.get('v')
      if (revision && revision !== playback.revision) return unavailable(410)
      if (!head && request.headers.has('X-Media-Plan')) {
        // This is strictly the public, registered revision, never an object
        // named by the caller. Ordinary GET, HEAD and release checks retain
        // their existing behaviour. Never redirect a request for metadata.
        if (request.headers.get('X-Media-Plan') !== '1' || !mediaCdnEnabled() ||
            revision !== playback.revision || request.nextUrl.searchParams.get('_edge') !== '1' ||
            !/^[a-f0-9]{32}$/.test(request.nextUrl.searchParams.get('_mp4') || '') ||
            !playback.path.endsWith('/' + playback.revision + '.mp4')) return unavailable(409)
        return await progressiveRange(request, {
          key: playback.path, type: 'video/mp4', source: false, cdn: true, publicTutorial: true,
          resolve: async () => playback,
          authorized: async () => !request.signal.aborted && revision === playback.revision,
          bind: async (identity, immutable) => !!immutable && identity === 'verified:' + playback.revision,
          hasProof: async () => playback.blocks.revision === playback.revision,
          // No project/session or private token on this public route. The
          // transfer supplies Server-Timing for a transient metadata failure.
          record: () => {},
        })
      }
      if (!head && mediaCdnEnabled()) {
        // The stable SSR path carries no bearer URL. Sign only on demand.
        return await redirectVideo(request, playback.path, 3600, playback)
      }
      const response = await verifiedPlayback(playback.path, playback, request, head,
        revision ? 'public, max-age=3600, immutable' : 'no-cache')
      return response ?? unavailable(404)
    }
    const path = onboardingTutorial.thumbnailStoragePath
    if (!path) return unavailable(503)
    const size = await getStoredFileSize(path)
    if (!size) return unavailable(404)
    const rangeHeader = request.headers.get('if-range') ? null : request.headers.get('range')
    const range = rangeHeader ? parseDownloadRangeHeader(rangeHeader, size) : null
    if (rangeHeader && !range) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' } })

    const headers = new Headers({
      'Content-Type': 'image/jpeg',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(range ? range.end - range.start + 1 : size),
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    })
    if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
    const stream = head ? null : Readable.toWeb(await downloadFile(path, range ?? undefined)) as ReadableStream<Uint8Array>
    return new Response(stream, { status: range ? 206 : 200, headers })
  } catch (error) {
    if (error instanceof MediaDeliveryError) return unavailable(error.status)
    logError('[HELP TUTORIAL] Unable to serve media', error)
    return unavailable(503)
  }
}

export function GET(request: NextRequest, context: Context) {
  return serve(request, context, false)
}

export function HEAD(request: NextRequest, context: Context) {
  return serve(request, context, true)
}

// A same-origin capability check avoids starting a full video transfer or
// running the release verifier. An older node returns plain OPTIONS 204.
export async function OPTIONS(request: NextRequest, context: Context) {
  const { media } = await context.params
  const headers = new Headers({ Allow: 'GET, HEAD, OPTIONS', 'Cache-Control': 'no-store' })
  if (media === 'video' && request.nextUrl.searchParams.get('_edge') === '1') {
    const copy = onboardingTutorial && tutorialPlayback(onboardingTutorial)
    if (!copy || request.nextUrl.searchParams.get('v') !== copy.revision) {
      return new Response(null, { status: 410, headers })
    }
    try {
      if (mediaCdnEnabled()) headers.set('X-Media-Plan', '1')
    } catch { return new Response(null, { status: 503, headers }) }
  }
  return new Response(null, { status: 204, headers })
}
