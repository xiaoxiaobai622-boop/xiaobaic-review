import { randomUUID } from 'node:crypto'
import { getRedis } from '@/lib/redis'
import { phoneDigest } from '@/lib/phone-auth'
import { readPolicy, type Policy } from './policy'

export type EventContext = { purpose: string; phone: string; ip: string }
export type Kind = 'request' | 'puzzle' | 'text' | 'passed' | 'blocked' | 'submit' | 'accepted' |
  'rejected' | 'unknown' | 'suspended' | 'unconfigured' | 'verified' | 'risk' | 'audit'

const retention = 32 * 86400
export const eventsKey = 'sms:v1:events'
export const metricKey = (hour: number) => 'sms:v1:hour:' + hour
export const statusKey = 'sms:v1:status'

// Exact hourly totals, plus bounded recent details. No destination, credential or provider payload is stored.
export async function record(context: EventContext, kind: Kind, reason = '', actor = '', issuedHour?: number) {
  const redis = getRedis()
  const time = Date.now()
  const hour = Math.floor(time / 3600000)
  const key = metricKey(kind === 'accepted' && issuedHour !== undefined ? issuedHour : hour)
  const event = {
    id: randomUUID(), time, kind, reason, actor, purpose: context.purpose,
    phone: context.phone ? context.phone.slice(0,3) + '****' + context.phone.slice(-4) : '',
    source: context.ip ? phoneDigest(context.ip).slice(0,12) : '',
  }
  const tx = redis.multi().hincrby(key, kind, 1).expire(key, retention)
  if (kind === 'blocked' || kind === 'risk') tx.hincrby(key, kind + ':' + reason, 1)
  // Keep the dashboard on verification time. Attribute a crossing to its original issue hour.
  if (kind === 'verified' && issuedHour !== undefined && issuedHour !== hour) {
    tx.hincrby(key, 'verifiedElsewhere', 1)
      .hincrby(metricKey(issuedHour), 'verifiedFromNextHour', 1)
      .expire(metricKey(issuedHour), retention)
  }
  if (kind !== 'request' && kind !== 'puzzle' && kind !== 'text') {
    tx.zadd(eventsKey, time, JSON.stringify(event))
      .zremrangebyscore(eventsKey, 0, time - retention * 1000)
      .zremrangebyrank(eventsKey, 0, -20001)
  }
  if (['accepted','rejected','unknown','suspended','unconfigured'].includes(kind)) {
    tx.hset(statusKey, 'latest', JSON.stringify(event), kind === 'accepted' ? 'success' : 'failure', JSON.stringify(event))
  }
  const results = await tx.exec()
  if (!results || results.some(row => row[0])) throw new Error('events')
}

export async function warn(context: EventContext, policy: Policy, reason: string, level = 70) {
  const redis = getRedis()
  if (!await redis.set('sms:v1:alert:' + reason, '1', 'EX', 900, 'NX')) return
  await record(context, 'risk', reason)
  if (level >= policy.thresholds[1] && policy.contact) {
    const { sendEmail } = await import('@/lib/email')
    const result = await sendEmail({
      to: policy.contact, subject: '一帧一画短信安全预警',
      html: '<p>请登录平台短信安全中心查看风险记录与当前额度。</p>',
    })
    if (!result.success) await record(context, 'risk', 'email-failed')
  }
}

// Bound per-source cardinality and detect bursts even when no provider call occurs.
export async function monitor(context: EventContext, policy: Policy, phase: 'request' | 'failed' | 'error') {
  const source = phoneDigest(context.ip)
  const key = 'sms:v1:monitor:' + phase + ':' + Math.floor(Date.now()/60000)
  const redis = getRedis()
  const tx = redis.multi().incr(key).expire(key, 120)
    .sadd(key + ':' + source, phoneDigest(context.phone)).expire(key + ':' + source, 120)
    .scard(key + ':' + source)
  const result = await tx.exec()
  if (!result || result.some(row => row[0])) throw new Error('monitor')
  const count = Number(result[0][1])
  const targets = Number(result[4][1])
  if (phase === 'request' && targets >= 8) await warn(context, policy, 'many-targets')
  if (phase === 'request' && count >= 60) await warn(context, policy, 'burst')
  if (phase === 'error' && count >= 3) await warn(context, policy, 'provider-errors')
  if (phase === 'failed' && count >= 10) {
    const requests = Number(await redis.get(key.replace(':failed:', ':request:')))
    if (count >= requests * 0.6) await warn(context, policy, 'failure-rate')
  }
}

// Include traffic rejected before parsing. Only the threshold crossing reads policy or sends an alert.
export async function monitorBypass(context: EventContext) {
  const redis = getRedis()
  const key = 'sms:v1:bypass:'
  const ip = key + phoneDigest(context.ip)
  const crossed = await redis.eval(`
    local function increment(key)
      local n = redis.call('INCR',key)
      if n == 1 then redis.call('EXPIRE',key,60) end
      return n
    end
    local total = increment(KEYS[1])
    local source = increment(KEYS[2])
    if total == 60 or source == 10 then return 1 end
    return 0
  `,2,key+'global',ip)
  if (crossed === 1) {
    const {policy} = await readPolicy()
    await warn(context,policy,'bypass-burst')
  }
}

// Check completed hours after the five-minute code lifetime, even if traffic stops.
export async function checkSmsVerificationGap(now = Date.now()) {
  const hour = Math.floor((now - 300000) / 3600000) - 1
  const redis = getRedis()
  const previous = await redis.hgetall(metricKey(hour))
  if (Number(previous.accepted ?? 0) < 5) return
  const verified = Number(previous.verified ?? 0) - Number(previous.verifiedElsewhere ?? 0)
    + Number(previous.verifiedFromNextHour ?? 0)
  if (verified > 0) return
  if (!await redis.set('sms:v1:gap:'+hour,'1','EX',7200,'NX')) return
  const { policy } = await readPolicy()
  await warn({purpose:'site',phone:'',ip:''},policy,'no-verification')
}
