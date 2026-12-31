import { NextRequest } from 'next/server'
import { sms } from '@/lib/sms-security/service'

export const runtime = 'nodejs'
export async function POST(request: NextRequest) {
  return sms(request, 'issue')
}
