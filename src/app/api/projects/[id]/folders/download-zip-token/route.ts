import { studioMediaIdentity } from '@/lib/studio-media-grant'
import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { prisma, LIVE_VIDEO } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import { getRedis } from '@/lib/redis'
import { getLatestVideo } from '@/lib/video-comment-counts'
import { requireProjectCapability } from '@/lib/team-entitlements'

export const runtime = 'nodejs'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const access = await requireProjectAction(request, projectId, 'download')
  if (access instanceof Response) return access

  const planDenied = await requireProjectCapability(projectId, 'asset_download', 'studio')
  if (planDenied) return planDenied

  const body = await request.json().catch(() => ({}))
  const folderId = typeof body.folderId === 'string' ? body.folderId : ''
  if (!folderId) return NextResponse.json({ error: 'folderId is required' }, { status: 400 })

  const folder = await prisma.projectFolder.findFirst({
    where: { id: folderId, projectId },
    include: { videos: { where: LIVE_VIDEO } },
  })
  if (!folder) return NextResponse.json({ error: 'Folder not found' }, { status: 404 })
  if (folder.videos.length === 0) return NextResponse.json({ error: '文件夹中没有可下载的视频' }, { status: 404 })

  // Map-dedup of a version-DESC query keeps the *last* row seen, i.e. the oldest
  // version, so the latest version has to be picked explicitly.
  const versionsByName = Object.groupBy(folder.videos, (video) => video.name) as Record<string, typeof folder.videos>
  const latestVideos = Object.values(versionsByName)
    .map((versions) => getLatestVideo(versions)!)
    .sort((a, b) => a.name.localeCompare(b.name))
  const token = crypto.randomBytes(32).toString('hex')
  await getRedis().setex(`folder_zip_download:${token}`, 300, JSON.stringify({
    projectId,
    folderId,
    ...studioMediaIdentity(access.user),
    videos: latestVideos.map((video) => ({ id: video.id, name: video.name, versionLabel: video.versionLabel, path: video.originalStoragePath, fileName: video.originalFileName })),
  }))

  return NextResponse.json({ url: `/api/content/folder-zip/${token}` })
}
