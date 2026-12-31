import { z } from 'zod'
import { getRedis } from '@/lib/redis'

export const dimensions = ['phone', 'ip', 'device', 'account', 'site'] as const
export const windows = ['minute', 'hour', 'day'] as const
export const modes = ['puzzle', 'text'] as const
const limit = z.number().int().min(1).max(10000)
const limits = z.object({ minute: limit, hour: limit, day: limit }).strict()
export const policySchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(modes),
  fallback: z.boolean(),
  ttl: z.number().int().min(30).max(300),
  phone: limits,
  ip: limits,
  device: limits,
  account: limits.omit({ minute: true }),
  site: limits,
  thresholds: z.tuple([limit, limit, limit]),
  contact: z.union([z.literal(''), z.string().max(190).email()]),
}).strict().refine(({ thresholds: [a,b,c] }) => a < b && b < c && c < 100)

export type Policy = z.infer<typeof policySchema>
export type Mode = Policy['mode']
export const defaults: Policy = {
  enabled: true, mode: 'puzzle', fallback: true, ttl: 120,
  phone: { minute: 1, hour: 3, day: 5 },
  ip: { minute: 3, hour: 10, day: 30 },
  device: { minute: 1, hour: 5, day: 10 },
  account: { hour: 5, day: 10 },
  site: { minute: 10, hour: 30, day: 100 },
  thresholds: [50, 70, 90], contact: '',
}
export const policyKey = 'sms:v1:policy'
export async function readPolicy() {
  const raw = await getRedis().get(policyKey)
  return { raw: raw ?? '', policy: raw ? policySchema.parse(JSON.parse(raw)) : defaults }
}

export function beijingDay(now: number) {
  return Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000
}
