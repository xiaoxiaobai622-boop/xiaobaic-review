import type { NextRequest } from 'next/server'
import { createPhoto, listPhotos } from '@/lib/photo-list-api'

type Context = { params: Promise<{ id: string; albumId: string }> }

export async function GET(request: NextRequest, { params }: Context) {
  const { id, albumId } = await params
  return listPhotos(request, id, albumId)
}

export async function POST(request: NextRequest, { params }: Context) {
  const { id, albumId } = await params
  return createPhoto(request, id, albumId)
}
