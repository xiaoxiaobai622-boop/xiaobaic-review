import { clientVisibleQueue } from './client-notification-visibility'
import { Comment } from '@prisma/client'
import { prisma } from './db'
import { sendCommentNotificationEmail, sendAdminCommentNotificationEmail, sendProjectApprovedEmail, sendAdminProjectApprovedEmail, getEmailSettings, sendEmail, getRecipientLocale } from './email'
import { generateNotificationSummaryEmail, generateAdminSummaryEmail } from './email-templates'
import { getProjectRecipients, type Recipient } from './recipients'
import { getProjectTeamAdminContacts } from './team-notification-recipients'
import { generateProjectAdminUrl, generateProjectExplicitShareUrl } from './url'
import { getRedis } from './redis'
import { enqueueExternalNotification } from '@/lib/external-notifications/enqueueExternalNotification'
import { buildUnsubscribeUrl, generateRecipientUnsubscribeToken } from './unsubscribe'
import { normalizeNotificationDataTimecode } from '@/worker/notification-helpers'
import { logError, logMessage } from '@/lib/logging'

interface NotificationContext {
  comment: Comment
  project: { id: string; title: string; slug: string }
  video: { name: string; version?: number | null; versionLabel: string; fps?: number | null } | null
  isReply: boolean
  attachmentNames?: string[]
}

interface ApprovalNotificationContext {
  project: { id: string; title: string; slug: string; teamId?: string; clientNotificationSchedule: string }
  video?: { id: string; name: string; versionLabel?: string | null }
  approvedVideos?: Array<{ id: string; name: string }>
  approved: boolean // true = approved, false = unapproved
  authorName?: string | null
  authorEmail?: string | null
  isComplete?: boolean // true = all videos approved, false = partial approval
}

/** A missing unsubscribe link must not block the notification, so a token failure degrades to no link. */
function buildRecipientUnsubscribeUrl(recipient: Recipient, projectId: string, shareUrl: string): string | undefined {
  try {
    const token = generateRecipientUnsubscribeToken({
      recipientId: recipient.id!,
      projectId,
      recipientEmail: recipient.email!,
    })
    return buildUnsubscribeUrl(new URL(shareUrl).origin, token)
  } catch {
    return undefined
  }
}

/** Side effect: the cancelled rows are deleted from the queue while the rest are returned. */
async function keepPendingNotifications<T extends { id: string; data: unknown }>(notifications: T[]): Promise<T[]> {
  const redis = getRedis()
  const pending: T[] = []
  const cancelledIds: string[] = []

  for (const notification of notifications) {
    const commentId = (notification.data as any).commentId
    if (commentId) {
      const isCancelled = await redis.get(`comment_cancelled:${commentId}`)
      if (isCancelled) {
        cancelledIds.push(notification.id)
        continue
      }
    }
    pending.push(notification)
  }

  if (cancelledIds.length > 0) {
    await prisma.notificationQueue.deleteMany({
      where: { id: { in: cancelledIds } }
    })
  }

  return pending
}

/**
 * Send immediate notification (when schedule is IMMEDIATE)
 * @param target - 'client' to send to clients, 'admin' to send to admins
 */
