export const ONBOARDING_TUTORIAL_TITLE = '两分钟快速上手教程'

export type OnboardingTutorial = {
  videoStoragePath: string
  thumbnailStoragePath: string
  fileSize: number
  duration: number
  width: number
  height: number
  fps: number
  codec: 'h264'
  sha256: string
}
