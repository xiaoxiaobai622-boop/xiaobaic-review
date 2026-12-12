import { NextRequest } from 'next/server'
import { createPhoto, listPhotos } from '@/lib/photo-list-api'
import { rateLimit } from '@/lib/rate-limit'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return listPhotos(request, id, request.nextUrl.searchParams.get('albumId') || 'all')
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, { windowMs: 60_000, maxRequests: 120, message: 'Too many uploads' }, 'photo-create')
  if (limited) return limited
  return createPhoto(request, (await params).id)
}