export async function sendImmediateNotification(context: NotificationContext, target: 'client' | 'admin' = 'client') {
  const { comment, project, video, attachmentNames } = context

  const redis = getRedis()
  const cancelled = await redis.get(`comment_cancelled:${comment.id}`)

  if (cancelled) {
    logMessage(`[IMMEDIATE] Comment ${comment.id} notification was cancelled, skipping send`)
    return
  }

  const videoName = video?.name || 'Unknown Video'
  const versionLabel = video?.versionLabel || 'Unknown Version'
  const authorEmail = comment.authorEmail?.toLowerCase() || null

  if (target === 'client') {
    if (comment.visibility === 'INTERNAL') {
      logMessage('[IMMEDIATE→CLIENT] Skipped - internal-visibility comment')
      return
    }
    // Send to clients — skip author if they are a client
    const allRecipients = await getProjectRecipients(comment.projectId)
    const recipients = allRecipients.filter(r => {
      if (!r.receiveNotifications || !r.email) return false
      if (!comment.isInternal && authorEmail && r.email.toLowerCase() === authorEmail) return false
      return true
    })

    if (recipients.length === 0) {
      logMessage(`[IMMEDIATE→CLIENT] Skipped - no recipients for project "${project.title}"`)
      return
    }

    logMessage(`[IMMEDIATE→CLIENT] Sending to ${recipients.length} recipient(s) for "${project.title}"`)
    logMessage(`[IMMEDIATE→CLIENT]   Video: ${videoName} (${versionLabel})`)
    logMessage(`[IMMEDIATE→CLIENT]   Author: ${comment.authorName || (comment.isInternal ? 'Admin' : 'Client')}`)

    // Client mail must carry a link the owner actually created and can manage.
    // Without one, skip the client side rather than minting a hidden address.
    const shareUrl = await generateProjectExplicitShareUrl(project.id)
    if (!shareUrl) {
      logMessage('[IMMEDIATE→CLIENT] Skipped - no explicit project review link')
      return
    }

    const emailPromises = recipients.map(async (recipient) => {
      const unsubscribeUrl = buildRecipientUnsubscribeUrl(recipient, comment.projectId, shareUrl)

      const recipientLocale = await getRecipientLocale(recipient.email!)

      return sendCommentNotificationEmail({
        clientEmail: recipient.email!,
        clientName: recipient.name || 'Client',
        projectTitle: project.title,
        videoName,
        versionLabel,
        version: video?.version,
        authorName: comment.authorName || (comment.isInternal ? 'Admin' : 'Client'),
        commentContent: comment.content,
        timecode: comment.timecode,
        fps: video?.fps,
        commentId: comment.id,
        shareUrl,
        unsubscribeUrl,
        attachmentNames,
        locale: recipientLocale,
      }).then(result => {
        if (result.success) {
          logMessage(`[IMMEDIATE→CLIENT]   Sent to ${recipient.email}`)
        } else {
          logError(`[IMMEDIATE→CLIENT]   Failed to ${recipient.email}: ${result.error}`)
        }
        return result
      })
    })

    await Promise.allSettled(emailPromises)
  } else {
    // Send to the project team's OWNER/ADMIN only.
    const admins = await getProjectTeamAdminContacts(project.id)

    const targetAdmins = admins.filter(a => {
      if (comment.isInternal && authorEmail && a.email.toLowerCase() === authorEmail) return false
      return true
    })

    if (targetAdmins.length === 0) {
      logMessage(`[IMMEDIATE→ADMIN] Skipped - no admins to notify for "${project.title}"`)
      return
    }

    logMessage(`[IMMEDIATE→ADMIN] Sending to ${targetAdmins.length} admin(s) for "${project.title}"`)
    logMessage(`[IMMEDIATE→ADMIN]   Video: ${videoName} (${versionLabel})`)
    logMessage(`[IMMEDIATE→ADMIN]   Author: ${comment.authorName || (comment.isInternal ? 'Admin' : 'Client')}`)

    const adminUrl = await generateProjectAdminUrl(project.id)
    const result = await sendAdminCommentNotificationEmail({
      adminEmails: targetAdmins.map(a => a.email),
      clientName: comment.authorName || (comment.isInternal ? 'Admin' : 'Client'),
      clientEmail: comment.authorEmail,
      projectTitle: project.title,
      projectId: project.id,
      videoName,
      versionLabel,
      version: video?.version,
      commentContent: comment.content,
      timecode: comment.timecode,
      fps: video?.fps,
      commentId: comment.id,
      shareUrl: adminUrl,
      attachmentNames,
    })

    if (result.success) {
      logMessage(`[IMMEDIATE→ADMIN]   ${result.message}`)
    } else {
      logError(`[IMMEDIATE→ADMIN]   Failed: ${result.message}`)
    }
  }
}

/**
 * Queue notification for later batch sending (when schedule is not IMMEDIATE)
 * @param alreadySentTo - sides already handled via IMMEDIATE, pre-mark as sent
 */
