import { NextRequest, NextResponse } from 'next/server'
import { requireApiAdmin } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { PROJECT_RECYCLE_ITEM } from '@/lib/project-recycle-policy'
import { permanentlyDeleteRecycleBinItem, restoreRecycleBinItem } from '@/lib/recycle-bin'

function teamItems(teamId: string) {
  return { itemType: PROJECT_RECYCLE_ITEM, project: { teamId, isSystemSample: true } }
}

export async function GET(request: NextRequest) {
  const admin = await requireApiAdmin(request)
  if (admin instanceof Response) return admin
  if (!admin.authorizedTeamId) return NextResponse.json({ error: 'Access denied' }, { status: 403 })

  const items = await prisma.recycleBinItem.findMany({
    where: teamItems(admin.authorizedTeamId),
    select: { id: true, itemName: true, projectId: true, deletedAt: true, expiresAt: true },
    orderBy: { deletedAt: 'desc' },
  })
  const now = Date.now()
  return NextResponse.json({ items: items.map(item => ({ ...item, canRestore: item.expiresAt.getTime() > now })) })
}

async function findTeamItem(request: NextRequest, itemId: string | null) {
  const admin = await requireApiAdmin(request)
  if (admin instanceof Response) return admin
  if (!admin.authorizedTeamId) return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  if (!itemId) return NextResponse.json({ error: 'Recycle bin item is required' }, { status: 400 })

  const item = await prisma.recycleBinItem.findFirst({
    where: { ...teamItems(admin.authorizedTeamId), id: itemId },
    select: { id: true, projectId: true },
  })
  return item ?? NextResponse.json({ error: 'Recycle bin item not found' }, { status: 404 })
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const item = await findTeamItem(request, typeof body?.itemId === 'string' ? body.itemId : null)
  if (item instanceof Response) return item
  const result = await restoreRecycleBinItem(item.id, item.projectId)
  if (!result.ok) return NextResponse.json({ error: 'Project can no longer be restored' }, { status: 410 })
  return NextResponse.json({ success: true })
}

export async function DELETE(request: NextRequest) {
  const item = await findTeamItem(request, request.nextUrl.searchParams.get('itemId'))
  if (item instanceof Response) return item
  if (!await permanentlyDeleteRecycleBinItem(item.id, item.projectId)) {
    return NextResponse.json({ error: 'Recycle bin item not found' }, { status: 404 })
  }
  return NextResponse.json({ success: true })
}
