import { prisma } from '@/lib/db'

export async function docsAvatarSources(id: string, account?: string | null) {
  const linked = await prisma.wechatIdentity.findFirst({
    where: { userId: id, avatarUrl: { not: null } },
    orderBy: { updatedAt: 'desc' },
    select: { avatarUrl: true },
  })
  return [account, linked?.avatarUrl].filter((value): value is string => Boolean(value?.trim()))
}

export function docsAvatarUrl(source: string, id: string, origin: string) {
  try {
    const url = new URL(source, origin)
    if (url.username || url.password || url.hash) return null
    if (url.origin === origin && url.pathname === `/api/users/${encodeURIComponent(id)}/avatar`) {
      const ext = url.searchParams.get('ext') || 'webp'
      if (!['webp', 'png', 'jpg', 'gif'].includes(ext)) return null
      const version = url.searchParams.get('v')
      url.search = ''
      url.searchParams.set('ext', ext)
      if (version && /^\d+$/.test(version)) url.searchParams.set('v', version)
      return url
    }
    if (['thirdwx.qlogo.cn', 'wx.qlogo.cn', 'q.qlogo.cn'].includes(url.hostname) && !url.port &&
        ['http:', 'https:'].includes(url.protocol) && !url.search) {
      url.protocol = 'https:'
      return url
    }
    if (url.protocol === 'https:' && url.hostname === 'media.vidx.cn' &&
        url.pathname === `/avatars/${encodeURIComponent(id)}.webp` && !url.port) {
      url.search = ''
      return url
    }
  } catch {}
  return null
}
