import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from './db'
import { ALLOWED_ASSET_TYPES, sanitizeDisplayFilename } from './file-validation'
import { getStoredFileSize, isS3Mode, moveStorageFile, purgeFile, uploadFile } from './storage'
import { s3AbortMultipartUpload, s3CompleteMultipartUpload, s3GetPresignedPartUrl, s3GetPresignedPutUrl, s3InitiateMultipartUpload } from './s3-storage'
import { getRedis } from './redis'
import { checkTeamStorageQuota } from './platform-access'
import { teamProjectStorageKey } from './storage-keys'
import { photoAccess, photoForbidden } from './photo-policy'
import { requireProjectAction } from './project-authorization'
import { getCurrentUserFromRequest } from './auth'
import { lockPhotoProject } from './photo-mutations'
import { isCommentAttachmentTooLarge } from './comment-attachment-limits'
import { rateLimit } from './rate-limit'

const formats: Array<[string, string[]]> = [
  ['raw', ['.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2', '.pef', '.dng']],
  ['design', ['.psd', '.psb', '.ai', '.eps', '.xmp', '.cube']],
  ['image', ['.heic', '.heif', '.tif', '.tiff', '.avif', ...ALLOWED_ASSET_TYPES.image.extensions]],
  ['project', ALLOWED_ASSET_TYPES.project.extensions],
  ['other', Object.values(ALLOWED_ASSET_TYPES).flatMap(group => group.extensions)],
]
const metadata = z.object({ fileName: z.string().trim().min(1).max(255), fileSize: z.number().int().positive() })
const contentType = 'application/octet-stream'
const multipartThreshold = 5 * 1024 ** 3
const partSchema = z.object({ PartNumber: z.number().int().positive(), ETag: z.string().min(1).max(256) })
const multipartSchema = z.array(partSchema).min(1).max(10_000)

async function assetUploadAccess(request: NextRequest, photoId: string, client: boolean) {
  const auth = await photoAccess(request, photoId, client ? 'attach' : 'view')
  if (auth instanceof Response) return auth
  if (client) {
    const user = await getCurrentUserFromRequest(request)
    if (!user || auth.access.isGuest || (!auth.access.isAdmin && (
      !auth.project.allowClientAssetUpload || auth.project.hideFeedback || !auth.access.permissions?.includes('comment')
    ))) return photoForbidden()
    return { ...auth, user }
  }
  const access = await requireProjectAction(request, auth.project.id, 'edit')
  if (access instanceof Response) return access
  return { ...auth, user: access.user }
}

export async function listPhotoAssets(request: NextRequest, id: string) {
  const auth = await photoAccess(request, id)
  if (auth instanceof Response) return auth
  if (!auth.access.isAdmin && (!auth.project.allowPhotoDownload || auth.access.isGuest || !auth.access.permissions?.includes('download'))) return photoForbidden()
  const assets = await prisma.photoAsset.findMany({
    where: { photoId: id, commentId: null, uploadCompletedAt: { not: null }, uploadedBySessionId: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true, fileName: true, originalFileName: true, fileSize: true, category: true, createdAt: true },
  })
  return NextResponse.json({ assets: assets.map(asset => ({ ...asset, fileSize: asset.fileSize.toString() })) })
}

export async function startPhotoAssetUpload(request: NextRequest, id: string, client: boolean) {
  const limited = await rateLimit(request, { windowMs: 60_000, maxRequests: 30, message: 'Too many uploads' }, 'photo-assets')
  if (limited) return limited
  const auth = await assetUploadAccess(request, id, client)
  if (auth instanceof Response) return auth
  const parsed = metadata.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid asset metadata' }, { status: 400 })
  const { user, project } = auth
  const { fileName, fileSize } = parsed.data
  const ext = extname(fileName).toLowerCase()
  const category = formats.find(([, extensions]) => extensions.includes(ext))?.[0]
  if (!category) return NextResponse.json({ error: 'Unsupported attachment format' }, { status: 400 })

  const [settings, teamSettings] = await Promise.all([
    prisma.settings.findUnique({ where: { id: 'default' }, select: { maxUploadSizeGB: true } }),
    prisma.teamSettings.findUnique({ where: { teamId: project.teamId }, select: { maxUploadSizeGB: true } }),
  ])
  const limit = Math.min(settings?.maxUploadSizeGB ?? 1, teamSettings?.maxUploadSizeGB ?? Infinity)
  if (fileSize > limit * 1024 ** 3 || (client && isCommentAttachmentTooLarge(fileSize))) {
    return NextResponse.json({ error: 'Asset exceeds upload limit' }, { status: 413 })
  }
  if (!(await checkTeamStorageQuota(project.teamId, fileSize)).allowed) return NextResponse.json({ error: 'Storage quota exceeded' }, { status: 403 })
  const displayName = sanitizeDisplayFilename(fileName)
  const storageName = `${randomUUID()}${ext}`
  const storagePath = teamProjectStorageKey(project.teamId, project.id, 'photos', 'assets', id, storageName)
  const asset = await prisma.photoAsset.create({
    data: {
      photoId: id, fileName: storageName, originalFileName: displayName, fileSize: BigInt(fileSize),
      fileType: contentType, category, storagePath, uploadedBy: user.id, uploadedByName: user.name,
      uploadedBySessionId: client ? auth.access.shareTokenSessionId ?? user.id : null,
    },
  })
  const multipart = isS3Mode() && fileSize > multipartThreshold
  if (multipart) {
    const uploadId = await s3InitiateMultipartUpload(storagePath, contentType)
    try {
      const partSize = Math.max(64 * 1024 ** 2, Math.ceil(fileSize / 10_000))
      const count = Math.ceil(fileSize / partSize)
      const parts = await Promise.all(Array.from({ length: count }, async (_, index) => ({
        number: index + 1,
        url: await s3GetPresignedPartUrl(storagePath, uploadId, index + 1, 6 * 3600),
      })))
      await getRedis().setex(`photo_asset_multipart:${asset.id}`, 6 * 3600, JSON.stringify({ uploadId, count }))
      return NextResponse.json({ assetId: asset.id, contentType, multipart: { partSize, parts } }, { status: 201 })
    } catch (error) {
      await s3AbortMultipartUpload(storagePath, uploadId).catch(() => {})
      await prisma.photoAsset.delete({ where: { id: asset.id } }).catch(() => {})
      throw error
    }
  }
  const uploadUrl = isS3Mode() ? await s3GetPresignedPutUrl(uncommittedPath(storagePath), contentType, 900) : null
  return NextResponse.json({ assetId: asset.id, uploadUrl, contentType }, { status: 201 })
}

