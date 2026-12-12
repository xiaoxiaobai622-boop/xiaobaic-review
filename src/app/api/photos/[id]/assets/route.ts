import type { NextRequest } from 'next/server'
import { startPhotoAssetUpload, finishPhotoAssetUpload, deletePhotoAsset, listPhotoAssets } from '@/lib/photo-assets-api'

type Context = { params: Promise<{ id: string }> }

export async function GET(request: NextRequest, { params }: Context) {
  return listPhotoAssets(request, (await params).id)
}

export async function POST(request: NextRequest, { params }: Context) {
  return startPhotoAssetUpload(request, (await params).id, false)
}

export async function PUT(request: NextRequest, { params }: Context) {
  return finishPhotoAssetUpload(request, (await params).id, false, true)
}

export async function PATCH(request: NextRequest, { params }: Context) {
  return finishPhotoAssetUpload(request, (await params).id, false, false)
}

export async function DELETE(request: NextRequest, { params }: Context) {
  return deletePhotoAsset(request, (await params).id, false)
}
