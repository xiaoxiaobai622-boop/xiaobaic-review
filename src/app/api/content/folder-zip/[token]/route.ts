import { currentStudioMediaGrant, type StudioMediaGrant } from '@/lib/studio-media-grant'
import { NextRequest, NextResponse } from 'next/server'
import { prisma, LIVE_VIDEO } from '@/lib/db'
import { getRedis, consumeTokenAtomically } from '@/lib/redis'
import { downloadFile } from '@/lib/storage'
import { buildZipEntryName, contentDispositionAttachment } from '@/lib/download-names'
import { ZipArchive } from 'archiver'
import { Readable } from 'stream'
import { logError } from '@/lib/logging'
import { requireProjectCapability } from '@/lib/team-entitlements'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  try {
    const { token } = await params
    const redis = getRedis()
    const tokenKey = `folder_zip_download:${token}`
    const raw = await redis.get(tokenKey)
    if (!raw) return NextResponse.json({ error: 'Invalid or expired download link' }, { status: 403 })

    const tokenData = JSON.parse(raw) as StudioMediaGrant & {
      projectId: string
      folderId: string
      videos: Array<{ id: string; name: string; versionLabel: string; path: string; fileName: string }>
    }
    const folder = await prisma.projectFolder.findFirst({ where: { id: tokenData.folderId, projectId: tokenData.projectId } })
    if (!folder) return NextResponse.json({ error: 'Folder not found' }, { status: 404 })

    if (!await currentStudioMediaGrant(tokenData, tokenData.projectId, 'download')) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    const planDenied = await requireProjectCapability(tokenData.projectId, 'asset_download', 'studio')
    if (planDenied) return planDenied
    const live = await prisma.video.findMany({
      where: {
        id: { in: tokenData.videos.map(video => video.id) },
        projectId: tokenData.projectId,
        folderId: tokenData.folderId,
        ...LIVE_VIDEO,
      },
      select: { id: true, originalStoragePath: true },
    })
    const paths = new Map(live.map(video => [video.id, video.originalStoragePath]))
    if (tokenData.videos.some(video => paths.get(video.id) !== video.path)) {
      return NextResponse.json({ error: 'Selection changed' }, { status: 403 })
    }
    const consumed = await consumeTokenAtomically(redis, tokenKey, raw)
    if (!consumed) return NextResponse.json({ error: 'Invalid or expired download link' }, { status: 403 })

    const archive = new ZipArchive({ store: true })
    archive.on('error', (error) => logError('[DOWNLOAD] Folder ZIP archive error:', error))
    const takenEntryNames = new Set<string>()
    let appendedCount = 0
    for (const video of tokenData.videos) {
      try {
        const stream = await downloadFile(video.path)
        archive.append(stream, { name: buildZipEntryName(takenEntryNames, video.name, video.versionLabel, video.fileName) })
        appendedCount += 1
      } catch (error) {
        logError(`[DOWNLOAD] Failed to add folder video ${video.id}:`, error)
      }
    }
    if (appendedCount === 0) return NextResponse.json({ error: 'No downloadable videos found' }, { status: 404 })
    void archive.finalize()
    const readableStream = Readable.toWeb(archive as any) as ReadableStream
    const zipName = `${folder.name}.zip`
    return new NextResponse(readableStream, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDispositionAttachment(zipName),
        'Cache-Control': 'private, no-cache',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    logError('[DOWNLOAD] Folder ZIP download error:', error)
    return NextResponse.json({ error: 'Download failed' }, { status: 500 })
  }
}
