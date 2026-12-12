import { prisma } from './db'
import { getAutoApproveProject } from './settings'
import { LIVE_PROJECT } from './project-recycle-policy'

type ReviewVersion = { name: string; approved: boolean; approvedAt: Date | null }

function groupsApproved(versions: ReviewVersion[]) {
  const approvedNames = new Set(versions.filter(version => version.approved).map(version => version.name))
  return versions.every(version => approvedNames.has(version.name))
}

/** Recompute the project flag from the live version groups of both media types. */
export async function recomputeProjectApprovalStatus(projectId: string): Promise<void> {
  if (!(await getAutoApproveProject())) return
  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`
    const project = await tx.project.findUnique({ where: { id: projectId, ...LIVE_PROJECT }, select: { status: true } })
    if (!project) return
    const [videos, photos] = await Promise.all([
      tx.video.findMany({
        where: { projectId, status: { not: 'ROLLED_BACK' } },
        select: { id: true, name: true, approved: true, approvedAt: true },
      }),
      tx.photo.findMany({
        where: { projectId, status: { not: 'ROLLED_BACK' } },
        select: { name: true, approved: true, approvedAt: true },
      }),
    ])
    const allApproved = videos.length + photos.length > 0 && groupsApproved(videos) && groupsApproved(photos)
    if (allApproved && project.status !== 'APPROVED') {
      const byApprovalTime = (a: ReviewVersion, b: ReviewVersion) => Number(b.approvedAt) - Number(a.approvedAt)
      const newestVideo = videos.filter(item => item.approved).sort(byApprovalTime)[0]
      const newestPhoto = photos.filter(item => item.approved).sort(byApprovalTime)[0]
      const photoIsNewest = newestPhoto && (!newestVideo || Number(newestPhoto.approvedAt) >= Number(newestVideo.approvedAt))
      const newest = photoIsNewest ? newestPhoto : newestVideo
      await tx.project.update({
        where: { id: projectId },
        data: { status: 'APPROVED', approvedAt: newest?.approvedAt ?? new Date(), approvedVideoId: photoIsNewest ? null : newestVideo?.id },
      })
    } else if (!allApproved && project.status === 'APPROVED') {
      await tx.project.update({
        where: { id: projectId },
        data: { status: 'IN_REVIEW', approvedAt: null, approvedVideoId: null },
      })
    }
  })
}
