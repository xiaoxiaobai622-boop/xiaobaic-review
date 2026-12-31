import { getShareMetadata } from '@/lib/marketing/site-url'
import ShareLocaleProvider from '@/components/ShareLocaleProvider'

import type { Metadata } from 'next'

export async function generateMetadata(): Promise<Metadata> {
  return getShareMetadata(true)
}

export default function ShareLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <ShareLocaleProvider>
      {children}
    </ShareLocaleProvider>
  )
}
