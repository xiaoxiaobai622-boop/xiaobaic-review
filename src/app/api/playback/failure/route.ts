import { NextRequest, NextResponse } from 'next/server'
import { presentedTier, validSize } from '@/lib/presentation-quality'
import { getRedis } from '@/lib/redis'
import { rateLimit } from '@/lib/rate-limit'
import { logMessage } from '@/lib/logging'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PLAYBACK_FAILURE_CAUSES = new Set(['auth', 'network', 'decode', 'unsupported', 'unavailable'])
const PLAYBACK_QUALITIES = new Set(['720p', '1080p', '2160p', 'source', 'hls'])
const COUNTER_TTL_SECONDS = 7 * 24 * 60 * 60

function cleanId(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) : ''
}

function cleanLabel(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,48}$/.test(value) ? value : null
}

function hourBucket(date = new Date()): string {
  return date.toISOString().slice(0, 13).replace(/[-T]/g, '')
}

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, {
    windowMs: 60 * 1000,
    maxRequests: 120,
    message: 'Too many playback failure reports',
  }, 'playback-failure')

  if (limited) return limited

  let body: Record<string, unknown>
  try {
    body = await request.json() as Record<string, unknown>
  } catch {
    return NextResponse.json({ ok: false }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }

  const measured = body.protocol === 'progressive' || body.protocol === 'hls'
  const requestedQuality = typeof body.requestedQuality === 'string' && PLAYBACK_QUALITIES.has(body.requestedQuality)
    ? body.requestedQuality : 'unknown'
  const dimensions = validSize(body.presentedWidth) && validSize(body.presentedHeight)
  const actualQuality = presentedTier(body.presentedWidth, body.presentedHeight)
  const quality = measured ? actualQuality
    : typeof body.quality === 'string' && PLAYBACK_QUALITIES.has(body.quality) ? body.quality : 'unknown'
  const videoId = cleanId(body.videoId)
  const projectId = cleanId(body.projectId)
  const httpStatus = Number.isInteger(body.httpStatus) ? Number(body.httpStatus) : null
  const mediaErrorCode = Number.isInteger(body.mediaErrorCode) ? Number(body.mediaErrorCode) : null
  const hlsErrorType = cleanLabel(body.hlsErrorType)
  const hlsErrorDetails = cleanLabel(body.hlsErrorDetails)
  const sourceQuality = body.sourceQuality === true
  const recovered = body.recovered === true
  const fallback = body.fallback === true
  const mismatch = body.integrityMismatch === true || body.rangeFault === 'integrity'
  if (mismatch && (body.protocol !== 'progressive' || body.stage !== 'mp4-range' ||
      recovered || fallback || body.rangeResultStatus !== 409 ||
      (body.rangeFault === 'integrity' && httpStatus !== 206))) {
    return NextResponse.json({ ok: false }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }
  const incidentId = typeof body.incidentId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(body.incidentId)
    ? body.incidentId : null
  if (body.rangeFault === 'plan' && (!incidentId || body.protocol !== 'progressive' ||
      body.stage !== 'mp4-range' || body.cause !== 'network' || httpStatus !== 503 || fallback ||
      body.mediaErrorCode != null || body.probeStatus != null ||
      (recovered && body.rangeResultStatus !== 206))) {
    return NextResponse.json({ ok: false }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }
  const bufferIssue = body.stage === 'mp4-append' || body.stage === 'mp4-remove'
  if (bufferIssue && (!incidentId || body.protocol !== 'progressive' || recovered || fallback ||
      body.httpStatus != null || body.probeStatus != null || body.rangeFault != null || body.rangeResultStatus != null ||
      (body.mediaErrorCode != null && (mediaErrorCode === null || mediaErrorCode < 1 || mediaErrorCode > 4)) ||
      typeof body.bufferSignal !== 'string' || !['error', 'abort', 'exception'].includes(body.bufferSignal) ||
      body.cause !== (mediaErrorCode === 3 ? 'decode' : mediaErrorCode === 2 ? 'network'
        : mediaErrorCode === 4 ? 'unsupported' : 'unavailable'))) {
    return NextResponse.json({ ok: false }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }
  const bucket = hourBucket()
  // An observed long picture may be intentional VFR. Its two phases have
  // independent counters; do not put either in failure/recovery thresholds.
  const range = body.protocol === 'hls' && hlsErrorDetails === 'nativeHlsPresentationGap' &&
    typeof body.position === 'number' && Number.isFinite(body.position) && body.position >= 0 &&
    typeof body.presentationEnd === 'number' && Number.isFinite(body.presentationEnd) &&
    body.presentationEnd > body.position
  const observation = range && Boolean(incidentId) && body.cause === 'observation' &&
    hlsErrorType === 'nativeMedia' && requestedQuality === 'hls' && !fallback && !sourceQuality &&
    mediaErrorCode === null && httpStatus === null && body.probeStatus == null &&
    (!recovered || (typeof body.verifiedThrough === 'number' && Number.isFinite(body.verifiedThrough) &&
      body.verifiedThrough >= Number(body.presentationEnd)))
  if (body.cause === 'observation' && !observation) {
    return NextResponse.json({ ok: false }, { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }
  const cause = observation ? 'observation'
    : typeof body.cause === 'string' && PLAYBACK_FAILURE_CAUSES.has(body.cause) ? body.cause : 'unknown'
  // A correlated recovery is a second phase, not a second auth incident.
  // Keep the historical one-message convention for untagged clients.
  const recoveryOnly = incidentId && recovered

  const keys = observation
    ? [`playback_observation:hour:${bucket}:${recovered ? 'verified' : 'interval'}`]
    : recoveryOnly ? [`playback_failure:hour:${bucket}:recovered`] : [
    `playback_failure:hour:${bucket}:total`,
    `playback_failure:hour:${bucket}:cause:${cause}`,
    `playback_failure:hour:${bucket}:quality:${quality}`,
    `playback_failure:hour:${bucket}:source_quality:${sourceQuality ? 'true' : 'false'}`,
    recovered ? `playback_failure:hour:${bucket}:recovered` : `playback_failure:hour:${bucket}:failed`,
  ]
  if (fallback) keys.push(`playback_failure:hour:${bucket}:fallback`)
  if (videoId && !recoveryOnly && !observation) {
    keys.push(`playback_failure:video:${videoId}:${bucket}`)
    if (!recovered) keys.push(`playback_failure:video_failed:${videoId}:${bucket}`)
  }

  // Counters are an operational signal, never a gate. A Redis hiccup must not
  // turn into a user-visible response.
  const redis = getRedis()
  try {
    if (incidentId) {
      const marker = ['playback_incident', projectId, videoId, cause, measured ? requestedQuality : quality, incidentId,
        recovered ? 'recovery' : 'first'].join(':')
      // Across processes and hour boundaries, only the first delivery of
      // each phase can increment counters. The two phases may arrive reversed.
      const seen = await redis.multi().incr(marker).expire(marker, COUNTER_TTL_SECONDS).exec()
      if (!seen || seen.some(([err]) => err)) throw Error('Incident counter unavailable')
      if (Number(seen[0]?.[1]) > 1) {
        return NextResponse.json({ ok: true, duplicate: true }, { headers: { 'Cache-Control': 'no-store' } })
      }
    }
    await Promise.all(keys.map(async key => {
      const result = await redis.multi().incr(key).expire(key, COUNTER_TTL_SECONDS).exec()
      if (!result || result.some(([err]) => err)) throw Error('Playback counter unavailable')
    }))
  } catch {
    logMessage('[PLAYBACK_COUNTER_ERROR]', { incidentId, cause, recovered })
    return NextResponse.json({ ok: false }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  }

  logMessage(observation ? '[PLAYBACK_OBSERVATION]' : '[PLAYBACK_FAILURE]', {
    cause,
    probeStatus: Number.isInteger(body.probeStatus) ? Number(body.probeStatus) : null,
    incidentId,
    ...(measured && body.protocol === 'hls' &&
      typeof body.fragmentStart === 'number' && Number.isFinite(body.fragmentStart) &&
      typeof body.fragmentEnd === 'number' && Number.isFinite(body.fragmentEnd) &&
      body.fragmentEnd > body.fragmentStart && { fragmentStart: body.fragmentStart, fragmentEnd: body.fragmentEnd }),
    ...(range && { presentationEnd: body.presentationEnd }),
    ...(observation && recovered && { verifiedThrough: body.verifiedThrough }),
    ...(body.stage === 'mp4-range' && {
      ...(mismatch && { integrityMismatch: true }),
      rangeFault: typeof body.rangeFault === 'string' && ['auth', 'http', 'reset', 'truncated', 'timeout', 'integrity', 'plan'].includes(body.rangeFault)
        ? body.rangeFault : null,
      rangeResultStatus: Number.isInteger(body.rangeResultStatus) && Number(body.rangeResultStatus) >= 200 &&
        Number(body.rangeResultStatus) < 600 ? Number(body.rangeResultStatus) : null,
    }),
    ...(measured && {
      protocol: body.protocol, requestedQuality, actualQuality,
      presentedWidth: dimensions ? body.presentedWidth : null,
      presentedHeight: dimensions ? body.presentedHeight : null,
      selection: typeof body.selection === 'string' && ['default', 'explicit', 'policy', 'comparison', 'quick-preview'].includes(body.selection)
        ? body.selection : null,
    }),
    ...(bufferIssue && { bufferSignal: body.bufferSignal }),
    stage: bufferIssue || body.stage === 'mp4-control' || body.stage === 'mp4-range' ? body.stage : null,
    position: typeof body.position === 'number' && Number.isFinite(body.position) ? body.position : null,
    httpStatus,
    mediaErrorCode,
    errorTarget: body.errorTarget === 'source' || body.errorTarget === 'video' ? body.errorTarget : undefined,
    hlsErrorType,
    hlsErrorDetails,
    quality,
    videoId: videoId || null,
    projectId: projectId || null,
    sourceQuality,
    recovered,
    fallback,
    userAgent: (request.headers.get('user-agent') || '').slice(0, 180),
  })

  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
}
