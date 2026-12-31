// Run only against fresh, disposable local PostgreSQL and Redis. Provider is intercepted in-process.
import assert from 'node:assert/strict'
import { randomInt, randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { getRedis, getRedisForQueue, closeRedisConnection } from '@/lib/redis'
import { prisma } from '@/lib/db'
import { getExternalNotificationQueue } from '@/lib/queue'
import { logSecurityEvent } from '@/lib/video-access'
import { issueAdminTokens, issuePlatformTokens } from '@/lib/auth'
import { hashPassword } from '@/lib/encryption'
import { consumePhoneCode, hashPhoneCode, phoneDigest } from '@/lib/phone-auth'
import { beijingDay, defaults, policyKey } from '@/lib/sms-security/policy'
import { usage, quotaKeys, reserveSend } from '@/lib/sms-security/quota'
import { checkSmsVerificationGap, metricKey, record } from '@/lib/sms-security/events'
import { POST as issue } from '@/app/api/auth/sms/challenge/route'
import { POST as send } from '@/app/api/auth/sms/send-code/route'
import { POST as verify } from '@/app/api/auth/sms/verify-code/route'
import { POST as account } from '@/app/api/account/phone/route'
import { POST as login } from '@/app/api/auth/login/route'
import { GET as dashboard, POST as change } from '@/app/api/platform/sms/route'
import { readFile } from 'node:fs/promises'

const redis = getRedis()
const host = new URL(process.env.DATABASE_URL!).hostname
assert.equal(host,'127.0.0.1')
assert.equal(process.env.REDIS_HOST,'127.0.0.1')
assert.equal(process.env.SMS_PROVIDER,'webhook')
assert.equal(await redis.dbsize(),0)
assert.equal(await prisma.user.count(),0)

let calls = 0
let mode = 'ok'
let code = ''
globalThis.fetch = async (url,init) => {
  assert.equal(url,process.env.SMS_WEBHOOK_URL)
  calls++
  code = JSON.parse(String(init?.body)).code
  if (mode === 'timeout') throw new Error('timeout')
  return new Response(null,{status:200})
}

const phone = (index:number) => '199' + String(index).padStart(8,'0')
const request = (body:object, cookie='', bearer='', ip='192.0.2.1', device='device1') =>
  new NextRequest('http://localhost:3000/api/test', {
    method:'POST',body:JSON.stringify(body),headers:{
      'Content-Type':'application/json','x-real-ip':ip,'x-forwarded-for':randomUUID(),
      'cf-ray':'test','cf-connecting-ip':randomUUID(), 'X-ViTransfer-Device-ID':device,
      cookie, ...(bearer?{authorization:'Bearer '+bearer}:{}),
    },
  })
const get = (bearer:string, query='') => new NextRequest('http://localhost:3000/api/platform/sms'+query,{
  headers:{authorization:'Bearer '+bearer},
})
async function question(body:Record<string,unknown>, cookie='', auth='', ip='192.0.2.1',device='device1') {
  const response = await issue(request(body,cookie,auth,ip,device))
  assert.equal(response.status,200)
  const view = await response.json()
  assert(!('answer' in view) && !('expected' in view))
  assert(view.image.startsWith('data:image/webp;base64,'))
  const session = response.cookies.get('vidx_sms_session')!.value
  const key = 'sms:v1:challenge:'+phoneDigest(session)
  const ticket = JSON.parse((await redis.get(key))!)
  const guesses = view.mode === 'puzzle' ? Array.from({length:528},(_,i)=>String(i)) : []
  // Text tests use a server-side fixture in the disposable store.
  const answer = view.mode === 'text' ? 'ACD37' : guesses.find(x=>phoneDigest(view.id+':'+x)===ticket.expected)
  assert(answer)
  if (view.mode === 'text') {
    ticket.expected = phoneDigest(view.id+':'+answer)
    await redis.set(key,JSON.stringify(ticket),'KEEPTTL')
  }
  const target = { ...body, id:view.id, answer, intent:body.purpose, action:body.purpose }
  return { key, target, cookie:'vidx_sms_session='+session,
    submit: (patch={}, token=auth, sid='vidx_sms_session='+session) =>
      (String(body.purpose).startsWith('send-') ? account : send)(request({...target,...patch},sid,token,ip,device)),
  }
}

async function run() {
  assert.equal(beijingDay(Date.parse('2026-12-31T15:59:59Z')),Date.parse('2026-12-30T16:00:00Z'))
  assert.equal(beijingDay(Date.parse('2026-12-31T16:00:00Z')),Date.parse('2026-12-31T16:00:00Z'))
  const scope = {phone:phone(990),ip:'192.0.2.100',account:'test',device:'test'}
  const scopes = ['phone','ip','device','account','site']
  const keys = quotaKeys(scope)
  const raw = JSON.stringify(defaults)
  await redis.set(policyKey,raw)
  const now = Date.now()
  for (const [i, name] of scopes.entries()) {
    const limits = defaults[name as keyof typeof defaults] as typeof defaults.site
    for (const [j,window] of ['minute','hour','day'].entries()) {
      if (i===3 && j===0) continue
      const count = limits[window as keyof typeof limits]
      const key = keys[i]
      const ticket = randomUUID()
      const time = j===0 ? now : j===1 ? now-90000 : now-3700000
      if (j===2 && time < beijingDay(now)) continue
      await redis.set('sms:test:ticket',ticket)
      for (let k=0;k<count;k++) await redis.zadd(key,time,randomUUID())
      const blocked = await reserveSend({context:scope,policy:defaults,raw,key:'sms:test:ticket',ticket,
        answer:'1',expected:'1',grantKey:'none',grantValue:'',id:randomUUID()})
      assert.equal(blocked.result,name+':'+(j+1))
      await redis.del(key)
    }
  }
  await redis.del(policyKey)
  const hour = Math.floor(now/3600000)-1
  const checkAt = (hour+1)*3600000 + 300000
  const metrics = metricKey(hour)
  const riskCount = async () => (await redis.zrange('sms:v1:events',0,-1)).filter(row=>row.includes('no-verification')).length
  await checkSmsVerificationGap(checkAt)
  assert.equal(await riskCount(),0)
  await redis.hset(metrics,'blocked',50)
  await checkSmsVerificationGap(checkAt)
  assert.equal(await riskCount(),0)
  for (let count=1; count<=4; count++) {
    await redis.hset(metrics,'accepted',count)
    await checkSmsVerificationGap(checkAt)
    assert.equal(await riskCount(),0)
  }
  await redis.hset(metrics,'accepted',5,'verified',1)
  await checkSmsVerificationGap(checkAt)
  assert.equal(await riskCount(),0)
  await redis.hdel(metrics,'verified')
  await checkSmsVerificationGap(checkAt-1)
  assert.equal(await riskCount(),0)
  const fixtureCode = String(randomInt(100000,1000000))
  await redis.set('sms:test:crossing',JSON.stringify({
    hash:hashPhoneCode(scope.phone,fixtureCode),attempts:0,issuedHour:hour,
  }),'EX',300)
  const crossing = await consumePhoneCode('sms:test:crossing',scope.phone,fixtureCode)
  assert.equal(crossing.status,'ok')
  assert.equal(crossing.issuedHour,hour)
  await record({purpose:'login',phone:scope.phone,ip:scope.ip},'verified','','',crossing.issuedHour)
  await checkSmsVerificationGap(checkAt)
  assert.equal(await riskCount(),0)
  // The same verification must not suppress the next hour's unrelated burst.
  await redis.hset(metricKey(hour+1),'accepted',5)
  await Promise.all([checkSmsVerificationGap(checkAt+3600000),checkSmsVerificationGap(checkAt+3600000)])
  await checkSmsVerificationGap(checkAt+3600000)
  assert.equal(await riskCount(),1)
  await redis.del('sms:v1:alert:no-verification')
  await redis.hset(metricKey(hour+2),'accepted',6)
  await checkSmsVerificationGap(checkAt+7200000)
  assert.equal(await riskCount(),2)
  await redis.del(metricKey(hour+2))
  assert.equal(calls,0)
  await redis.del(metrics,metricKey(hour+1))
  console.log('PASS SMS-QA-01 empty / blocked / accepted 1–4 / verified / grace / cross-hour / 5 and 6 unverified / dedup')
  console.log('PASS quota windows / scheduled low verification alert')
  const target = {purpose:'login',phone:phone(1)}
  const blocked = async (operation:()=>Promise<Response>,reason:string,status=400) => {
    const hour = metricKey(Math.floor(Date.now()/3600000))
    const before = Number(await redis.hget(hour,'blocked'))
    const response = await operation()
    assert.equal(response.status,status)
    assert.equal(Number(await redis.hget(hour,'blocked')),before+1,reason)
    const rows = (await redis.zrange('sms:v1:events',0,-1)).map(row=>JSON.parse(row))
      .filter(row=>row.kind==='blocked')
    assert.equal(rows.length,before+1)
    assert.equal(rows.at(-1).reason,reason)
    assert(!JSON.stringify(rows).includes(target.phone))
  }
  await blocked(()=>send(request(target)),'missing')
  await blocked(()=>account(request({action:'send-old'})),'identity')
  await blocked(()=>send(request({phone:'invalid'})),'invalid')
  await blocked(()=>send(request({...target,intent:'send-new'})),'purpose')
  await blocked(()=>issue(request({...target,mode:'unsupported'})),'mode')
  const a = await question(target)
  await blocked(()=>a.submit({phone:phone(2)}),'context')
  await blocked(()=>a.submit({},'',''),'missing')
  await blocked(()=>a.submit({intent:'bind'}),'identity')
  const b = await question({...target,mode:'text'},a.cookie)
  await blocked(()=>a.submit(),'stale')
  await blocked(()=>b.submit({answer:'wrong'}),'incorrect')
  await blocked(()=>b.submit(),'expired')
  const c = await question(target,b.cookie)
  await redis.pexpire(c.key,1)
  await new Promise(resolve=>setTimeout(resolve,10))
  await blocked(()=>c.submit(),'expired')
  const prior = await question(target,c.cookie)
  await redis.set(policyKey,JSON.stringify({...defaults,ttl:90}))
  await blocked(()=>prior.submit(),'changed')
  await redis.del(policyKey)
  const refresh = await question(target,prior.cookie)
  await question(target,refresh.cookie)
  await blocked(()=>refresh.submit(),'stale')
  for (let i=0; i<12; i++) {
    await blocked(()=>send(request({phone:phone(400+i)},'','','192.0.2.40','legacy')),'missing')
  }
  const alarms = await redis.zrange('sms:v1:events',0,-1)
  assert.equal(alarms.filter(row=>row.includes('bypass-burst')).length,1)
  assert.equal(alarms.filter(row=>row.includes('many-targets')).length,1)
  assert.equal(calls,0)
  console.log('PASS SMS-QA-03 each rejection counted once / redacted rows / legacy burst / many targets / dedup / zero calls')
  assert.equal(calls,0)
  console.log('PASS missing / scope / cookie / switch / incorrect / expired / Beijing day')

  const d = await question(target,'','','192.0.2.1','parallel-device')
  const parallel = await Promise.all(Array.from({length:20},()=>d.submit()))
  assert.equal(parallel.filter(r=>r.ok).length,1)
  assert.equal(calls,1)
  assert.deepEqual(await usage(),[1,1,1])
  const attempts = await Promise.all(Array.from({length:8},()=>verify(request({phone:target.phone,code}))))
  assert.equal(attempts.filter(r=>r.ok).length,1)
  const result = await attempts.find(r=>r.ok)!.json()
  assert(result.isNewUser && result.tokens.accessToken)
  assert.equal(await prisma.user.count(),1)
  const e = await question(target)
  await blocked(()=>e.submit(),'duplicate',429)
  console.log('PASS 20 concurrent sends / 8 concurrent verifies / signup / duplicate cooldown')

  const password = randomUUID()
  const user = await prisma.user.create({data:{email:randomUUID()+'@example.invalid',password:await hashPassword(password),
    name:'Test',passwordSetAt:new Date(),isPlatformAdmin:true}})
  const auth = (await issueAdminTokens(user)).accessToken
  const platform = (await issuePlatformTokens(user)).accessToken
  assert.equal((await dashboard(get(auth))).status,401)
  assert.equal((await dashboard(get(''))).status,401)
  assert.equal((await login(request({email:user.email,password}))).status,200)
  const auditPhone = phone(881)
  const auditUser = await prisma.user.create({data:{
    email:randomUUID()+'@example.invalid',name:'Audit',phone:auditPhone,password:await hashPassword(password),passwordSetAt:new Date(),
  }})
  assert.equal((await login(request({email:auditPhone,password}))).status,200)
  const badPassword = randomUUID()
  const queue = getExternalNotificationQueue()
  try {
    for (let i=0;i<5;i++) assert.equal((await login(request({email:auditPhone,password:badPassword}))).status,401)
    assert.equal((await login(request({email:auditPhone,password:badPassword}))).status,429)
    const rows = await prisma.securityEvent.findMany({where:{type:{in:['ADMIN_LOGIN_RATE_LIMIT_HIT','ADMIN_PASSWORD_LOGIN_FAILED']}}})
    const recent = (await redis.lrange('security:events:recent',0,-1)).map(row=>JSON.parse(row))
    assert.equal(rows.length,6)
    assert.equal(new Set(rows.map(row=>(row.details as Record<string,string>).loginRef)).size,1)
    for(const row of rows) {
      assert.equal((row.details as Record<string,string>).email,'199****0881')
      assert(recent.some(item=>item.type===row.type && JSON.stringify(item.details)===JSON.stringify(row.details)))
    }
    const masked = await prisma.securityEvent.findFirstOrThrow({where:{type:'ADMIN_PASSWORD_LOGIN_SUCCESS',userId:auditUser.id}})
    assert.equal((masked.details as Record<string,string>).userId,auditUser.id)
    const jobs = await queue.getJobs(['waiting','delayed'])
    assert.equal(jobs.length,1)
    const notification = JSON.stringify(jobs[0].data)
    assert(notification.includes('199****0881'))
    assert(!notification.includes(auditPhone) && !notification.includes(badPassword))
    const secret = randomUUID()
    await logSecurityEvent({type:'TEST_REDACTION',severity:'INFO',details:{email:auditPhone,nested:{password:secret,code:secret,token:secret}}})
    const filtered = await prisma.securityEvent.findFirstOrThrow({where:{type:'TEST_REDACTION'}})
    const last = JSON.parse((await redis.lindex('security:events:recent',0))!)
    assert.deepEqual(filtered.details,last.details)
    for (const value of [auditPhone,badPassword,secret,password]) {
      assert(!JSON.stringify(rows).includes(value) && !JSON.stringify(recent).includes(value))
      assert(!JSON.stringify(last).includes(value))
    }
    console.log('PASS SMS-QA-05 password login / failed and locked DB+Redis / masked notification / nested secret redaction')
  } finally {
    await queue.close()
    getRedisForQueue().disconnect()
  }
  const bind = await question({purpose:'bind',phone:phone(2),mode:'text'},'',auth,'192.0.2.1','bind-device')
  assert.equal((await bind.submit({},result.tokens.accessToken)).status,400)
  assert.equal((await bind.submit({answer:'acd37'})).status,200)
  assert.equal((await verify(request({intent:'bind',phone:phone(2),code},'',auth))).status,200)
  const existing = await prisma.user.create({data:{email:randomUUID()+'@example.invalid',password:await hashPassword(password),name:'Change',phone:phone(9)}})
  const changeAuth = (await issueAdminTokens(existing)).accessToken
  const current = await question({purpose:'send-old'},'',changeAuth,'192.0.2.2','device2')
  assert.equal((await current.submit()).status,200)
  const grant = await (await account(request({action:'verify',method:'sms',code},'',changeAuth))).json()
  assert(grant.token)
  const newPhone = await question({purpose:'send-new',phone:phone(3),token:grant.token},'',changeAuth,'192.0.2.2','device-new')
  assert.equal((await newPhone.submit({token:randomUUID()})).status,400)
  assert.equal((await newPhone.submit()).status,200)
  assert.equal((await account(request({action:'confirm',phone:phone(3),token:grant.token,code},'',changeAuth))).status,200)
  assert.equal((await prisma.user.findUniqueOrThrow({where:{id:existing.id}})).phone,phone(3))
  console.log('PASS platform permission / password / bind / old number / grant / change')

  const summary = await (await dashboard(get(platform))).json()
  assert.equal(summary.totals.accepted,4)
  assert.equal(summary.totals.verified,4)
  assert.equal(summary.assets.length,30)
  const blocks = await (await dashboard(get(platform,'?kind=blocked'))).json()
  assert.equal(blocks.total,summary.totals.blocked)
  const reasons = Object.entries(summary.totals).filter(([key])=>key.startsWith('blocked:'))
  assert.equal(reasons.reduce((sum,[,value])=>sum+Number(value),0),blocks.total)
  assert.equal(summary.totals['risk:bypass-burst'],1)
  assert.equal(Object.values(blocks.trend).reduce<number>((sum,row)=>sum+Number((row as Record<string,number>).blocked ?? 0),0),blocks.total)
  assert(blocks.events.every((row:{kind:string;phone:string})=>row.kind==='blocked' && !row.phone.includes(target.phone)))
  const changePolicy = (policy:typeof defaults,revision:string) => change(request({action:'policy',policy,revision,confirm:true},'',platform))
  assert.equal((await changePolicy({...defaults,ttl:0},summary.revision)).status,400)
  assert.equal((await changePolicy({...defaults,enabled:false},summary.revision)).status,200)
  await blocked(()=>issue(request(target)),'disabled',503)
  assert.equal((await changePolicy(defaults,summary.revision)).status,409)
  const update = (body:object)=>change(request({...body,confirm:true},'',platform))
  const image = (await readFile('public/sms-landscapes/0.webp')).toString('base64')
  assert.equal((await update({action:'upload',image})).status,200)
  const assets = (await (await dashboard(get(platform))).json()).assets
  const id = assets.find((x:{custom:boolean})=>x.custom).id
  assert.equal((await update({action:'disable',id})).status,200)
  assert.equal((await dashboard(get(platform,'?preview=puzzle&id='+id))).status,200)
  assert.equal((await update({action:'delete',id})).status,200)
  assert.equal((await update({action:'delete',id:'0'})).status,400)
  assert.equal((await update({action:'restore'})).status,200)
  assert.equal(calls,4)
  console.log('PASS dashboard / policy validation / switch / CAS / asset management / preview')

  await redis.set(policyKey,JSON.stringify(defaults))
  const sameIp = await question({purpose:'login',phone:phone(4)},'','','192.0.2.1','device3')
  assert.equal((await sameIp.submit()).status,200)
  const overIp = await question({purpose:'login',phone:phone(5)},'','','192.0.2.1','device4')
  assert.equal((await overIp.submit()).status,429)
  const overDevice = await question({purpose:'login',phone:phone(6)},'','','192.0.2.3','device3')
  assert.equal((await overDevice.submit()).status,429)
  mode='timeout'
  const unknown = await question({purpose:'login',phone:phone(7)},'','','192.0.2.4','device5')
  assert.equal((await unknown.submit()).status,502)
  assert.equal((await unknown.submit()).status,400)
  assert.deepEqual(await usage(),[6,6,6])
  mode='ok'
  const pending = await Promise.all(Array.from({length:12},(_,i)=>question({purpose:'login',phone:phone(10+i)},'','','192.0.2.'+(10+i),'d'+i)))
  const outcomes = await Promise.all(pending.map(x=>x.submit()))
  assert.equal(outcomes.filter(r=>r.ok).length,4)
  assert.equal(calls,10)
  assert.deepEqual(await usage(),[10,10,10])
  const events = await redis.zrange('sms:v1:events',0,-1)
  assert(events.some(v=>v.includes('minute-100')))
  assert(!events.some(v=>v.includes(target.phone) || v.includes(grant.token)))
  console.log('PASS IP / device / timeout / global quota race / alerts / redaction')
  process.env.SMS_PROVIDER='aliyun'
  for (const name of ['ALIYUN_SMS_ACCESS_KEY_ID','ALIYUN_SMS_ACCESS_KEY_SECRET','ALIYUN_SMS_SIGN_NAME','ALIYUN_SMS_TEMPLATE_CODE']) process.env[name]=randomUUID()
  process.env.ALIYUN_SMS_ENDPOINT='https://dysmsapi.aliyuncs.com'
  globalThis.fetch=async (url,init)=>{
    assert.equal(url,process.env.ALIYUN_SMS_ENDPOINT)
    const params = new URLSearchParams(String(init?.body))
    assert(params.has('Signature') && params.has('TemplateParam') && params.has('PhoneNumbers'))
    calls++
    return Response.json({Code:'isv.OUT_OF_SERVICE'})
  }
  await redis.set(policyKey,JSON.stringify({...defaults,site:{minute:20,hour:30,day:100}}))
  const rejected = await question({purpose:'login',phone:phone(80)},'','','192.0.2.80','reject')
  assert.equal((await rejected.submit()).status,503)
  assert.deepEqual(await usage(),[10,10,10])
  assert.equal((await rejected.submit()).status,400)
  assert.equal(calls,11)
  console.log('PASS signed POST / explicit provider failure / reservation release')
  redis.disconnect()
  assert.equal((await send(request(target))).status,503)
  assert.equal(calls,11)
  console.log('PASS Redis fail closed')
}
try { await run() } finally {
  await prisma.$disconnect()
  if (redis.status !== 'end') await closeRedisConnection()
}
