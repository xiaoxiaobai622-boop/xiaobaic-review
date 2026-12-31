import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'
import { requireApiUser } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { logError } from '@/lib/logging'
import { rateLimit } from '@/lib/rate-limit'
import { deleteFile, downloadFile, initStorage, uploadFile } from '@/lib/storage'
import { TEAM_AVATAR_LIMIT, teamAvatarError } from '@/lib/team-avatar'
import { checkWechatImage, CONTENT_VIOLATION_MESSAGE, findWechatMiniOpenid } from '@/lib/wechat-content-security'
import { isWechatMiniConfigured } from '@/lib/wechat-mini-login'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ id: string }> }
const avatarUrl = (id: string, version: string) => `/api/teams/${id}/avatar?v=${version}`
const avatarKey = (id: string, version: string) => `team-avatars/${id}/${version}.webp`
const validId = /^[a-zA-Z0-9_-]+$/
const validVersion = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const error = (message: string, status: number) => NextResponse.json({ error: message }, { status })

// Avatars also appear on invitations and client shares. Serve only the current
// random version, never an arbitrary key or the originally submitted file.
export async function GET(request: NextRequest, { params }: Context) {
  const { id } = await params
  const version = request.nextUrl.searchParams.get('v') ?? ''
  if (!validId.test(id) || !validVersion.test(version)) return new NextResponse(null, { status: 404 })
  const team = await prisma.team.findFirst({
    where: { id, status: 'ACTIVE', avatarUrl: avatarUrl(id, version) },
    select: { id: true },
  })
  if (!team) return new NextResponse(null, { status: 404 })
  try {
    const stream = await downloadFile(avatarKey(id, version))
    return new NextResponse(Readable.toWeb(stream) as BodyInit, {
      headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
    })
  } catch {
    return new NextResponse(null, { status: 404 })
  }
}

async function readUpload(request: NextRequest) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > TEAM_AVATAR_LIMIT) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return size ? Buffer.concat(chunks, size) : null
}

async function discard(key: string) {
  await deleteFile(key).catch(reason => logError('Team avatar cleanup failed', reason))
}

async function changeAvatar(request: NextRequest, { params }: Context) {
  const user = await requireApiUser(request)
  if (user instanceof Response) return user
  const { id } = await params
  if (!validId.test(id) || user.authorizedTeamId !== id || user.teamRole !== 'OWNER') {
    return error('仅团队所有者可更换当前团队的头像。', 403)
  }
  const limited = await rateLimit(request, {
    windowMs: 60_000, maxRequests: 6, message: '更换过于频繁，请稍后再试。',
  }, 'team-avatar', id)
  if (limited) return limited

  const team = await prisma.team.findUnique({ where: { id }, select: { avatarUrl: true } })
  if (!team) return error('团队不存在。', 404)
  let nextUrl: string | null = null
  let newKey: string | null = null
  if (request.method === 'POST') {
    const type = request.headers.get('content-type')?.split(';')[0].trim() ?? ''
    const problem = teamAvatarError(type, Number(request.headers.get('content-length') ?? 1))
    if (problem) return error(problem, 400)
    const bytes = await readUpload(request)
    if (!bytes) return error('请选择不超过 5 MB 的非空图片。', 400)
    let image: Buffer
    try {
      const input = sharp(bytes, { limitInputPixels: 32_000_000, failOn: 'error' })
      const meta = await input.metadata()
      if ('image/' + meta.format !== type || (meta.pages ?? 1) > 1) {
        return error('请选择格式正确的静态图片。', 400)
      }
      image = await input.rotate().resize(512, 512, { fit: 'cover' }).webp({ quality: 85 }).toBuffer()
    } catch {
      return error('无法读取图片，请换一张图片或降低分辨率后重试。', 400)
    }
    // Check exactly the static square that will be displayed.
    if (process.env.NODE_ENV === 'production' || isWechatMiniConfigured() || await findWechatMiniOpenid(user.id)) {
      const check = await checkWechatImage(image, 'image/webp')
      if (!check.passed) return error(check.error || '图片检查暂时不可用，请稍后再试。', check.error === CONTENT_VIOLATION_MESSAGE ? 400 : 503)
    }
    const version = randomUUID()
    nextUrl = avatarUrl(id, version)
    newKey = avatarKey(id, version)
    try {
      await initStorage()
      await uploadFile(newKey, image, image.byteLength, 'image/webp')
    } catch (reason) {
      await discard(newKey)
      logError('Team avatar upload failed', reason)
      return error('上传失败，请稍后重试。', 503)
    }
  }

  // Recheck ownership and compare the old URL after processing the image.
  const result = await prisma.team.updateMany({
    where: {
      id, status: 'ACTIVE', avatarUrl: team.avatarUrl,
      members: { some: { userId: user.id, status: 'ACTIVE', role: 'OWNER' } },
    },
    data: { avatarUrl: nextUrl },
  }).catch(async reason => {
    // A disconnected client might have committed the update. Only discard an
    // unreferenced version when the database can confirm the current value.
    logError('Team avatar update failed', reason)
    const current = await prisma.team.findUnique({ where: { id }, select: { avatarUrl: true } }).catch(() => undefined)
    if (current && current.avatarUrl === nextUrl) return { count: 1 }
    if (newKey && current !== undefined) await discard(newKey)
    return null
  })
  if (!result) return error('头像保存失败，请刷新后重试。', 503)
  if (!result.count) {
    if (newKey) await discard(newKey)
    return error('团队信息或权限已变化，请刷新后重试。', 409)
  }
  const prefix = avatarUrl(id, '')
  if (team.avatarUrl?.startsWith(prefix)) {
    const oldVersion = team.avatarUrl.slice(prefix.length)
    if (validVersion.test(oldVersion)) await discard(avatarKey(id, oldVersion))
  }
  return NextResponse.json({ avatarUrl: nextUrl })
}

export { changeAvatar as POST, changeAvatar as DELETE }