export async function queueNotification(
  context: NotificationContext,
  alreadySentTo?: { admins?: boolean; clients?: boolean }
) {
  const { comment, project, video, isReply, attachmentNames } = context

  const type = comment.isInternal ? 'ADMIN_REPLY' : 'CLIENT_COMMENT'

  logMessage(`[QUEUE] Adding ${type} to queue for "${project.title}"`)
  logMessage(`[QUEUE]   Video: ${video?.name || 'N/A'} (${video?.versionLabel || 'N/A'})`)
  logMessage(`[QUEUE]   Author: ${comment.authorName || (comment.isInternal ? 'Admin' : 'Client')}`)

  let parentCommentData = null
  if (isReply && comment.parentId) {
    const parentComment = await prisma.comment.findUnique({
      where: { id: comment.parentId },
      select: { authorName: true, content: true, timecode: true }
    })

    if (parentComment) {
      parentCommentData = {
        authorName: parentComment.authorName || 'Client',
        content: parentComment.content,
        timecode: parentComment.timecode
      }
    }
  }

  const now = new Date()

  await prisma.notificationQueue.create({
    data: {
      projectId: comment.projectId,
      type,
      // Pre-mark sides that were already sent immediately
      sentToAdmins: alreadySentTo?.admins || false,
      adminSentAt: alreadySentTo?.admins ? now : undefined,
      sentToClients: alreadySentTo?.clients || false,
      clientSentAt: alreadySentTo?.clients ? now : undefined,
      data: {
        type, // Include type in data JSON for email templates
        commentId: comment.id,
        videoId: comment.videoId,
        videoName: video?.name || 'Unknown Video',
        videoLabel: video?.versionLabel,
        fps: video?.fps || null,
        authorName: comment.authorName || (comment.isInternal ? 'Admin' : 'Client'),
        authorEmail: comment.authorEmail,
        content: comment.content,
        timecode: comment.timecode,
        isReply,
        visibility: comment.visibility,
        parentCommentId: comment.parentId,
        parentComment: parentCommentData,
        attachmentNames: attachmentNames || [],
        createdAt: comment.createdAt.toISOString()
      }
    }
  })

  logMessage(`[QUEUE]   Queued successfully`)
}

/**
 * Handle approval notification (video or project)
 * IMPORTANT: Approvals are ALWAYS sent immediately, regardless of schedule settings
 */
export async function handleApprovalNotification(context: ApprovalNotificationContext) {
  const { project, video, approved, isComplete = false } = context

  let type: string
  if (isComplete) {
    type = 'PROJECT_APPROVED'
  } else if (approved) {
    type = 'VIDEO_APPROVED'
  } else {
    type = 'VIDEO_UNAPPROVED'
  }

  logMessage(`[APPROVAL] Handling ${type} for "${project.title}"`)
  if (video) {
    logMessage(`[APPROVAL]   Video: ${video.name}`)
  }

  logMessage(`[APPROVAL]   Sending immediately (approvals always bypass schedule)...`)
  await sendApprovalImmediately(context)
}

/**
 * Send approval notification immediately
 */
