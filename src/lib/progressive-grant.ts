import type { NextRequest } from 'next/server'
import { digest } from './playback-identity'
import { getClientSessionTimeoutSeconds } from './settings'
import { getRedis } from './redis'
import type { verifyVideoAccessToken } from './video-access'

type Grant = NonNullable<Awaited<ReturnType<typeof verifyVideoAccessToken>>>
const allowed = /^[A-Za-z0-9_-]{1,128}$/
const deny = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'private, no-store',
  'Server-Timing': 'mp4denied;desc="' + status + '"' } })

// A native GET cannot attach custom headers. Only the same-origin controller
// can present a newly minted grant. Its cookie is per attachment and scoped to
// this exact path. It confers no rights without the live video_access record.
export function progressiveGrant(request: NextRequest, root: string, attachment: string) {
  const control = request.method === 'POST'
  const action = control ? request.headers.get('X-Playback-Control') : null
  const name = 'mp4_' + attachment
  const current = request.cookies.get(name)?.value || root
  const token = action === 'rotate' ? request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_-]{1,128})$/)?.[1] : current
  if (!token || !allowed.test(root) || !allowed.test(token)) return null
  if (control) {
    const origin = request.headers.get('origin')
    const site = request.headers.get('sec-fetch-site')
    if (!origin || !/^https?:\/\/[^/?#@]+$/.test(origin) || (site && site !== 'same-origin') ||
        origin.split('://')[1] !== (request.headers.get('host') || request.nextUrl.host) ||
        (action !== 'open' && action !== 'active' && action !== 'rotate') || (action === 'rotate' && (token === current || token === root))) return null
  }
  const id = digest(root + ':' + attachment)
  const binding = 'mp4:scope:' + id
  // This per-attachment marker is not a credential. It prevents a late
  // response under the previous grant from extending the new deadline.
  const generation = digest(token + ':' + attachment).slice(0, 16)
  let receipt = ''

  async function accept(grant: Grant, filePath: string) {
    const redis = getRedis()
    // The mint already checked the current session and the link. Old
    // session ids are still revoked, never revived here. Only server-signed
    // succession can share this actor across those changing session ids.
    const chain = grant.shareId && !grant.isAdmin && !grant.assetId && grant.playbackChain
    const viewer = chain ? ['renewal', chain] : grant.sessionId
    const actor = digest(JSON.stringify([viewer, grant.isAdmin, grant.studioUserId, grant.shareId,
      grant.policyFingerprint, grant.videoId,
      grant.projectId, grant.quality, !!grant.sourceQualityAllowed, [...(grant.permissions ?? [])].sort(), filePath]))
    if (control && (request.headers.get('X-Playback-Video') !== grant.videoId ||
        request.headers.get('X-Playback-Quality') !== grant.quality ||
        (request.headers.has('X-Playback-Project') && request.headers.get('X-Playback-Project') !== grant.projectId))) {
      return deny(409)
    }
    // Only the initial authorized token may create the binding. Neither
    // the attachment ID nor the stored digest can mint a credential.
    if (token === root) await redis.set(binding, actor, 'EX', 14400, 'NX')
    if (await redis.get(binding) !== actor) return deny(409)
    const [ttl, idle] = await Promise.all([redis.pttl('video_access:' + token), getClientSessionTimeoutSeconds()])
    const hard = grant.createdAt + 14400000 - Date.now()
    const remaining = Math.min(ttl, idle * 1000, hard)
    if (!Number.isSafeInteger(remaining) || remaining <= 0 || !Number.isSafeInteger(hard)) return deny(403)
    if (!control) {
      // Native requests don't update the path-scoped cookie, so only the
      // original URL can move its idle deadline without a control exchange.
      if (token === root) receipt = 'mp4lease;desc="' + generation + '-' + remaining + '-' + hard + '"'
      return null
    }
    const headers = new Headers({
      'Cache-Control': 'private, no-store',
      'X-Playback-Video': grant.videoId, 'X-Playback-Project': grant.projectId,
      'X-Playback-Quality': grant.quality, 'X-Playback-Remaining': String(remaining),
      'X-Playback-Absolute': String(hard), 'X-Playback-Generation': generation,
    })
    if (chain && !grant.sessionId.startsWith('none:')) {
      headers.set('X-Playback-Holder', digest(JSON.stringify([chain, grant.sessionId])))
    }
    if (token !== root) {
      const secure = /^https:/.test(request.headers.get('origin')!) ? '; Secure' : ''
      headers.set('Set-Cookie', name + '=' + token + '; Path=' + request.nextUrl.pathname +
        '; HttpOnly; SameSite=Strict; Max-Age=' + Math.ceil(remaining / 1000) + secure)
      // Only the non-credential scope and object lock follow the new grant.
      await redis.expire(binding, 14400)
      await redis.expire('mp4:pin:' + id, 14400)
      await redis.expire('mp4:strong:' + id, 14400)
    }
    return new Response(null, { status: 204, headers })
  }

  return { id, token, control, touch: action === 'active', accept, get receipt() { return receipt } }
}
