import type { NextRequest } from 'next/server'
import { startPhotoAssetUpload, finishPhotoAssetUpload, deletePhotoAsset } from '@/lib/photo-assets-api'

type Context = { params: Promise<{ id: string }> }

export async function POST(request: NextRequest, { params }: Context) {
  return startPhotoAssetUpload(request, (await params).id, true)
}

export async function PUT(request: NextRequest, { params }: Context) {
  return finishPhotoAssetUpload(request, (await params).id, true, true)
}

export async function PATCH(request: NextRequest, { params }: Context) {
  return finishPhotoAssetUpload(request, (await params).id, true, false)
}

export async function DELETE(request: NextRequest, { params }: Context) {
  return deletePhotoAsset(request, (await params).id, true)
}
