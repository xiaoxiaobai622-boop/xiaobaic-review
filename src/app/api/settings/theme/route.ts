import { NextResponse } from 'next/server'
import { displayBrand } from '@/lib/marketing/brand'
import { prisma } from '@/lib/db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Public endpoint to get appearance settings (theme and accent color)
 * No authentication required - this is needed for initial page load
 */
export async function GET() {
  try {
    const settings = await prisma.settings.findUnique({
      where: { id: 'default' },
      select: { defaultTheme: true, accentColor: true, brandingLogoPath: true, companyName: true },
    })

    return NextResponse.json({
      defaultTheme: settings?.defaultTheme || 'dark',
      accentColor: settings?.accentColor || 'blue',
      brandingLogoPath: settings?.brandingLogoPath || null,
      companyName: settings?.companyName ? displayBrand(settings.companyName) : '工作室',
    })
  } catch {
    // Default values on error
    return NextResponse.json({ defaultTheme: 'dark', accentColor: 'blue', brandingLogoPath: null, companyName: '工作室' })
  }
}