function uncommittedPath(storagePath: string) {
  return `${storagePath}.upload`
}

export async function finishPhotoAssetUpload(request: NextRequest, id: string, client: boolean, uploadBody: boolean) {
  const auth = await assetUploadAccess(request, id, client)
  if (auth instanceof Response) return auth
  const assetId = request.nextUrl.searchParams.get('assetId') ?? ''
  return prisma.$transaction(async tx => {
    await lockPhotoProject(tx, auth.project.id)
    const asset = await tx.photoAsset.findFirst({
      where: { id: assetId, photoId: id, uploadedBy: auth.user.id, photo: { deletedAt: null },
        uploadedBySessionId: client ? auth.access.shareTokenSessionId ?? auth.user.id : null },
    })
    if (!asset) return photoForbidden()
    if (asset.uploadCompletedAt) return NextResponse.json({ assetId, ok: true })
    const size = Number(asset.fileSize)
    if (!(await checkTeamStorageQuota(auth.project.teamId, size)).allowed) return NextResponse.json({ error: 'Storage quota exceeded' }, { status: 403 })

    const multipartKey = `photo_asset_multipart:${asset.id}`
    const multipart = isS3Mode() && size > multipartThreshold
    const stagedPath = uncommittedPath(asset.storagePath)
    if (multipart) {
      if (uploadBody) return NextResponse.json({ error: 'Invalid asset upload' }, { status: 400 })
      if (await getStoredFileSize(asset.storagePath) !== size) {
        const session = await getRedis().get(multipartKey)
        const parsed = multipartSchema.safeParse(await request.json().catch(() => null))
        if (!session || !parsed.success) return NextResponse.json({ error: 'Invalid multipart upload' }, { status: 400 })
        const { uploadId, count } = JSON.parse(session) as { uploadId: string; count: number }
        const parts = parsed.data.sort((a, b) => a.PartNumber - b.PartNumber)
        if (parts.length !== count || parts.some((part, index) => part.PartNumber !== index + 1)) {
          return NextResponse.json({ error: 'Incomplete multipart upload' }, { status: 400 })
        }
        await s3CompleteMultipartUpload(asset.storagePath, uploadId, parts)
      }
    } else if (uploadBody) {
      if (isS3Mode() || !request.body || Number(request.headers.get('content-length')) !== size) {
        return NextResponse.json({ error: 'Invalid asset upload', code: 'INVALID_UPLOAD' }, { status: 400 })
      }
      let received = 0
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length
          callback(received > size ? new Error('Upload size exceeded') : null, chunk)
        },
      })
      try {
        await uploadFile(stagedPath, Readable.fromWeb(request.body as import('node:stream/web').ReadableStream).pipe(limit), size)
      } catch (error) {
        await purgeFile(stagedPath).catch(() => {})
        throw error
      }
    } else if (!isS3Mode()) {
      return NextResponse.json({ error: 'Invalid asset upload' }, { status: 400 })
    }

    if (!multipart && await getStoredFileSize(stagedPath) === size) {
      await moveStorageFile(stagedPath, asset.storagePath)
    } else if (await getStoredFileSize(asset.storagePath) !== size) {
      return NextResponse.json({ error: 'Uploaded asset size is incorrect' }, { status: 400 })
    }
    await tx.photoAsset.update({ where: { id: assetId }, data: { uploadCompletedAt: new Date() } })
    if (multipart) await getRedis().del(multipartKey).catch(() => {})
    return NextResponse.json({ assetId, ok: true })
  }, { timeout: 300_000 })
}

export async function deletePhotoAsset(request: NextRequest, id: string, client: boolean) {
  const auth = await assetUploadAccess(request, id, client)
  if (auth instanceof Response) return auth
  const asset = await prisma.photoAsset.findFirst({
    where: {
      id: request.nextUrl.searchParams.get('assetId') ?? '', photoId: id, commentId: null,
      ...(client ? { uploadedBy: auth.user.id, uploadedBySessionId: auth.access.shareTokenSessionId ?? auth.user.id } : { uploadedBySessionId: null }),
    },
  })
  if (!asset) return photoForbidden()
  if (!asset.uploadCompletedAt && isS3Mode()) {
    const key = `photo_asset_multipart:${asset.id}`
    const raw = await getRedis().get(key)
    if (raw) {
      const { uploadId } = JSON.parse(raw) as { uploadId: string }
      await s3AbortMultipartUpload(asset.storagePath, uploadId).catch(() => {})
      await getRedis().del(key)
    }
  }
  await purgeFile(asset.storagePath)
  if (!asset.uploadCompletedAt) await purgeFile(uncommittedPath(asset.storagePath))
  await prisma.photoAsset.deleteMany({ where: { id: asset.id, commentId: null } })
  return NextResponse.json({ ok: true })
}
