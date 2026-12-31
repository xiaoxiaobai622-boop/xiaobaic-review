import { randomInt, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUserFromRequest } from '@/lib/auth'
import { DEVICE_ID_HEADER } from '@/lib/device-id'
import { WECHAT_SESSION_COOKIE } from '@/lib/wechat-auth'
import { getRedis } from '@/lib/redis'
import { bindCodeKey, hashPhoneCode, phoneCodeKey, phoneDigest, PHONE_REGEX, PHONE_CODE_TTL_SECONDS, sendPhoneCode } from '@/lib/phone-auth'
import { readPolicy, windows, type Policy } from './policy'
import { render } from './images'
import { record, warn, monitor, monitorBypass, type EventContext } from './events'
import { release, reserveSend } from './quota'

const cookie = 'vidx_sms_session'
const uuid = /^[a-f0-9-]{36}$/
const fail = (error: string, status: number) => NextResponse.json({ error }, { status })
const unavailable = () => fail('unavailable', 503)
const limited = () => fail('limited', 429)
const expired = () => fail('expired', 400)
const invalid = () => fail('invalid', 400)

// One decision writes both the hourly counter and the corresponding risk row.
async function reject(context: EventContext, reason: string, response: NextResponse) {
  await record(context, 'blocked', reason)
  return response
}

// Only trust the value overwritten by Caddy. Production requires an isolated origin.
export function source(request: NextRequest) {
  const value = request.headers.get('x-real-ip')?.trim() || ''
  if (isIP(value) === 4) return value
  if (isIP(value) === 6) {
    const normalized = new URL('http://[' + value + ']').hostname.slice(1,-1)
    const [left, right] = normalized.split('::')
    const a = left ? left.split(':') : []
    const b = right ? right.split(':') : []
    return [...a, ...Array(8-a.length-b.length).fill('0'), ...b].slice(0,4).join(':')
  }
  return process.env.NODE_ENV === 'production' ? '' : 'local'
}

export async function readBody(request: NextRequest) {
  if (!request.headers.get('content-type')?.startsWith('application/json') || !request.body) return null
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const {done, value} = await reader.read()
    if (done) break
    total += value.length
    if (total > 4096) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString())
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null
  } catch {
    return null
  }
}

async function throttle(ip: string, phase: 'issue' | 'submit' | 'verify', device: string) {
  const prefix = 'sms:v1:traffic:' + phase + ':'
  const keys = [prefix+'global', prefix+phoneDigest(ip)]
  if (device) keys.push(prefix+'device:'+phoneDigest(device))
  const limits = phase === 'issue' ? [240,30,12] : [480,60,24]
  return await getRedis().eval(`
    for i,key in ipairs(KEYS) do
      local count = redis.call('INCR',key)
      if count == 1 then redis.call('EXPIRE',key,60) end
      if count > tonumber(ARGV[i]) then return 0 end
    end
    return 1
  `, keys.length, ...keys, ...limits) === 1
}

type Purpose = 'login' | 'bind' | 'send-old' | 'send-new'
type Context = {
  purpose: Purpose; phone: string; device: string; ip: string; account: string; session: string
  grantKey: string; grantValue: string; codeKey: string
}

async function resolveContext(request: NextRequest, body: Record<string, unknown>, purpose: Purpose, ip: string, device: string) {
  const user = await getCurrentUserFromRequest(request)
  if (purpose !== 'login' && !user) return null
  if (purpose === 'bind' && user?.phone) return null
  const phone = purpose === 'send-old' ? user?.phone : body.phone
  if (typeof phone !== 'string' || !PHONE_REGEX.test(phone)) return null
  const account = user?.id || ''
  const session = user?.sessionId || request.cookies.get(WECHAT_SESSION_COOKIE)?.value || ''
  const prefix = 'account-phone:' + account + ':'
  let grantKey = 'sms:v1:none'
  let grantValue = ''
  let codeKey = purpose === 'bind' ? bindCodeKey(phone,account) : phoneCodeKey(phone)
  if (purpose === 'send-old') codeKey = prefix + 'old:' + phoneDigest(phone)
  if (purpose === 'send-new') {
    if (phone === user?.phone || typeof body.token !== 'string' || !/^[a-f0-9]{48}$/.test(body.token)) return null
    grantKey = prefix + 'grant:' + body.token
    grantValue = JSON.stringify({phone: user?.phone})
    if (await getRedis().get(grantKey) !== grantValue) return null
    codeKey = prefix + 'new:' + phoneDigest(body.token + ':' + phone)
  }
  return { purpose, phone, device, ip, account, session, grantKey, grantValue, codeKey }
}