async function sendApprovalImmediately(context: ApprovalNotificationContext) {
  const { project, video, approvedVideos, approved, authorName, authorEmail, isComplete = false } = context

  let adminShareUrl = ''
  try {
    const origin = new URL(await generateProjectAdminUrl(project.id)).origin
    const returnUrl = `/studio/projects/${project.id}/share`
    adminShareUrl = `${origin}/login?returnUrl=${encodeURIComponent(returnUrl)}`
  } catch {
    adminShareUrl = ''
  }
  const allRecipients = await getProjectRecipients(project.id)
  const recipients = allRecipients.filter(r => r.receiveNotifications && r.email)

  const admins = await getProjectTeamAdminContacts(project.id)

  // Send to clients ONLY if complete project approval (all videos approved)
  // Don't send for partial approvals - client knows they just clicked approve
  if (recipients.length > 0 && isComplete && approved) {
    const shareUrl = await generateProjectExplicitShareUrl(project.id)
    if (!shareUrl) {
      logMessage('[IMMEDIATE→CLIENT] Skipped - no explicit project review link')
    } else {
    logMessage(`[IMMEDIATE→CLIENT] Sending complete project approval to ${recipients.length} recipient(s)`)

    const emailPromises = recipients.map(async (recipient) => {
      const unsubscribeUrl = buildRecipientUnsubscribeUrl(recipient, project.id, shareUrl)

      const isApprover = authorEmail && recipient.email?.toLowerCase() === authorEmail.toLowerCase()

      const recipientLocale = await getRecipientLocale(recipient.email!)

      return sendProjectApprovedEmail({
        clientEmail: recipient.email!,
        clientName: recipient.name || 'Client',
        projectTitle: project.title,
        approvedVideos: approvedVideos || (video ? [{ id: video.id, name: video.name }] : []),
        shareUrl,
        isComplete: true, // Only send when complete
        unsubscribeUrl,
        approverName: authorName || undefined,
        isApprover: isApprover || false,
        locale: recipientLocale,
      }).then(result => {
        if (result.success) {
          logMessage(`[IMMEDIATE→CLIENT]   Sent to ${recipient.email}`)
        } else {
          logError(`[IMMEDIATE→CLIENT]   Failed to ${recipient.email}: ${result.error}`)
        }
        return result
      })
    })

    await Promise.allSettled(emailPromises)
    }
  } else if (recipients.length > 0 && !isComplete) {
    logMessage(`[IMMEDIATE→CLIENT] Skipped - partial approval (${approvedVideos?.length || 0} videos), not sending to client`)
  }

  // Send to admins - notify them when client approves OR unapproves ANY video
  if (admins.length > 0) {
    const action = approved ? 'approval' : 'unapproval'
    logMessage(`[IMMEDIATE→ADMIN] Sending ${action} notice to ${admins.length} admin(s)`)

    const result = await sendAdminProjectApprovedEmail({
      adminEmails: admins.map(a => a.email),
      clientName: authorName || 'Client',
      projectTitle: project.title,
      approvedVideos: approvedVideos || (video ? [{ id: video.id, name: video.name }] : []),
      isApproval: approved, // Pass whether this is approval or unapproval
      isComplete, // Pass whether this is complete project or partial
    })

    if (result.success) {
      logMessage(`[IMMEDIATE→ADMIN]   ${result.message}`)
    } else {
      logError(`[IMMEDIATE→ADMIN]   Failed: ${result.message}`)
    }
  }

  const videoNames =
    approvedVideos?.map(v => v.name).join(', ') ||
    video?.name ||
    'Unknown'

  void enqueueExternalNotification({
    eventType: 'VIDEO_APPROVAL',
    teamId: project.teamId,
    projectId: project.id,
    title: `${authorName || 'Client'} ${approved ? 'Approved' : 'Unapproved'}: ${project.title}`,
    body: [
      `${authorName || 'A client'}${authorEmail ? ` (${authorEmail})` : ''} ${approved ? 'approved' : 'unapproved'} ${videoNames}`,
      `Project: ${project.title}`,
      isComplete ? 'All videos are now approved' : null,
      adminShareUrl ? `Link: ${adminShareUrl}` : null,
    ]
      .filter(Boolean)
      .join('\n'),
    notifyType: approved ? 'success' : 'warning',
    pushData: {
      projectTitle: project.title,
      projectId: project.id,
      videoName: videoNames,
      authorName: authorName || undefined,
      email: authorEmail || undefined,
      url: adminShareUrl || undefined,
    },
  }).catch((notificationError) => {
    logError('[APPROVAL] Failed to enqueue external notification', notificationError)
  })
}

/**
 * Flush all pending admin notifications immediately as a summary email.
 * Called when admin notification schedule changes so queued items are not lost.
 */
export async function flushPendingAdminNotifications(): Promise<void> {
  try {
    const pendingNotifications = await prisma.notificationQueue.findMany({
      where: {
        sentToAdmins: false,
        adminFailed: false,
      },
      include: {
        project: {
          select: { id: true, title: true, slug: true }
        }
      },
      orderBy: { createdAt: 'asc' }
    })

    if (pendingNotifications.length === 0) {
      logMessage('[FLUSH-ADMIN] No pending notifications to flush')
      return
    }

    const validNotifications = await keepPendingNotifications(pendingNotifications)

    if (validNotifications.length === 0) {
      logMessage('[FLUSH-ADMIN] All pending notifications were cancelled')
      return
    }

    const projectGroups: Record<string, any> = {}
    for (const notification of validNotifications) {
      const projectId = notification.projectId
      if (!projectGroups[projectId]) {
        projectGroups[projectId] = {
          projectId,
          projectTitle: notification.project.title,
          shareUrl: await generateProjectAdminUrl(notification.project.id),
          notifications: []
        }
      }
      projectGroups[projectId].notifications.push(
        normalizeNotificationDataTimecode(notification.data)
      )
    }

    const emailSettings = await getEmailSettings()
    const companyName = emailSettings.companyName || 'FrameReview'
    const projects = Object.values(projectGroups)

    // Each admin only gets the projects whose team they own/administer.
    const contactsByProject = new Map<string, Array<{ email: string; name: string | null }>>()
    const adminMap = new Map<string, { email: string; name: string | null }>()
    for (const project of projects) {
      const contacts = await getProjectTeamAdminContacts(project.projectId)
      contactsByProject.set(project.projectId, contacts)
      for (const contact of contacts) {
        if (!adminMap.has(contact.email)) adminMap.set(contact.email, contact)
      }
    }
    const admins = Array.from(adminMap.values())

    if (admins.length === 0) {
      logMessage('[FLUSH-ADMIN] No team admin contacts found')
      return
    }

    logMessage(`[FLUSH-ADMIN] Sending ${validNotifications.length} queued notification(s) to ${admins.length} team admin(s)`)

    for (const admin of admins) {
      const adminProjects = projects.filter((project) =>
        contactsByProject.get(project.projectId)?.some((contact) => contact.email === admin.email),
      )
      if (adminProjects.length === 0) continue

      const summaryEmail = await generateAdminSummaryEmail({
        companyName,
        accentColor: emailSettings.accentColor || undefined,
        appDomain: emailSettings.appDomain || undefined,
        adminName: admin.name || '',
        period: 'before schedule change',
        projects: adminProjects,
        locale: emailSettings.language || 'en',
      })

      await sendEmail({
        to: admin.email,
        subject: summaryEmail.subject,
        html: summaryEmail.html,
      })
    }

    const ids = validNotifications.map(n => n.id)
    const now = new Date()
    await prisma.notificationQueue.updateMany({
      where: { id: { in: ids } },
      data: { sentToAdmins: true, adminSentAt: now }
    })

    await prisma.settings.update({
      where: { id: 'default' },
      data: { lastAdminNotificationSent: now }
    })

    logMessage(`[FLUSH-ADMIN] Flushed ${validNotifications.length} notification(s)`)
  } catch (error) {
    logError('[FLUSH-ADMIN] Error flushing notifications:', error)
  }
}

