import { prisma } from '@/lib/db'
import type { Prisma } from '@prisma/client'
import { projectAccessWhereWithFolders } from '@/lib/project-access-query'
import type { InAppCategory } from './types'

export type NotificationFilter = 'all' | 'unread'

export interface NotificationFeedItem {
  id: string
  eventType: string
  category: InAppCategory
  title: string
  body: string | null
  deepLink: string | null
  actorName: string | null
  projectId: string | null
  videoId: string | null
  commentId: string | null
  aggregateCount: number
  createdAt: string
  lastEventAt: string
  readAt: string | null
  payload: unknown
}

export interface NotificationFeed {
  items: NotificationFeedItem[]
  unread: { TEAM: number; MENTION: number; total: number }
  nextCursor: string | null
}

const DEFAULT_LIMIT = 30
const MAX_LIMIT = 50

function toItem(row: {
  id: string
  eventType: string
  category: string
  title: string
  body: string | null
  deepLink: string | null
  actorName: string | null
  projectId: string | null
  videoId: string | null
  commentId: string | null
  aggregateCount: number
  createdAt: Date
  lastEventAt: Date
  readAt: Date | null
  payload: unknown
}): NotificationFeedItem {
  return {
    id: row.id,
    eventType: row.eventType,
    category: row.category as InAppCategory,
    title: row.title,
    body: row.body,
    deepLink: row.deepLink,
    actorName: row.actorName,
    projectId: row.projectId,
    videoId: row.videoId,
    commentId: row.commentId,
    aggregateCount: row.aggregateCount,
    createdAt: row.createdAt.toISOString(),
    lastEventAt: row.lastEventAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
    payload: row.payload,
  }
}

// Historical notification bodies can contain internal notes. Filter before
// pagination, unread counts and read receipts, even for already-delivered rows.
async function visibleNotifications({ userId, teamId }: {
  userId: string
  teamId: string
}): Promise<Prisma.UserNotificationWhereInput> {
  const membership = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId }, status: 'ACTIVE', team: { status: 'ACTIVE' } },
    select: { role: true, projectAccessScope: true },
  })
  if (!membership) return { OR: [] }
  const base = { recipientUserId: userId, teamId, dismissedAt: null }
  const viewer = { id: userId, teamRole: membership.role, projectAccessScope: membership.projectAccessScope }
  const projects = await prisma.project.findMany({
    where: await projectAccessWhereWithFolders(viewer, teamId),
    select: { id: true },
  })
  return {
    ...base,
    OR: [
      { projectId: null, commentId: null, videoId: null },
      { projectId: { in: projects.map(project => project.id) } },
    ],
  }
}

export async function getNotificationFeed(params: {
  userId: string
  teamId: string
  category?: InAppCategory | null
  filter?: NotificationFilter
  cursor?: string | null
  limit?: number
}): Promise<NotificationFeed> {
  const limit = Math.min(Math.max(params.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT)
  const filter = params.filter ?? 'all'
  const visible = await visibleNotifications(params)
  const where = {
    ...visible,
    ...(params.category ? { category: params.category } : {}),
    ...(filter === 'unread' ? { readAt: null } : {}),
  }

  const [rows, grouping] = await Promise.all([
    prisma.userNotification.findMany({
      where,
      orderBy: [{ lastEventAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(params.cursor ? { cursor: { id: params.cursor }, skip: 1 } : {}),
    }),
    prisma.userNotification.groupBy({
      by: ['category'],
      where: {
        ...visible,
        readAt: null,
      },
      _count: { _all: true },
    }),
  ])

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const unread = { TEAM: 0, MENTION: 0, total: 0 }
  for (const row of grouping) {
    const count = row._count._all
    if (row.category === 'TEAM') unread.TEAM = count
    if (row.category === 'MENTION') unread.MENTION = count
    unread.total += count
  }

  return {
    items: page.map(toItem),
    unread,
    nextCursor: hasMore ? page[page.length - 1]?.id ?? null : null,
  }
}

export async function markNotificationsRead(params: {
  userId: string
  teamId: string
  ids?: string[]
  all?: boolean
  category?: InAppCategory | null
}): Promise<number> {
  const now = new Date()
  const result = await prisma.userNotification.updateMany({
    where: {
      ...await visibleNotifications(params),
      readAt: null,
      ...(params.all ? {} : { id: { in: params.ids ?? [] } }),
      ...(params.category ? { category: params.category } : {}),
    },
    data: { readAt: now, seenAt: now },
  })
  return result.count
}

export async function markNotificationsSeen(params: {
  userId: string
  teamId: string
  ids?: string[]
  all?: boolean
  category?: InAppCategory | null
}): Promise<number> {
  const result = await prisma.userNotification.updateMany({
    where: {
      ...await visibleNotifications(params),
      seenAt: null,
      ...(params.all ? {} : { id: { in: params.ids ?? [] } }),
      ...(params.category ? { category: params.category } : {}),
    },
    data: { seenAt: new Date() },
  })
  return result.count
}

export async function markNotificationClicked(params: {
  userId: string
  teamId: string
  id: string
}): Promise<void> {
  await prisma.userNotification.updateMany({
    where: {
      AND: [{ id: params.id }, await visibleNotifications(params)],
    },
    data: { clickedAt: new Date() },
  })
}
