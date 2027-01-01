import { NextRequest, NextResponse } from 'next/server'
import { requireApiUser } from '@/lib/auth'
import { getRequestedTeamId } from '@/lib/team-access'
import { claimStorageNotice, NOTICE_LEASE_MS } from '@/lib/team-storage-notice'

export async function POST(request: NextRequest) {
  const user = await requireApiUser(request)
  if (user instanceof Response) return user
  const teamId = getRequestedTeamId(request)
  if (!teamId) return NextResponse.json({ error: '请选择团队' }, { status: 400 })
  const body = await request.json().catch(() => null)
  const action = body?.action ?? 'claim'
  if (!['claim', 'verify', 'ack', 'release'].includes(action) ||
      (action !== 'claim' && (typeof body?.leaseId !== 'string' || !body.leaseId))) {
    return NextResponse.json({ error: '提醒凭据无效' }, { status: 400 })
  }
  const notice = await claimStorageNotice(teamId, user.id, action, body?.leaseId)
  return NextResponse.json({ notice, retryMs: NOTICE_LEASE_MS }, { headers: { 'Cache-Control': 'private, no-store' } })
}
