import crypto from 'crypto'
import { getRedis } from './redis'

export const PHONE_REGEX = /^1[3-9]\d{9}$/
export const PHONE_CODE_TTL_SECONDS = 300

export function bindCodeKey(phone: string, account: string): string {
  return 'sms:v1:bind:' + phoneDigest(account + ':' + phone)
}

export function phoneCodeKey(phone: string): string {
  return 'portal_phone_code:' + phoneDigest(phone)
}

export function phoneDigest(value: string) {
  return hashPhoneCode('sms-security', value)
}

export function hashPhoneCode(phone: string, code: string): string {
  const secret = process.env.SHARE_TOKEN_SECRET
  if (!secret) throw new Error('SHARE_TOKEN_SECRET missing')
  return crypto.createHmac('sha256', secret).update(`${phone}:${code}`).digest('hex')
}

function percentEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/\+/g, '%20')
    .replace(/\*/g, '%2A')
    .replace(/%7E/g, '~')
}

function aliyunSignature(params: Record<string, string>, accessKeySecret: string): string {
  const canonicalizedQuery = Object.keys(params)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
    .join('&')
  const stringToSign = `POST&${percentEncode('/')}&${percentEncode(canonicalizedQuery)}`
  return crypto
    .createHmac('sha1', `${accessKeySecret}&`)
    .update(stringToSign)
    .digest('base64')
}

export type Delivery = 'accepted' | 'rejected' | 'unknown' | 'suspended' | 'unconfigured'

async function sendAliyunSms(
  phone: string,
  code: string,
  options?: { templateCode?: string; min?: number },
): Promise<Delivery> {
  const accessKeyId = process.env.ALIYUN_SMS_ACCESS_KEY_ID
  const accessKeySecret = process.env.ALIYUN_SMS_ACCESS_KEY_SECRET
  // 短信服务（Dysmsapi）的签名与模板都在控制台维护；当前验证码模板
  // “逐帧审阅登录”（SMS_512480754）只声明了 code 一个变量。
  const signName = process.env.ALIYUN_SMS_SIGN_NAME
  const templateCode = options?.templateCode || process.env.ALIYUN_SMS_TEMPLATE_CODE
  const endpoint = process.env.ALIYUN_SMS_ENDPOINT || 'https://dysmsapi.aliyuncs.com'

  if (!endpoint.startsWith('https://')) return 'unconfigured'
  if (!accessKeyId || !accessKeySecret || !signName || !templateCode) {
    return 'unconfigured'
  }

  const commonParams: Record<string, string> = {
    AccessKeyId: accessKeyId,
    Action: 'SendSms',
    Format: 'JSON',
    PhoneNumbers: phone,
    RegionId: 'cn-hangzhou',
    SignName: signName,
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: crypto.randomUUID(),
    SignatureVersion: '1.0',
    TemplateCode: templateCode,
    TemplateParam: JSON.stringify({ code }),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    Version: '2017-05-25',
  }

  const params: Record<string, string> = {
    ...commonParams,
    Signature: aliyunSignature(commonParams, accessKeySecret),
  }
  const query = Object.keys(params)
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
    .join('&')

  const response = await fetch(endpoint, {
    body: query,
    redirect: 'error',
    cache: 'no-store',
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    signal: AbortSignal.timeout(10000),
  })

  const data = await response.json().catch(() => null)
  if (response.ok && data?.Code === 'OK') return 'accepted'
  if (data?.Code === 'isv.OUT_OF_SERVICE') return 'suspended'
  if (typeof data?.Code === 'string' && /^isv\.[A-Z_]+$/.test(data.Code)) return 'rejected'
  return 'unknown'
}

export async function sendPhoneCode(
  phone: string,
  code: string,
  options?: { templateCode?: string; min?: number },
): Promise<Delivery> {
  if (process.env.SMS_PROVIDER === 'aliyun') {
    return sendAliyunSms(phone, code, options)
  }

  const url = process.env.SMS_WEBHOOK_URL
  if (!url) return 'unconfigured'

  const response = await fetch(url, {
    redirect: 'error',
    cache: 'no-store',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.SMS_WEBHOOK_TOKEN
        ? { Authorization: `Bearer ${process.env.SMS_WEBHOOK_TOKEN}` }
        : {}),
    },
    body: JSON.stringify({
      phone,
      code,
      expiresInSeconds: PHONE_CODE_TTL_SECONDS,
      message: `您的登录验证码是 ${code}，5分钟内有效。请勿泄露给他人。`,
      templateCode: options?.templateCode || null,
      min: options?.min ?? 5,
    }),
    signal: AbortSignal.timeout(10000),
  })

  return response.ok ? 'accepted' : 'unknown'
}

// The comparison and attempt update share one transaction. Legacy values retain their TTL.
export async function consumePhoneCode(key: string, phone: string, code: string, legacyKey?: string) {
  const result = await getRedis().eval(`
    local key = KEYS[1]
    local raw = redis.call('GET', key)
    if not raw and KEYS[2] then
      key = KEYS[2]
      raw = redis.call('GET', key)
    end
    if not raw then return 'expired' end
    local value = string.sub(raw,1,1) == '{' and cjson.decode(raw) or {hash=raw, attempts=0}
    if value.attempts >= 5 then return 'expired' end
    if value.hash ~= ARGV[1] then
      value.attempts = value.attempts + 1
      redis.call('SET', key, cjson.encode(value), 'KEEPTTL')
      return 'wrong'
    end
    redis.call('DEL', key)
    return {'ok', value.issuedHour or false}
  `, legacyKey ? 2 : 1, ...[key, legacyKey].filter((v): v is string => !!v), hashPhoneCode(phone,code))
  if (Array.isArray(result) && result[0] === 'ok') {
    return { status: 'ok' as const, issuedHour: typeof result[1] === 'number' ? result[1] : undefined }
  }
  return { status: result === 'wrong' ? 'wrong' as const : 'expired' as const }
}
