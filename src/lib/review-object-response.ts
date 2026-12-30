import { NextResponse } from 'next/server'
import { s3DownloadFile, s3GetObjectSize } from './s3-storage'
import { createWebReadableStream } from './storage'
import { STREAM_CHUNK_SIZE_BYTES, parseBoundedRangeHeader, parseDownloadRangeHeader } from './transfer-tuning'
import { contentDispositionAttachment } from './download-names'
import { sanitizeContentType } from './file-validation'

// Call only after validating this request's live grant. Do not disclose a second,
// independently usable origin URL. Each new Range goes through the same gate.
export async function reviewObjectResponse(
  request: Request,
  key: string,
  type: string,
  downloadName?: string,
) {
  const size = await s3GetObjectSize(key)
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Accept-Ranges': 'bytes',
  })
  if (size === null) return NextResponse.json({ error: 'File not found' }, { status: 404, headers })
  const download = downloadName !== undefined
  const range = request.headers.get('range')
  const slice = range
    ? download
      ? parseDownloadRangeHeader(range, size)
      : parseBoundedRangeHeader(range, size, STREAM_CHUNK_SIZE_BYTES)
    : undefined
  if (range && (!slice || size === 0)) {
    headers.set('Content-Range', `bytes */${size}`)
    return new NextResponse(null, { status: 416, headers })
  }
  if (slice) headers.set('Content-Range', `bytes ${slice.start}-${slice.end}/${size}`)
  headers.set('Content-Length', String(slice ? slice.end - slice.start + 1 : size))
  headers.set('Content-Type', sanitizeContentType(type))
  if (download) headers.set('Content-Disposition', contentDispositionAttachment(downloadName))
  if (request.method === 'HEAD' || size === 0) return new NextResponse(null, { status: slice ? 206 : 200, headers })

  const stream = await s3DownloadFile(key, slice || undefined)
  // Stream with backpressure. Cancel an in-flight origin read when the viewer seeks.
  return new NextResponse(createWebReadableStream(stream), { status: slice ? 206 : 200, headers })
}
