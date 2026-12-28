import { mediaCdnEnabled, MediaDeliveryError } from '@/lib/media-cdn'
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
