import { getRedis } from '@/lib/redis'
import { dimensions, windows, policyKey, type Policy } from './policy'
import { phoneDigest } from '@/lib/phone-auth'

export const siteKey = 'sms:v1:quota:site'
export const quotaKeys = (context: { phone: string; ip: string; device: string; account: string }) =>
  dimensions.flatMap(name => {
    if (name === 'site') return [siteKey]
    const value = context[name]
    return value ? ['sms:v1:quota:' + name + ':' + phoneDigest(value)] : []
  })

// One sorted set per dimension. A reservation is counted once in all three windows.
const rolling = `
local time = redis.call('TIME')
local now = time[1]*1000 + math.floor(time[2]/1000)
local day = now - (now+28800000)%86400000
local function counts(key)
  redis.call('ZREMRANGEBYSCORE',key,'-inf',now-86400000)
  return {redis.call('ZCOUNT',key,now-59999,'+inf'),
          redis.call('ZCOUNT',key,now-3599999,'+inf'),
          redis.call('ZCOUNT',key,day,'+inf')}
end
`
// Keep the previous hour across midnight. The day counter alone resets at 00:00 Beijing.
export async function usage() {
  return await getRedis().eval(rolling + 'return counts(KEYS[1])', 1, siteKey) as number[]
}

const reserve = rolling + `
local current = redis.call('GET',KEYS[1])
if (current or '') ~= ARGV[1] then return {'changed'} end
local ticket = redis.call('GET',KEYS[2])
if not ticket or ticket ~= ARGV[2] then return {'expired'} end
redis.call('DEL',KEYS[2])
if ARGV[3] ~= ARGV[4] then return {'incorrect'} end
if ARGV[5] ~= '' and redis.call('GET',KEYS[3]) ~= ARGV[5] then return {'identity'} end
if redis.call('EXISTS',KEYS[4]) == 1 then return {'duplicate'} end
local limits = cjson.decode(ARGV[6])
local site
for i=5,#KEYS do
  local used = counts(KEYS[i])
  local limit = limits[i-4]
  for j=1,3 do
    if used[j] >= limit[j] then return {limit[4]..':'..j} end
  end
  site = used
end
for i=5,#KEYS do
  redis.call('ZADD',KEYS[i],now,ARGV[7])
  redis.call('EXPIRE',KEYS[i],86400)
end
redis.call('SET',KEYS[4],ARGV[7],'EX',60)
return {'ok',site[1]+1,site[2]+1,site[3]+1}
`

export async function reserveSend(input: {
  context: Parameters<typeof quotaKeys>[0]; policy: Policy; raw: string; key: string; ticket: string
  answer: string; expected: string; grantKey: string; grantValue: string; id: string
}) {
  const { context, policy, raw, key, ticket, answer, expected, grantKey, grantValue, id } = input
  const keys = quotaKeys(context)
  const limits = dimensions.filter(name => name === 'site' || context[name]).map(name => [
    ...windows.map(window => window in policy[name] ? (policy[name] as Policy['site'])[window] : 10001), name,
  ])
  const cooldown = 'sms:v1:cooldown:' + phoneDigest(context.phone)
  const all = [policyKey, key, grantKey, cooldown, ...keys]
  const [result, ...counts] = await getRedis().eval(reserve, all.length, ...all, raw, ticket, answer, expected,
    grantValue, JSON.stringify(limits), id) as [string, ...number[]]
  return { result, counts, keys }
}

export async function release(keys: string[], id: string) {
  await getRedis().eval("for _,key in ipairs(KEYS) do redis.call('ZREM',key,ARGV[1]) end", keys.length, ...keys, id)
}
