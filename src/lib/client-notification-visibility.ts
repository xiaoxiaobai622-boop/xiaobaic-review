import type { NotificationQueue } from '@prisma/client'
import { LIVE_COMMENT, prisma } from './db'
import { LIVE_PROJECT } from './project-recycle-policy'

type Row = Pick<NotificationQueue, 'id' | 'projectId' | 'data' | 'type'>

function commentFields(row: Row) {
  const data = row.data
  if (!data || Array.isArray(data) || typeof data !== 'object') return null
  return data
}

// A queued comment may predate internal threads. Recheck its current parent
// and the original snapshot before either client digest path renders content.
export async function clientVisibleQueue<T extends Row>(rows: T[]): Promise<T[]> {
  const ids = new Set<string>()
  for (const row of rows) {
    const id = commentFields(row)?.commentId
    if (typeof id === 'string') ids.add(id)
  }
  const comments = ids.size ? await prisma.comment.findMany({
    where: {
      id: { in: [...ids] },
      ...LIVE_COMMENT,
      project: { ...LIVE_PROJECT, hideFeedback: false, team: { status: 'ACTIVE' } },
      visibility: 'PUBLIC',
      OR: [{ parentId: null }, { parent: { visibility: 'PUBLIC' } }],
    },
    select: { id: true, projectId: true, parentId: true, parent: { select: { projectId: true } } },
  }) : []
  const byId = new Map(comments.map(comment => [comment.id, comment]))
  const allowed: T[] = []
  const excluded: string[] = []
  for (const row of rows) {
    const data = commentFields(row)
    if (!data?.commentId && row.type !== 'ADMIN_REPLY' && row.type !== 'CLIENT_COMMENT') {
      allowed.push(row)
      continue
    }
    const current = typeof data?.commentId === 'string' ? byId.get(data.commentId) : null
    const parent = data?.parentComment
    const hiddenParent = parent && !Array.isArray(parent) && typeof parent === 'object' &&
      parent.visibility === 'INTERNAL'
    if (!hiddenParent && current && current.projectId === row.projectId &&
        (!current.parent || current.parent.projectId === row.projectId) &&
        data?.visibility !== 'INTERNAL' &&
        (data?.parentCommentId ?? null) === current.parentId &&
        !(data?.parentComment && !current.parentId)) {
      allowed.push(row)
    } else {
      excluded.push(row.id)
    }
  }
  if (excluded.length) {
    // As at enqueue time, a client-invisible side is already handled. Keep the
    // audit row and admin delivery state. No client delivery timestamp is set.
    await prisma.notificationQueue.updateMany({
      where: { id: { in: excluded }, sentToClients: false },
      data: { sentToClients: true },
    })
  }
  return allowed
}
