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
  const path = media === 'video' ? onboardingTutorial.videoStoragePath : onboardingTutorial.thumbnailStoragePath
  try {
    const size = await getStoredFileSize(path)
    if (!size) return new Response(null, { status: 404 })
    const rangeHeader = request.headers.get('range')
    const range = rangeHeader ? parseDownloadRangeHeader(rangeHeader, size) : null
    if (rangeHeader && !range) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' } })

    const headers = new Headers({
      'Content-Type': media === 'video' ? 'video/mp4' : 'image/jpeg',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(range ? range.end - range.start + 1 : size),
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    })
    if (range) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
    const stream = head ? null : Readable.toWeb(await downloadFile(path, range ?? undefined)) as ReadableStream<Uint8Array>
    return new Response(stream, { status: range ? 206 : 200, headers })
  } catch (error) {
    logError('[HELP TUTORIAL] Unable to serve media', error)
    return new Response(null, { status: 503 })
  }
}

export function GET(request: NextRequest, context: Context) {
  return serve(request, context, false)
}

export function HEAD(request: NextRequest, context: Context) {
  return serve(request, context, true)
}
