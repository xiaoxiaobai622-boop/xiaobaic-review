import { createHash, createHmac } from 'crypto'

const SYSTEM_HLS_HD_TEMPLATE_ID = 't09d0f419921e44ed98190f355ec9fd629'

export interface CiHlsResult {
  jobId: string
  hlsPath: string
}

interface CiConfig {
  secretId: string
  secretKey: string
  bucket: string
  region: string
  queueId: string
  templateId: string
  outputDir: string
  pollIntervalMs: number
  maxWaitMs: number
}

function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is not configured`)
  return value
}

function interval(name: string, fallback: number, min: number): number {
  const value = Number(process.env[name] || fallback)
  return Number.isFinite(value) ? Math.max(min, Math.floor(value)) : fallback
}

function config(): CiConfig {
  return {
    // CI media jobs authenticate with the same Tencent CAM credentials as COS.
    secretId: required('S3_ACCESS_KEY_ID'),
    secretKey: required('S3_SECRET_ACCESS_KEY'),
    bucket: required('S3_BUCKET'),
    region: process.env.TENCENT_CI_REGION?.trim() || process.env.S3_REGION?.trim() || 'ap-shanghai',
    queueId: required('TENCENT_CI_QUEUE_ID'),
    templateId: process.env.TENCENT_CI_TEMPLATE_ID?.trim() || SYSTEM_HLS_HD_TEMPLATE_ID,
    outputDir: (process.env.TENCENT_CI_OUTPUT_DIR?.trim() || 'projects/ci-output').replace(/^\/+|\/+$/g, ''),
    pollIntervalMs: interval('TENCENT_CI_POLL_INTERVAL_MS', 5000, 1000),
    maxWaitMs: interval('TENCENT_CI_MAX_WAIT_MS', 1_800_000, 60_000),
  }
}

function sha1Hex(value: string): string {
  return createHash('sha1').update(value).digest('hex')
}

function hmacSha1Hex(key: string, value: string): string {
  return createHmac('sha1', key).update(value).digest('hex')
}

function uriEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, '&')
}

function xmlTag(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml)
  return match ? unescapeXml(match[1].trim()) : null
}

function xmlTags(xml: string, tag: string): string[] {
  const values: string[] = []
  const pattern = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g')
  let match: RegExpExecArray | null
  while ((match = pattern.exec(xml)) !== null) {
    values.push(unescapeXml(match[1].trim()))
  }
  return values
}

/**
 * Tencent CI uses COS signature v5, not the TC3 signature of the cloud APIs.
 * Only the host header is signed; CI media job paths carry no query string.
 */
async function callCi(method: 'GET' | 'POST', pathname: string, body?: string): Promise<string> {
  const cfg = config()
  const host = `${cfg.bucket}.ci.${cfg.region}.myqcloud.com`
  const now = Math.floor(Date.now() / 1000)
  const keyTime = `${now - 60};${now + 3600}`
  const headerString = `host=${uriEncode(host)}`
  const httpString = `${method.toLowerCase()}\n${pathname}\n\n${headerString}\n`
  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`
  const signKey = hmacSha1Hex(cfg.secretKey, keyTime)
  const signature = hmacSha1Hex(signKey, stringToSign)
  const authorization = `q-sign-algorithm=sha1&q-ak=${cfg.secretId}&q-sign-time=${keyTime}&q-key-time=${keyTime}&q-header-list=host&q-url-param-list=&q-signature=${signature}`

  const response = await fetch(`https://${host}${pathname}`, {
    method,
    headers: body
      ? { Authorization: authorization, 'Content-Type': 'application/xml' }
      : { Authorization: authorization },
    body,
    signal: AbortSignal.timeout(15_000),
  })
  const text = await response.text()
  if (!response.ok) {
    const code = xmlTag(text, 'Code') || `HTTP ${response.status}`
    const message = xmlTag(text, 'Message') || response.statusText
    throw new Error(`Tencent CI ${method} ${pathname} failed: ${code} ${message}`)
  }
  return text
}

function findM3u8(xml: string): string | null {
  for (const name of xmlTags(xml, 'ObjectName')) {
    const cleaned = name.replace(/^\/+/, '')
    if (cleaned.toLowerCase().endsWith('.m3u8')) return cleaned
  }
  return null
}

export async function submitCiHls(
  inputObject: string,
  videoId: string,
  teamId?: string,
  projectId?: string,
): Promise<string> {
  const cfg = config()
  const outputDir = teamId && projectId
    ? `teams/${teamId}/projects/${projectId}/derived/ci`
    : cfg.outputDir
  // CI appends the template container extension, so the request carries the
  // base name and the manifest lands at <base>.m3u8 with <base>-00000.ts peers.
  const outputBase = `${outputDir}/${videoId}/index`
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<Request>
  <Tag>Transcode</Tag>
  <Input><Object>${escapeXml(inputObject)}</Object></Input>
  <Operation>
    <TemplateId>${escapeXml(cfg.templateId)}</TemplateId>
    <Output>
      <Region>${escapeXml(cfg.region)}</Region>
      <Bucket>${escapeXml(cfg.bucket)}</Bucket>
      <Object>${escapeXml(outputBase)}</Object>
    </Output>
  </Operation>
  <QueueId>${escapeXml(cfg.queueId)}</QueueId>
</Request>`
  const response = await callCi('POST', '/jobs', body)
  const jobId = xmlTag(response, 'JobId')
  if (!jobId) throw new Error('Tencent CI returned no job id')
  return jobId
}

export async function waitForCiHls(jobId: string): Promise<CiHlsResult> {
  const cfg = config()
  const startedAt = Date.now()
  while (Date.now() - startedAt <= cfg.maxWaitMs) {
    const xml = await callCi('GET', `/jobs/${encodeURIComponent(jobId)}`)
    const state = (xmlTag(xml, 'State') || '').toUpperCase()
    if (['SUCCESS', 'FINISH', 'FINISHED'].includes(state)) {
      const hlsPath = findM3u8(xml)
      if (!hlsPath) throw new Error('Tencent CI finished without an M3U8 output')
      return { jobId, hlsPath }
    }
    if (['FAILED', 'FAIL', 'ERROR', 'CANCEL', 'CANCELLED'].includes(state)) {
      const code = xmlTag(xml, 'Code') || state
      const message = xmlTag(xml, 'Message')
      throw new Error(`Tencent CI task ${jobId} failed: ${code}${message ? ` ${message}` : ''}`)
    }
    await new Promise((resolve) => setTimeout(resolve, cfg.pollIntervalMs))
  }
  throw new Error(`Tencent CI task ${jobId} timed out after ${cfg.maxWaitMs}ms`)
}