type Ticket = { id: string; expected: string; binding: string; mode: Policy['mode']; revision: string }
async function issue(context: Context, key: string, binding: string, raw: string, policy: Policy, body: Record<string, unknown>) {
  const mode = body.mode ?? policy.mode
  if (mode !== 'puzzle' && mode !== 'text') return reject(context, 'mode', invalid())
  if (mode !== policy.mode && !policy.fallback) return reject(context, 'mode', invalid())
  const id = randomUUID()
  // A refresh invalidates the previous ticket before image generation starts.
  const redis = getRedis()
  await redis.set(key, id, 'EX', policy.ttl)
  const { answer, view } = await render(mode)
  const ticket: Ticket = { id, expected: phoneDigest(id+':'+answer), binding, mode, revision: phoneDigest(raw) }
  const saved = await redis.eval(`
    if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end
    redis.call('SET',KEYS[1],ARGV[2],'KEEPTTL')
    return redis.call('PTTL',KEYS[1])
  `, 1, key, id, JSON.stringify(ticket))
  if (Number(saved) <= 0) return reject(context, 'stale', expired())
  return NextResponse.json({ id, mode, ttl: Number(saved), fallback: policy.fallback, ...view },
    {headers: {'Cache-Control':'private, no-store'}})
}

async function submit(context: Context, key: string, binding: string, raw: string, policy: Policy, body: Record<string, unknown>) {
  const redis = getRedis()
  const ticket = await redis.get(key)
  if (!ticket) return reject(context, 'expired', expired())
  if (!ticket.startsWith('{')) return reject(context, 'stale', expired())
  const challenge = JSON.parse(ticket) as Ticket
  if (challenge.id !== body.id) return reject(context, 'stale', expired())
  if (challenge.binding !== binding) return reject(context, 'context', expired())
  if (challenge.revision !== phoneDigest(raw)) return reject(context, 'changed', expired())
  const { mode, id } = challenge
  await record(context, mode)
  const answer = typeof body.answer === 'string' && body.answer.length <= 8 ? body.answer.trim().toUpperCase() : ''
  const choices = mode === 'puzzle' && /^\d{1,3}$/.test(answer)
    ? Array.from({length: 13}, (_, i) => String(Number(answer) + i - 6))
    : mode === 'text' ? [answer] : []
  const matched = choices.some(value => phoneDigest(id+':'+value) === challenge.expected)
  const { result, keys, counts } = await reserveSend({
    context, raw, policy, ticket, key, id, grantKey: context.grantKey, grantValue: context.grantValue,
    answer: matched ? '1' : '0', expected: '1',
  })
  if (result !== 'ok') {
    if (result === 'incorrect') {
      await monitor(context, policy, 'failed').catch(() => undefined)
      return reject(context, result, fail('incorrect', 400))
    }
    return reject(context, result, ['expired','changed','identity'].includes(result) ? expired() : limited())
  }
  await record(context, 'passed')
  const code = String(randomInt(100000,1000000))
  const issuedHour = Math.floor(Date.now()/3600000)
  const state = JSON.stringify({hash: hashPhoneCode(context.phone,code), attempts:0, id, issuedHour})
  await redis.set(context.codeKey, state, 'EX', PHONE_CODE_TTL_SECONDS)
  await record(context, 'submit')
  const delivery = await sendPhoneCode(context.phone, code, {
    templateCode: process.env.ALIYUN_SMS_LOGIN_TEMPLATE_CODE || process.env.ALIYUN_SMS_TEMPLATE_CODE, min:5,
  }).catch(() => 'unknown' as const)
  if (delivery !== 'accepted' && delivery !== 'unknown') {
    await redis.eval("if redis.call('GET',KEYS[1]) == ARGV[1] then redis.call('DEL',KEYS[1]) end", 1, context.codeKey, state)
    await release(keys, id)
  }
  await record(context, delivery, '', '', issuedHour)
  if (delivery !== 'accepted') await monitor(context, policy, 'error').catch(() => undefined)
  if (delivery === 'accepted' || delivery === 'unknown') {
    for (const [i, window] of windows.entries()) {
      const percent = counts[i] * 100 / policy.site[window]
      for (const level of [...policy.thresholds,100]) {
        if (percent >= level) await warn(context, policy, window+'-'+level,level).catch(() => undefined)
      }
    }
  }
  if (delivery === 'accepted') return NextResponse.json({ success:true })
  return delivery === 'unknown' ? fail('unknown', 502) : unavailable()
}

