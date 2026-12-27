import { createHash } from 'node:crypto'
import { request } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { onboardingTutorial } from './onboarding-tutorial-manifest'
import { tutorialPlayback } from './playback-rendition'
import { BLOCK_BYTES } from './playback-index'

// Byte positions from the approved MP4's video packet table. The keyframe at
// PTS 122 starts at 33974207; PTS 124 starts at 34495766. Never interpolate
// a VBR timestamp from file size. A replacement must supply its own bounds.
const incident = {
  revision: '73d6352febc210726cb97bca51217dbd3b69807d2ae0d5092ebd22721ebd07bd',
  first: 33974207, next: 34495766,
}

function open(port: number, path: string, signal: AbortSignal, range?: string) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    // No redirect, forwarded credentials, storage client or configurable host.
    const req = request({
      hostname: '127.0.0.1', port, path, agent: false, signal,
      method: range ? 'GET' : 'HEAD',
      headers: { 'Cache-Control': 'no-cache, no-store', 'Accept-Encoding': 'identity',
        ...(range ? { Range: 'bytes=' + range } : {}) },
    }, resolve)
    req.on('error', reject)
    req.end()
  })
}

export async function checkTutorialHealth() {
  let phase = 'manifest'
  let status: number | undefined
  let verifiedBlocks = 0
  const signal = AbortSignal.timeout(90_000)
  const fail = (reason: string) => ({ ok: false as const, phase, reason, status, verifiedBlocks })
  try {
    const copy = onboardingTutorial && tutorialPlayback(onboardingTutorial)
    if (!copy || copy.blocks?.revision !== copy.revision || copy.size !== copy.blocks.size ||
        copy.blocks.blockBytes !== BLOCK_BYTES || !Number.isSafeInteger(copy.size) ||
        copy.size < incident.next || copy.blocks.hashes.length !== Math.ceil(copy.size / BLOCK_BYTES) ||
        !copy.blocks.hashes.every(hash => /^[0-9a-f]{64}$/.test(hash))) return fail('INVALID_MANIFEST')
    if (copy.revision !== incident.revision) return fail('INCIDENT_MAPPING_REQUIRED')
    const port = Number(process.env.PORT || 4321)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return fail('INVALID_PORT')
    const path = '/api/help/tutorial/video?v=' + copy.revision
    const last = copy.blocks.hashes.length - 1
    const ranges = [
      ['start', 0, 0],
      ['122s', Math.floor(incident.first / BLOCK_BYTES), Math.floor((incident.next - 1) / BLOCK_BYTES)],
      ['end', last, last],
      // The existing tutorial HEAD endpoint hashes the complete object from
      // storage, including bytes outside the three independent range samples.
      ['object', 0, last],
    ] as const
    for (const [label, first, final] of ranges) {
      phase = label
      status = undefined
      const start = first * BLOCK_BYTES
      const end = Math.min(copy.size, (final + 1) * BLOCK_BYTES) - 1
      const range = label === 'object' ? undefined : start + '-' + end
      const response = await open(port, path, signal, range)
      try {
        status = response.statusCode
        if (status !== (range ? 206 : 200)) return fail(status === 404 ? 'MISSING_COPY' : 'HTTP_STATUS')
        const h = response.headers
        if (h.etag !== '"' + copy.revision + '"' || h['accept-ranges'] !== 'bytes' ||
            // Next's streaming adapter can omit Content-Length even on HEAD.
            // If supplied it must agree with the registered representation.
            (h['content-length'] !== undefined && h['content-length'] !== String(end - start + 1)) ||
            h['content-type'] !== 'video/mp4' ||
            (h['content-encoding'] && h['content-encoding'] !== 'identity') ||
            h['content-range'] !== (range ? 'bytes ' + range + '/' + copy.size : undefined)) {
          return fail('INVALID_HEADERS')
        }
        if (!range) {
          // A HEAD response has no body. It cannot stand in for any GET proof.
          for await (const chunk of response) if (chunk.length) return fail('INVALID_HEAD')
          if (!response.complete) return fail('INCOMPLETE_HEAD')
          continue
        }
        let offset = start
        let hash = createHash('sha256')
        for await (const chunk of response) {
          if (!Buffer.isBuffer(chunk) || offset + chunk.length > end + 1) return fail('INVALID_BODY')
          for (let cursor = 0; cursor < chunk.length;) {
            const n = Math.floor(offset / BLOCK_BYTES)
            const boundary = Math.min(end + 1, (n + 1) * BLOCK_BYTES)
            const count = Math.min(chunk.length - cursor, boundary - offset)
            hash.update(chunk.subarray(cursor, cursor + count))
            offset += count
            cursor += count
            if (offset === boundary) {
              if (hash.digest('hex') !== copy.blocks.hashes[n]) return fail('WRONG_CONTENT')
              verifiedBlocks++
              hash = createHash('sha256')
            }
          }
        }
        if (!response.complete || offset !== end + 1) return fail('SHORT_READ')
      } finally {
        response.destroy()
      }
    }
    return { ok: true as const, revision: copy.revision.slice(0, 12), bytes: copy.size, verifiedBlocks }
  } catch {
    return fail(signal.aborted ? 'TIMEOUT' : status === 206 ? 'BODY_INTERRUPTED' : 'UNVERIFIED')
  }
}
