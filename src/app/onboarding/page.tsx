import { redirect } from 'next/navigation'
import { safeReturnUrl } from '@/lib/return-url'

// Accounts start with a default name. Keep links from older clients working.
export default async function OnboardingRedirect({ searchParams }: {
  searchParams: Promise<{ returnUrl?: string | string[] }>
}) {
  const { returnUrl } = await searchParams
  redirect(safeReturnUrl(Array.isArray(returnUrl) ? returnUrl[0] : returnUrl, '/studio/projects'))
}