export async function sms(request: NextRequest, endpoint: 'issue' | 'login' | 'account', input?: Record<string,unknown>) {
  try {
    const ip = source(request)
    const fallback = {ip, purpose: endpoint, phone: ''}
    if (!ip) return await reject(fallback, 'source', unavailable())
    const existing = request.cookies.get(cookie)?.value
    const device = request.headers.get(DEVICE_ID_HEADER)?.slice(0,96) || ''
    if (!await throttle(ip,endpoint === 'issue' ? 'issue' : 'submit',device)) {
      if (endpoint !== 'issue' && (!existing || !uuid.test(existing))) {
        await monitorBypass(fallback).catch(() => undefined)
      }
      return await reject(fallback, 'traffic', limited())
    }
    const body = input ?? await readBody(request)
    if (!body) return await reject(fallback, 'invalid', invalid())
    const purpose = endpoint === 'issue' ? body.purpose : endpoint === 'account' ? body.action : body.intent ?? 'login'
    if (purpose !== 'login' && purpose !== 'bind' && purpose !== 'send-old' && purpose !== 'send-new') {
      return await reject(fallback,'purpose',invalid())
    }
    const target = {ip, purpose, phone: typeof body.phone === 'string' && PHONE_REGEX.test(body.phone) ? body.phone : ''}
    if (endpoint !== 'issue' && (endpoint === 'account') !== purpose.startsWith('send-')) {
      return await reject(target,'purpose',invalid())
    }
    if (purpose !== 'send-old' && !target.phone) return await reject(target,'invalid',invalid())
    const {policy, raw} = await readPolicy()
    const context = await resolveContext(request, body, purpose, ip, device)
    if (!context) return await reject(target,'identity',invalid())
    if (endpoint === 'issue') {
      await record(context,'request')
      await monitor(context,policy,'request')
    }
    if (!policy.enabled) return await reject(context, 'disabled', unavailable())
    const session = existing && uuid.test(existing) ? existing : randomUUID()
    const key = 'sms:v1:challenge:' + phoneDigest(session)
    const binding = phoneDigest(JSON.stringify([purpose,context.phone,context.account,context.session,device,context.grantKey]))
    if (endpoint !== 'issue') {
      if (!existing || !uuid.test(existing) || typeof body.id !== 'string' || !body.id) {
        await monitorBypass(context).catch(() => undefined)
        await monitor(context,policy,'request').catch(() => undefined)
        return await reject(context,'missing',expired())
      }
      return await submit(context,key,binding,raw,policy,body)
    }
    const response = await issue(context,key,binding,raw,policy,body)
    if (response.ok) response.cookies.set(cookie, session, {
      httpOnly:true, sameSite:'strict', secure:process.env.NODE_ENV === 'production', path:'/api', maxAge:1800,
    })
    return response
  } catch {
    return unavailable()
  }
}

export async function verifyTraffic(request: NextRequest) {
  const ip = source(request)
  return !!ip && await throttle(ip, 'verify', request.headers.get(DEVICE_ID_HEADER)?.slice(0,96) || '')
}

