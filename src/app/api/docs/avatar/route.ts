import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import sharp from 'sharp'
import { prisma } from '@/lib/db'
import { docsAvatarSources, docsAvatarUrl } from '@/lib/docs-avatar'
import { downloadFile, initStorage } from '@/lib/storage'

export const runtime = 'nodejs'
const missing = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })

async function thumbnail(url: URL, userId: string, origin: string) {
  let stream: AsyncIterable<Uint8Array>
  if (url.origin === origin || url.hostname === 'media.vidx.cn') {
    await initStorage()
    const ext = url.searchParams.get('ext') || 'webp'
    stream = await downloadFile(`avatars/${userId}.${ext}`)
  } else {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2500), cache: 'no-store' })
    if (!response.ok || !response.body) throw new Error('avatar unavailable')
    stream = Readable.fromWeb(response.body as ReadableStream<Uint8Array>)
  }
  const parts: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > 2 * 1024 * 1024) throw new Error('avatar too large')
    parts.push(Buffer.from(chunk))
  }
  const image = sharp(Buffer.concat(parts), { limitInputPixels: 12_000_000 })
  const { format } = await image.metadata()
  if (!format || !['png', 'jpeg', 'gif', 'webp'].includes(format)) throw new Error('invalid avatar')
  return image.rotate().resize(96, 96, { fit: 'cover' }).png().toBuffer()
}

export async function GET(request: Request) {
  const secret = process.env.DOCS_TOKEN_SECRET || process.env.JWT_SECRET
  const { searchParams, origin } = new URL(request.url)
  const team = searchParams.get('team') || ''
  const id = searchParams.get('id') || ''
  const expires = Number(searchParams.get('expires'))
  const proof = searchParams.get('proof') || ''
  if (!secret || !team || !/^[a-zA-Z0-9_-]{1,100}$/.test(id) || !Number.isSafeInteger(expires) ||
      expires <= Date.now() || expires > Date.now() + 7200000 || !/^[a-f0-9]{64}$/.test(proof)) return missing()
  const expected = crypto.createHmac('sha256', secret)
    .update(JSON.stringify(['docs-avatar-v1', team, id, expires])).digest()
  if (!crypto.timingSafeEqual(expected, Buffer.from(proof, 'hex'))) return missing()
  const member = await prisma.teamMember.findFirst({
    where: { teamId: team, userId: id, status: 'ACTIVE', team: { status: 'ACTIVE' } },
    select: { user: { select: { avatarUrl: true } } },
  })
  if (!member) return missing()
  const base = new URL(process.env.NEXT_PUBLIC_APP_URL || origin).origin
  for (const source of await docsAvatarSources(id, member.user.avatarUrl)) {
    const url = docsAvatarUrl(source, id, base)
    if (!url) continue
    try {
      const bytes = await thumbnail(url, id, base)
      return new Response(new Uint8Array(bytes), { headers: {
        'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin',
        'Referrer-Policy': 'no-referrer',
      } })
    } catch {}
  }
  return missing()
}
