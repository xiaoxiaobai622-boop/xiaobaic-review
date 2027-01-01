import { NextRequest, NextResponse } from 'next/server'
import { prisma, INCLUDE_DELETED, LIVE_VIDEO } from '@/lib/db'
import { requireProjectAction } from '@/lib/project-authorization'
import type { ProjectAction } from '@/lib/project-policy'
import { retainSharedPreviews } from '@/lib/project-deletion'
import { lockTeamStorage } from '@/lib/team-upload-quota'
import { derivedPreviewPaths, parentDirectory } from '@/lib/video-storage-paths'
import { createRecycleBinItem } from '@/lib/recycle-bin'

export const runtime = 'nodejs'

async function authorize(request: NextRequest, projectId: string, action: ProjectAction) {
  return requireProjectAction(request, projectId, action)
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await authorize(request, id, 'view')
  if (auth instanceof Response) return auth
  const folders = await prisma.projectFolder.findMany({ where: { projectId: id }, orderBy: { name: 'asc' }, include: { _count: { select: { videos: { where: LIVE_VIDEO } } } } })
  return NextResponse.json({ folders })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await authorize(request, id, 'edit')
  if (auth instanceof Response) return auth
  const body = await request.json().catch(() => ({}))
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 120) return NextResponse.json({ error: '请输入有效的文件夹名称' }, { status: 400 })
  try {
    const folder = await prisma.projectFolder.create({ data: { projectId: id, name } })
    return NextResponse.json({ folder }, { status: 201 })
  } catch {
    return NextResponse.json({ error: '该文件夹已存在' }, { status: 409 })
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await authorize(request, id, 'edit')
  if (auth instanceof Response) return auth
  const body = await request.json().catch(() => ({}))
  const folderId = typeof body.folderId === 'string' ? body.folderId : ''
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  if (!folderId) return NextResponse.json({ error: 'folderId is required' }, { status: 400 })
  if (!name || name.length > 120) return NextResponse.json({ error: '请输入有效的文件夹名称' }, { status: 400 })
  const folder = await prisma.projectFolder.findFirst({ where: { id: folderId, projectId: id } })
  if (!folder) return NextResponse.json({ error: 'Folder not found' }, { status: 404 })
  try {
    const updatedFolder = await prisma.projectFolder.update({ where: { id: folder.id }, data: { name } })
    return NextResponse.json({ folder: updatedFolder })
  } catch {
    return NextResponse.json({ error: '该文件夹名称已存在' }, { status: 409 })
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const auth = await authorize(request, id, 'edit')
  if (auth instanceof Response) return auth
  const folderId = new URL(request.url).searchParams.get('folderId')
  if (!folderId) return NextResponse.json({ error: 'folderId is required' }, { status: 400 })
  const folder = await prisma.projectFolder.findFirst({
    where: { id: folderId, projectId: id },
    include: { videos: { where: LIVE_VIDEO, include: { assets: true } } },
  })
  if (!folder) return NextResponse.json({ error: 'Folder not found' }, { status: 404 })

  const videoIds = folder.videos.map((video) => video.id)
  const candidates = folder.videos.flatMap((video) => [
    video.originalStoragePath,
    video.preview2160Path,
    video.preview1080Path,
    video.preview720Path,
    video.hlsPath,
    video.sourceQualityPath,
    video.cleanPreview2160Path,
    video.cleanPreview1080Path,
    video.cleanPreview720Path,
    video.thumbnailPath,
    ...video.assets.map((asset) => asset.storagePath),
  ]).filter((path): path is string => Boolean(path))

  const paths: string[] = []
  for (const path of [...new Set(candidates)]) {
    const [sharedVideos, sharedAssets] = await Promise.all([
      prisma.video.count({ where: {
        ...(videoIds.length > 0 ? { id: { notIn: videoIds } } : {}),
        // A folder delete destroys its videos for good, but a video in the
        // recycle bin can still be restored and needs its files intact.
        deletedAt: INCLUDE_DELETED,
        OR: [
          { originalStoragePath: path },
          { preview2160Path: path },
          { preview1080Path: path },
          { preview720Path: path },
          { hlsPath: path },
          { sourceQualityPath: path },
          { cleanPreview2160Path: path },
          { cleanPreview1080Path: path },
          { cleanPreview720Path: path },
          { thumbnailPath: path },
        ],
      } }),
      prisma.videoAsset.count({ where: {
        storagePath: path,
        ...(videoIds.length > 0 ? { videoId: { notIn: videoIds } } : {}),
      } }),
    ])
    if (sharedVideos === 0 && sharedAssets === 0) paths.push(path)
  }

  await prisma.$transaction(async (tx) => {
    const project = await tx.project.findUniqueOrThrow({
      where: { id }, select: { teamId: true, applyPreviewLut: true, watermarkEnabled: true },
    })
    await lockTeamStorage(tx, project.teamId)
    await retainSharedPreviews(tx, project, folder.videos)
    await createRecycleBinItem(tx, id, {
      itemType: 'FOLDER',
      itemName: folder.name,
      metadata: {
        folderId: folder.id, videoCount: folder.videos.length,
        storageObjects: folder.videos.flatMap(video => [
          { path: video.originalStoragePath, bytes: video.originalFileSize.toString() },
          ...video.assets.filter(asset => asset.uploadCompletedAt).map(asset => ({
            path: asset.storagePath, bytes: asset.fileSize.toString(),
          })),
        ]).filter(object => paths.includes(object.path)),
      },
      paths: [...paths, ...folder.videos.flatMap(derivedPreviewPaths)],
      directories: folder.videos.map(video => parentDirectory(video.hlsPath)).filter((path): path is string => !!path),
    })
    if (videoIds.length > 0) await tx.video.deleteMany({ where: { id: { in: videoIds } } })
    await tx.projectFolder.delete({ where: { id: folder.id } })
  })
  return NextResponse.json({ success: true, message: 'Folder moved to recycle bin' })
}
