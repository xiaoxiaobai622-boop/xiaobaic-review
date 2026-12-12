'use client'

import { createContext, useContext, useEffect, useState, ReactNode } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import {
  clearPlatformTokens,
  getPlatformAccessToken,
  getPlatformRefreshToken,
  isPlatformPwaMode,
  setPlatformPwaAccessToken,
  setPlatformTokens,
} from '@/lib/platform-token-store'

type PlatformUser = {
  id: string
  email: string
  name: string | null
  role: string
}

type PlatformAuthContextType = {
  user: PlatformUser | null
  loading: boolean
  logout: () => Promise<void>
}

const PlatformAuthContext = createContext<PlatformAuthContextType>({
  user: null,
  loading: true,
  logout: async () => {},
})

export function usePlatformAuth() {
  return useContext(PlatformAuthContext)
}

async function fetchSession() {
  const token = getPlatformAccessToken()
  const response = await fetch('/api/platform/auth/session', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(8_000),
  })
  if (response.status >= 500) throw new Error('Platform session check failed')
  if (!response.ok) return null
  const data = await response.json()
  return data.authenticated ? data.user : null
}

async function refreshPlatform() {
  const refreshToken = getPlatformRefreshToken()
  if (!refreshToken) return false
  const response = await fetch('/api/platform/auth/refresh', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${refreshToken}`,
    },
    signal: AbortSignal.timeout(8_000),
  })
  if (!response.ok) return false
  const data = await response.json()
  if (data.tokens) {
    setPlatformTokens(data.tokens)
    return true
  }
  return false
}

async function refreshPlatformPwa() {
  const response = await fetch('/api/platform/auth/refresh', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(8_000),
  })
  if (!response.ok) return false
  const data = await response.json()
  if (data.tokens?.accessToken) {
    setPlatformPwaAccessToken(data.tokens.accessToken)
    return true
  }
  return false
}

export function PlatformAuthProvider({
  children,
  requireAuth = false,
}: {
  children: ReactNode
  requireAuth?: boolean
}) {
  const [user, setUser] = useState<PlatformUser | null>(null)
  const [loading, setLoading] = useState(true)
  const router = useRouter()
  const pathname = usePathname()

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      if (!requireAuth) return
      try {
        const pwa = isPlatformPwaMode()
        let sessionUser = await fetchSession()
        if (!sessionUser && !cancelled) {
          const refreshed = await (pwa ? refreshPlatformPwa() : refreshPlatform())
          if (refreshed && !cancelled) sessionUser = await fetchSession()
        }
        if (!cancelled) setUser(sessionUser)
      } catch {
        // Retain an established identity when background validation fails.
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [pathname, requireAuth])

  useEffect(() => {
    if (requireAuth && !loading && !user) {
      const destination = `${pathname || '/platform'}${window.location.search}`
      router.replace(`/platform/login?returnUrl=${encodeURIComponent(destination)}`)
    }
  }, [requireAuth, loading, user, pathname, router])

  const logout = async () => {
    const token = getPlatformAccessToken()
    try {
      await fetch('/api/platform/auth/logout', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
    } catch {}
    try {
      for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
        const key = window.localStorage.key(index)
        if (key?.startsWith('vidx_support_admin_')) window.localStorage.removeItem(key)
      }
    } catch {}
    clearPlatformTokens()
    setUser(null)
    window.location.href = '/platform/login'
  }

  return (
    <PlatformAuthContext.Provider value={{ user, loading, logout }}>
      {children}
    </PlatformAuthContext.Provider>
  )
}
