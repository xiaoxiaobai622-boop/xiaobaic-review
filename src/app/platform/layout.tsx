import { BRAND, pageTitle } from '@/lib/marketing/brand'
import type { Metadata } from 'next'
import PlatformShell from './PlatformShell'

export const metadata: Metadata = {
  title: { absolute: pageTitle(BRAND.zh, '运营后台') },
  manifest: '/platform.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: BRAND.platform,
  },
}

export default function PlatformLayout({ children }: { children: React.ReactNode }) {
  return <PlatformShell>{children}</PlatformShell>
}
