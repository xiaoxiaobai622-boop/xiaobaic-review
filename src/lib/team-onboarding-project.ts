import { tutorialPreview } from './plan-preview'
import { randomBytes } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { encrypt } from '@/lib/encryption'
import { onboardingTutorial } from '@/lib/onboarding-tutorial-manifest'
import { ONBOARDING_TUTORIAL_TITLE } from '@/lib/onboarding-tutorial'
import { nextProjectCode } from '@/lib/project-access'
import { generateUniqueProjectSlugs } from '@/lib/share-tokens'
import { tutorialMediaAvailable } from '@/lib/onboarding-tutorial-media'

export async function seedTeamOnboardingProject(tx: Prisma.TransactionClient, { teamId, creatorUserId }: {
  teamId: string
  creatorUserId: string
}) {
  if (!onboardingTutorial || !await tutorialMediaAvailable()) return null
  const media = onboardingTutorial
  // Use the regular project-number lock. Rechecking under it serializes team seeding
  // with another seed attempt or a member creating an ordinary project.
  const projectCode = await nextProjectCode(tx, teamId)
  const existing = await tx.project.findFirst({ where: { teamId, isSystemSample: true }, select: { id: true } })
  if (existing) return existing

  const slugs = await generateUniqueProjectSlugs(tx, teamId)
  return tx.project.create({
    data: {
      ...slugs,
      teamId, createdById: creatorUserId, projectCode,
      title: ONBOARDING_TUTORIAL_TITLE,
      description: '欢迎使用！点击进入即可体验视频逐帧批注、画面涂鸦、版本对比与分享审阅流程。',
      isSystemSample: true,
      status: 'IN_REVIEW',
      watermarkEnabled: false,
      skipTranscoding: true,
      previewResolution: '720p',
      enableRevisions: true,
      authMode: 'PASSWORD',
      sharePassword: encrypt(randomBytes(24).toString('base64url')),
      videos: { create: {
        name: ONBOARDING_TUTORIAL_TITLE,
        version: 1, versionLabel: 'v1', status: 'READY', local1080Status: 'READY', uploadProgress: 100, processingProgress: 100,
        originalFileName: '教程.mp4', fileType: 'video/mp4', originalFileSize: BigInt(media.fileSize),
        duration: media.duration, width: media.width, height: media.height, fps: media.fps, codec: media.codec,
        originalStoragePath: media.videoStoragePath,
        preview1080Path: tutorialPreview(media.videoStoragePath, '1080p'),
        preview720Path: tutorialPreview(media.videoStoragePath, '720p'),
        cleanPreview1080Path: tutorialPreview(media.videoStoragePath, '1080p'),
        cleanPreview720Path: tutorialPreview(media.videoStoragePath, '720p'),
        thumbnailPath: media.thumbnailStoragePath,
        uploadedBy: creatorUserId,
      } },
    },
    select: { id: true },
  })
}
