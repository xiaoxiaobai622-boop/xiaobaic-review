import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'crypto'
import { prisma } from '@/lib/db'
import { getCurrentUserFromRequest } from '@/lib/auth'
import { getRedis } from '@/lib/redis'
import { verifyPassword } from '@/lib/encryption'
import { rateLimit } from '@/lib/rate-limit'
import { consumePhoneCode, phoneDigest, PHONE_REGEX } from '@/lib/phone-auth'
import { readBody, sms, source, verifyTraffic } from '@/lib/sms-security/service'
import { record } from '@/lib/sms-security/events'
import { isPhoneOnlyEmail } from '@/lib/user-contact'
import { createPhoneOnlyEmail, hashPhone, phoneHashField, phoneWhereOrNone } from '@/lib/phone-field'

export const runtime = 'nodejs'
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })
// Compare and consume in one operation: concurrent requests cannot reuse a code.
const consume = `local v=redis.call('GET',KEYS[1]); if not v then return 0 end; if v~=ARGV[1] then return -1 end; redis.call('DEL',KEYS[1]); return 1`
export async function POST(request: NextRequest) {
  try {
    const body = await readBody(request)
    if (!body) return fail('请求格式错误')
    const { action } = body
    if (action === 'send-old' || action === 'send-new') return sms(request, 'account', body)
    if (body.method !== 'password' && !await verifyTraffic(request)) return fail('操作过于频繁，请稍后再试',429)
    const session = await getCurrentUserFromRequest(request)
    if (!session) return fail('请先登录', 401)
    const limited = await rateLimit(request, { windowMs: 15 * 60 * 1000, maxRequests: 20, message: '操作过于频繁，请稍后再试' }, 'account-phone', session.id)
    if (limited) return limited
    const user = await prisma.user.findUnique({ where: { id: session.id }, select: { id: true, phone: true, password: true, email: true } })
    if (!user) return fail('账号不存在', 404)
    const redis = getRedis()
    const prefix = `account-phone:${user.id}:`
    const token = typeof body.token === 'string' && /^[a-f0-9]{48}$/.test(body.token) ? body.token : ''
    const grantKey = `${prefix}grant:${token}`
    const grantValue = JSON.stringify({ phone: user.phone })
    const checkCode = async (phone: string, old: boolean) => {
      if (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code)) return false
      const key = old ? `${prefix}old:${phoneDigest(phone)}` : `${prefix}new:${phoneDigest(token + ':' + phone)}`
      const legacy = old ? `${prefix}old:${phone}` : `${prefix}new:${token}:${phone}`
      const result = await consumePhoneCode(key, phone, body.code, legacy)
      if (result.status !== 'ok') return false
      await record({phone, purpose: old ? 'send-old' : 'send-new', ip: source(request)}, 'verified', '', '', result.issuedHour)
      return true
    }
    if (action === 'verify') {
      const valid = body.method === 'password'
        ? typeof body.password === 'string' && await verifyPassword(body.password, user.password)
        : body.method === 'sms' && !!user.phone && await checkCode(user.phone, true)
      if (!valid) return fail('验证失败，请检查密码或验证码；验证码有效期为 5 分钟')
      const grant = randomBytes(24).toString('hex')
      await redis.setex(`${prefix}grant:${grant}`, 600, grantValue)
      return NextResponse.json({ token: grant })
    }
    if (action === 'confirm') {
      const phone = typeof body.phone === 'string' ? body.phone : ''
      if (!PHONE_REGEX.test(phone) || phone === user.phone) return fail('请输入与当前号码不同的有效手机号')
      if (!token || await redis.get(grantKey) !== grantValue) return fail('身份验证已过期，请重新验证', 403)
      if (!(await checkCode(phone, false))) return fail('验证码错误或已过期，请重新获取')
      if (await prisma.user.findFirst({ where: phoneWhereOrNone(phone), select: { id: true } })) return fail('该手机号已绑定其他账号，请更换号码', 409)
      if (Number(await redis.eval(consume, 1, grantKey, grantValue)) !== 1) return fail('身份验证已过期，请重新验证', 403)
      const updated = await prisma.user.updateMany({
        where: { id: user.id, phoneHash: hashPhone(user.phone) },
        data: { phone, ...phoneHashField(phone), ...(isPhoneOnlyEmail(user.email) ? { email: createPhoneOnlyEmail(phone) } : {}) },
      })
      if (!updated.count) return fail('手机号已发生变化，请刷新页面重试', 409)
      return NextResponse.json({ phone })
    }
    return fail('不支持的操作')
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && error.code === 'P2002') return fail('该手机号已被使用', 409)
    return fail('暂时无法处理，请稍后重试', 500)
  }
}
