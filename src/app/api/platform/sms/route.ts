import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'
import { requirePlatformAuth } from '@/lib/auth'
import { logPlatformAudit } from '@/lib/platform-audit'
import { getRedis } from '@/lib/redis'
import { phoneDigest } from '@/lib/phone-auth'
import { assetsKey, background, builtins, disabledKey, library, render } from '@/lib/sms-security/images'
import { eventsKey, metricKey, record, statusKey } from '@/lib/sms-security/events'
import { beijingDay, policyKey, policySchema, readPolicy } from '@/lib/sms-security/policy'
import { usage } from '@/lib/sms-security/quota'
import { source } from '@/lib/sms-security/service'

export const runtime = 'nodejs'
const fail = (status = 400) => NextResponse.json({ error:'无法处理请求，请检查输入后重试' },{status})
const output = (data: object) => NextResponse.json(data,{headers:{'Cache-Control':'private, no-store'}})
const hour = 3600000
const day = 24 * hour

async function dashboard(query: URLSearchParams) {
  const redis = getRedis()
  const now = Date.now()
  const today = beijingDay(now)
  const range = query.get('range') ?? '24'
  const custom = range === 'custom'
  const date = (name: string) => Date.parse(query.get(name) + 'T00:00:00+08:00')
  const start = custom ? date('from') : range === '24' ? Math.floor(now/hour)*hour-23*hour
    : today - (range === '7' ? 6 : 29)*day
  const end = custom ? date('to') + day : now+1
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || start < today-29*day || end > today+day) return fail()
  const [config,counts,status,assets,history] = await Promise.all([
    readPolicy(), usage(), redis.hgetall(statusKey), library(),
    redis.zrevrangebyscore(eventsKey, end-1, start, 'LIMIT',0,20000),
  ])
  const first = Math.floor(Math.min(start,today)/hour)
  const last = Math.floor(now/hour)
  const batch = redis.pipeline()
  for (let i=first;i<=last;i++) batch.hgetall(metricKey(i))
  const rows = await batch.exec()
  if (!rows || rows.some(([error]) => error)) return fail(503)
  const totals: Record<string,number> = {}
  const trend: Record<string,Record<string,number>> = {}
  function add(target: Record<string,number>, values: Record<string,string>) {
    for (const [key,value] of Object.entries(values)) target[key] = (target[key] || 0) + Number(value)
  }
  rows.forEach(([,values],i) => {
    const time = (first+i)*hour
    if (time >= today) add(totals,values as Record<string,string>)
    if (time >= start && time < end) {
      const bucket = range === '24' ? time : beijingDay(time)
      add(trend[bucket] ??= {},values as Record<string,string>)
    }
  })
  const kind = query.get('kind')
  const search = (query.get('search') || '').slice(0,40).toLowerCase()
  const page = Math.max(1,Number(query.get('page')) || 1)
  const events = history.map(row => JSON.parse(row)).filter(event =>
    (!kind || event.kind === kind) && (!search || [event.phone,event.source,event.purpose,event.reason]
      .some(v => v.toLowerCase().includes(search))))
  return output({
    policy:config.policy, revision:phoneDigest(config.raw), counts, totals, trend, assets,
    status:Object.fromEntries(Object.entries(status).map(([key,value]) => [key,JSON.parse(value)])),
    events:events.slice((page-1)*20,page*20), total:events.length,
  })
}

export async function GET(request: NextRequest) {
  try {
    const actor = await requirePlatformAuth(request)
    if (actor instanceof Response) return actor
    const query = request.nextUrl.searchParams
    const id = query.get('id')
    if (id && !(await library()).some(item => item.id === id)) return fail(404)
    if (query.has('preview')) return output((await render(query.get('preview') === 'text' ? 'text' : 'puzzle',id ?? undefined)).view)
    if (id) return new Response(new Uint8Array(await background(id)), {
      headers:{'Content-Type':'image/webp','Cache-Control':'private, no-store'},
    })
    return await dashboard(query)
  } catch { return fail(503) }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await requirePlatformAuth(request)
    if (actor instanceof Response) return actor
    if (!request.headers.get('content-type')?.startsWith('application/json')) return fail()
    const size = Number(request.headers.get('content-length'))
    if (size > 3000000) return fail(413)
    const data = await request.text()
    if (data.length > 3000000) return fail(413)
    const body = JSON.parse(data)
    if (body.confirm !== true) return fail()
    const redis = getRedis()
    const { action, id } = body
    const assets = await library()
    const asset = assets.find(item => item.id === id)
    const audit = async (target: string) => {
      await logPlatformAudit({request,actorId:actor.id,action:'sms.'+action,targetType:'sms',targetId:target})
      await record({purpose:'platform', phone:'',ip:source(request)}, 'audit', action, actor.id)
    }
    if (action === 'policy') {
      const {raw} = await readPolicy()
      if (phoneDigest(raw) !== body.revision) return fail(409)
      const parsed = policySchema.safeParse(body.policy)
      if (!parsed.success) return fail()
      await audit('policy')
      const changed = await redis.eval(`
        if (redis.call('GET',KEYS[1]) or '') ~= ARGV[1] then return 0 end
        redis.call('SET',KEYS[1],ARGV[2])
        return 1
      `,1,policyKey,raw,JSON.stringify(parsed.data))
      if (!changed) return fail(409)
    } else if (action === 'upload') {
      if (typeof body.image !== 'string') return fail()
      const file = sharp(Buffer.from(body.image,'base64'), {limitInputPixels:12000000,failOn:'error'})
      const meta = await file.metadata()
      if (!['jpeg','png','webp'].includes(meta.format || '') || !meta.width || !meta.height || meta.width < meta.height ||
        meta.width < 640 || meta.height < 360 || (meta.pages || 1) > 1) return fail()
      const bytes = await file.rotate().resize(640,360,{fit:'cover'}).flatten({background:'#eee'}).webp({quality:84}).toBuffer()
      const key = randomUUID()
      await audit(key)
      if (!await redis.eval(`
        if redis.call('HLEN',KEYS[1]) >= 60 then return 0 end
        return redis.call('HSET',KEYS[1],ARGV[1],ARGV[2])
      `,1,assetsKey,key,bytes.toString('base64'))) return fail(409)
    } else if (action === 'restore') {
      await audit('builtins')
      await redis.srem(disabledKey,...builtins)
    } else if (asset && ['enable','disable','delete'].includes(action)) {
      if (action === 'delete' && !asset.custom) return fail()
      await audit(id)
      const ok = await redis.eval(`
        local id = ARGV[1]
        if ARGV[2] == 'enable' then return redis.call('SREM',KEYS[2],id) end
        if redis.call('SISMEMBER',KEYS[2],id) == 0 and redis.call('HLEN',KEYS[1])+30-redis.call('SCARD',KEYS[2]) <= 1 then return 0 end
        if ARGV[2] == 'delete' then
          redis.call('SREM',KEYS[2],id)
          return redis.call('HDEL',KEYS[1],id)
        end
        if ARGV[3] == '1' and redis.call('HEXISTS',KEYS[1],id) == 0 then return 0 end
        return redis.call('SADD',KEYS[2],id)
      `,2,assetsKey,disabledKey,id,action,asset.custom ? '1':'0')
      if (!ok) return fail(409)
    } else return fail()
    return output({success:true})
  } catch { return fail(503) }
}
