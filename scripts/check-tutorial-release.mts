// Candidate-image gate. No write mode and no call to the application entrypoint.
// Invoke the actual versioned route in-process so an old live image or an HTTP
// cache cannot vouch for the candidate's manifest, Range reader or block index.
import { Readable } from 'node:stream'
import { NextRequest } from 'next/server'
import { GET } from '../src/app/api/help/tutorial/[media]/route'
import { onboardingTutorial } from '../src/lib/onboarding-tutorial-manifest'
import { tutorialPlayback } from '../src/lib/playback-rendition'
import { admitPlayback } from '../src/lib/playback-identity'
import { verifiedPlayback, playbackSnapshot } from '../src/lib/verified-playback'
import { playbackChecksumScope } from '../src/lib/s3-storage'

let phase = 'configuration'
let reason = 'UNVERIFIED'
function requireVerified(value: unknown, code: string): asserts value {
  if (!value) {
    reason = code
    throw new Error(code)
  }
}

const deadline = setTimeout(() => {
  console.error(JSON.stringify({ blocked: true, phase, reason: 'CHECK_TIMEOUT' }))
  process.exit(2)
}, 180_000)

try {
  requireVerified(process.argv.length === 2, 'NO_ARGUMENTS_ALLOWED')
  const provider = process.env.STORAGE_PROVIDER
  requireVerified(provider === 's3' || (provider === 'local' && process.env.STORAGE_ROOT), 'STORE_REQUIRED')
  const source = onboardingTutorial
  requireVerified(source, 'TUTORIAL_MANIFEST_REQUIRED')
  const copy = tutorialPlayback(source)
  requireVerified(copy && copy.revision === copy.blocks?.revision && copy.size === copy.blocks.size &&
    copy.path !== source.videoStoragePath && copy.revision !== source.sha256, 'INVALID_PLAYBACK_MANIFEST')
  if (provider === 's3') playbackChecksumScope(source.videoStoragePath)

  phase = 'copy'
  const output = await playbackSnapshot(copy.path)
  requireVerified(output, 'MISSING_PLAYBACK_COPY')
  requireVerified(output.size === copy.size, 'WRONG_COPY_SIZE')

  phase = 'original'
  const input = await playbackSnapshot(source.videoStoragePath)
  requireVerified(input, 'MISSING_ORIGINAL')
  requireVerified(await admitPlayback(input, { bytes: source.fileSize, sha256: source.sha256 }), 'WRONG_ORIGINAL')

  phase = 'range'
  const end = copy.size - 1
  const request = new NextRequest('http://127.0.0.1/api/help/tutorial/video?v=' + copy.revision, {
    headers: { Range: 'bytes=0-' + end },
  })
  // The isolated gate container has storage credentials only. Exercise
  // every registered block without a public HTTP bypass or a redirect.
  // When CDN config is supplied also require the real route to select it.
  const response = provider === 's3'
    ? await verifiedPlayback(copy.path, copy, request, false, 'no-store')
    : await GET(request, { params: Promise.resolve({ media: 'video' }) })
  requireVerified(response, 'MISSING_PLAYBACK_COPY')
  if (process.env.MEDIA_CDN_ENABLED === 'true') {
    const redirect = await GET(request, { params: Promise.resolve({ media: 'video' }) })
    requireVerified(redirect.status === 302 && redirect.headers.get('Location')?.startsWith(
      'https://media.vidx.cn/' + copy.path.split('/').map(encodeURIComponent).join('/') + '?auth_key='), 'CDN_DELIVERY')
  }
  requireVerified(response.status === 206 && response.body, 'PLAYBACK_HTTP_' + response.status)
  requireVerified(response.headers.get('Content-Range') === 'bytes 0-' + end + '/' + copy.size &&
    response.headers.get('Content-Length') === String(copy.size) &&
    response.headers.get('Content-Type') === 'video/mp4' &&
    response.headers.get('ETag') === '"' + copy.revision + '"', 'INVALID_RANGE_HEADERS')

  phase = 'copy-readback'
  const stream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
  requireVerified(await admitPlayback({ size: copy.size, open: async () => stream },
    { bytes: copy.size, sha256: copy.revision }), 'WRONG_PLAYBACK_DIGEST')

  phase = 'stability'
  for (const [key, before] of [[source.videoStoragePath, input], [copy.path, output]] as const) {
    const after = await playbackSnapshot(key)
    requireVerified(after && after.size === before.size && after.version === before.version, 'OBJECT_CHANGED')
  }
  console.log(JSON.stringify({ blocked: false, status: 206, bytes: copy.size,
    original: source.sha256, revision: copy.revision, verifiedBlocks: copy.blocks.hashes.length }))
} catch {
  console.error(JSON.stringify({ blocked: true, phase, reason }))
  process.exitCode = 2
} finally {
  clearTimeout(deadline)
}
