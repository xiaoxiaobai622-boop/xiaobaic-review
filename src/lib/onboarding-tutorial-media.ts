import { onboardingTutorial } from './onboarding-tutorial-manifest'
import { fileExists } from './storage'

export async function tutorialMediaAvailable() {
  return Boolean(onboardingTutorial && await fileExists(onboardingTutorial.videoStoragePath))
}