/**
 * Flush all pending client notifications for a project immediately as a summary email.
 * Called when a project's client notification schedule changes so queued items are not lost.
 */
export async function flushPendingClientNotifications(projectId: string): Promise<void> {
  try {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        title: true,
        slug: true,
        notificationQueue: {
          where: {
            sentToClients: false,
            clientFailed: false,
          },
          orderBy: { createdAt: 'asc' }
        }
      }
    })

    if (!project || project.notificationQueue.length === 0) {
      logMessage(`[FLUSH-CLIENT] No pending notifications for project ${projectId}`)
      return
    }

    const validNotifications = await clientVisibleQueue(await keepPendingNotifications(project.notificationQueue))

    if (validNotifications.length === 0) {
      logMessage(`[FLUSH-CLIENT] All pending notifications were cancelled for project ${projectId}`)
      return
    }

    const allRecipients = await getProjectRecipients(projectId)
    const recipients = allRecipients.filter(r => r.receiveNotifications && r.email)

    if (recipients.length === 0) {
      logMessage(`[FLUSH-CLIENT] No recipients with notifications enabled for project ${projectId}`)
      return
    }

    const shareUrl = await generateProjectExplicitShareUrl(project.id)
    if (!shareUrl) {
      logMessage(`[FLUSH-CLIENT] Skipped - no explicit project review link for ${projectId}`)
      return
    }

    const emailSettings = await getEmailSettings()
    const companyName = emailSettings.companyName || 'FrameReview'
    const notifications = validNotifications.map(n =>
      normalizeNotificationDataTimecode(n.data as any)
    )

    logMessage(`[FLUSH-CLIENT] Sending ${validNotifications.length} queued notification(s) to ${recipients.length} recipient(s) for "${project.title}"`)

    for (const recipient of recipients) {
      const unsubscribeUrl = buildRecipientUnsubscribeUrl(recipient, project.id, shareUrl)

      const summaryEmail = await generateNotificationSummaryEmail({
        companyName,
        accentColor: emailSettings.accentColor || undefined,
        projectTitle: project.title,
        shareUrl,
        recipientName: recipient.name || recipient.email!,
        recipientEmail: recipient.email!,
        period: 'before schedule change',
        notifications,
        unsubscribeUrl,
        locale: await getRecipientLocale(recipient.email!),
      })

      await sendEmail({
        to: recipient.email!,
        subject: summaryEmail.subject,
        html: summaryEmail.html,
      })
    }

    const ids = validNotifications.map(n => n.id)
    const now = new Date()
    await prisma.notificationQueue.updateMany({
      where: { id: { in: ids } },
      data: { sentToClients: true, clientSentAt: now }
    })

    await prisma.project.update({
      where: { id: projectId },
      data: { lastClientNotificationSent: now }
    })

    logMessage(`[FLUSH-CLIENT] Flushed ${validNotifications.length} notification(s) for "${project.title}"`)
  } catch (error) {
    logError('[FLUSH-CLIENT] Error flushing notifications:', error)
  }
}
